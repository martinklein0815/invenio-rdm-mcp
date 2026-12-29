/**
 * @fileoverview invenio_lookup_vocabulary — resolves names to the ids that drafts and
 * search filters take: communities, people (names), ROR affiliations and funders,
 * awards, subjects, licenses, resource types and languages. Read-only lookups; the
 * server never imports or edits a vocabulary.
 * @module mcp-server/tools/definitions/lookup-vocabulary
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { quotePhrase } from '@/services/invenio/identifiers.js';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { label, type RawRecord } from '@/services/invenio/normalize.js';
import { UPSTREAM_ERRORS } from '../common.js';
import { inline } from '../render.js';
import { blankToUndefined, enumPreprocess } from '../schema-helpers.js';

const VOCABS = [
  'communities',
  'names',
  'affiliations',
  'funders',
  'awards',
  'subjects',
  'licenses',
  'resource_types',
  'languages',
] as const;
type Vocab = (typeof VOCABS)[number];

const PATHS: Record<Vocab, string> = {
  communities: '/api/communities',
  names: '/api/names',
  affiliations: '/api/affiliations',
  funders: '/api/funders',
  awards: '/api/awards',
  subjects: '/api/subjects',
  licenses: '/api/vocabularies/licenses',
  resource_types: '/api/vocabularies/resourcetypes',
  languages: '/api/vocabularies/languages',
};

const USE: Record<Vocab, string> = {
  communities: 'invenio_search_records community',
  names: 'draft creators (ORCID)',
  affiliations: 'draft affiliations (ROR id)',
  funders: 'invenio_search_records funder',
  awards: 'invenio_search_records award',
  subjects: 'draft subjects',
  licenses: 'invenio_search_records license',
  resource_types: 'invenio_search_records resource_type',
  languages: 'draft languages',
};

function entry(vocab: Vocab, h: RawRecord) {
  const ids = Array.isArray(h.identifiers) ? h.identifiers : [];
  const orcid = ids.find((i: RawRecord) => i?.scheme === 'orcid')?.identifier;
  const affs = Array.isArray(h.affiliations)
    ? h.affiliations.map((a: RawRecord) => a?.name).filter((n: unknown) => typeof n === 'string')
    : [];
  const id = vocab === 'communities' ? String(h.slug ?? h.id ?? '') : String(h.id ?? '');
  const name =
    vocab === 'communities'
      ? (label(h.metadata?.title) ?? id)
      : vocab === 'awards'
        ? [h.number, label(h.title)].filter(Boolean).join(' — ') || id
        : (label(h.title) ?? (typeof h.name === 'string' ? h.name : undefined) ?? id);
  const details = [
    orcid ? `ORCID ${orcid}` : undefined,
    affs.length ? affs.join('; ') : undefined,
    typeof h.country === 'string' ? h.country : undefined,
    vocab === 'awards' && h.funder ? `funder ${h.funder.name ?? h.funder.id}` : undefined,
    vocab === 'communities' && h.access?.visibility
      ? `visibility ${h.access.visibility}`
      : undefined,
    typeof h.acronym === 'string' ? h.acronym : undefined,
  ].filter(Boolean) as string[];
  return { id, name: String(name), ...(details.length ? { details: details.join(' | ') } : {}) };
}

export const lookupVocabulary = tool('invenio_lookup_vocabulary', {
  title: 'Look up vocabulary entries',
  description:
    'Resolve a name to the id InvenioRDM uses: communities (slug), names (people with ORCID and affiliation), affiliations and funders (ROR), awards (optionally within one funder), subjects, licenses, resource_types and languages. Use the id in invenio_search_records filters or in draft metadata. Read-only: this server never imports or edits vocabularies.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    vocabulary: z
      .preprocess(enumPreprocess(VOCABS), z.enum(VOCABS))
      .describe(`One of: ${VOCABS.join(', ')}.`),
    query: z
      .preprocess(blankToUndefined, z.string().max(300).optional())
      .describe('Name, acronym, ORCID, or keyword. Omit to browse.'),
    funder: z
      .preprocess(blankToUndefined, z.string().max(100).optional())
      .describe('For awards: only awards of this funder id (ROR id from the funders vocabulary).'),
    mine: z
      .boolean()
      .default(false)
      .describe('For communities: only communities the signed-in user belongs to.'),
    page: z.number().int().min(1).max(400).default(1).describe('Page, starting at 1.'),
    size: z.number().int().min(1).max(50).default(10).describe('Entries per page, up to 50.'),
  }),
  output: z.object({
    vocabulary: z.string().describe('Vocabulary searched.'),
    use_in: z.string().describe('Where the returned id goes.'),
    total: z.number().describe('Matching entries.'),
    page: z.number().describe('Page returned.'),
    has_more: z.boolean().describe('True when another page follows.'),
    entries: z
      .array(
        z
          .object({
            id: z.string().describe('Id to pass on.'),
            name: z.string().describe('Display name (untrusted).'),
            details: z
              .string()
              .optional()
              .describe('ORCID, affiliations, country, funder or visibility, when known.'),
          })
          .describe('One entry.'),
      )
      .describe('Entries on this page.'),
  }),
  errors: [...UPSTREAM_ERRORS],

  async handler(input, ctx) {
    const service = getInvenioService();
    const vocab = input.vocabulary;
    let q = input.query;
    if (vocab === 'awards' && input.funder) {
      const f = `funder.id:${quotePhrase(input.funder)}`;
      q = q ? `(${q}) AND ${f}` : f;
    }
    const path = vocab === 'communities' && input.mine ? '/api/user/communities' : PATHS[vocab];
    const result = await service.lookup(path, q, input.page, input.size, ctx);
    let hits = result.hits;
    if (vocab === 'communities' && service.config.publicOnly) {
      hits = hits.filter((h) => h.access?.visibility === 'public');
    }
    return {
      vocabulary: vocab,
      use_in: USE[vocab],
      total: result.total,
      page: input.page,
      has_more: input.page * input.size < result.total,
      entries: hits.map((h) => entry(vocab, h)),
    };
  },

  format: (r) => {
    const lines = [
      `**Vocabulary:** ${r.vocabulary} | **Use in:** ${r.use_in} | **Total:** ${r.total} | **Page:** ${r.page} | **Has more:** ${r.has_more}`,
      '',
    ];
    if (!r.entries.length) lines.push('No entries.');
    for (const e of r.entries)
      lines.push(
        `- **${inline(e.id)}** — ${inline(e.name)}${e.details ? ` (${inline(e.details)})` : ''}`,
      );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
