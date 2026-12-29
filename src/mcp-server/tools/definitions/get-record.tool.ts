/**
 * @fileoverview invenio_get_record — one record or draft, from a record id, DOI or
 * URL, with full metadata, custom fields (AI-Readiness rai:*), communities, files and
 * usage. A miss is a result, not an error.
 * @module mcp-server/tools/definitions/get-record
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { parseRecordRef } from '@/services/invenio/identifiers.js';
import { getInvenioService, type RecordLookup } from '@/services/invenio/invenio-service.js';
import {
  customFields,
  descriptionText,
  fileEntries,
  label,
  type Person,
  person,
  type RawRecord,
  summarize,
} from '@/services/invenio/normalize.js';
import {
  INVALID_ID_ERROR,
  MISS_GUIDANCE,
  MissKindSchema,
  RecordSummarySchema,
  renderSummary,
  UPSTREAM_ERRORS,
} from '../common.js';
import { hasLineBreak, inline, quoteBlock } from '../render.js';
import { blankToUndefined, enumPreprocess } from '../schema-helpers.js';

const DESCRIPTION_CAP = 6_000;
const FILES_CAP = 25;
const LIST_CAP = 50;
const STYLES = [
  'apa',
  'harvard-cite-them-right',
  'modern-language-association',
  'chicago-fullnote-bibliography',
  'ieee',
  'vancouver',
] as const;

const PersonSchema = z
  .object({
    name: z.string().describe('Name as deposited.'),
    type: z.string().optional().describe('personal or organizational.'),
    orcid: z.string().optional().describe('ORCID iD, when given.'),
    role: z.string().optional().describe('Role, when given.'),
    affiliations: z
      .array(
        z
          .object({
            name: z.string().describe('Affiliation name.'),
            ror: z.string().optional().describe('ROR id, when linked.'),
          })
          .describe('One affiliation.'),
      )
      .optional()
      .describe('Affiliations, when given.'),
  })
  .describe('A creator or contributor.');

const DetailSchema = RecordSummarySchema.extend({
  description: z
    .string()
    .optional()
    .describe(`Description as plain text, up to ${DESCRIPTION_CAP} characters (untrusted).`),
  description_truncated: z.boolean().optional().describe('True when the description was cut.'),
  creators_full: z.array(PersonSchema).describe('Creators with ORCID and affiliations.'),
  contributors: z.array(PersonSchema).describe('Contributors.'),
  subjects: z.array(z.string()).describe('Subjects and keywords.'),
  rights: z.array(z.string()).describe('License or rights labels.'),
  funding: z.array(z.string()).describe('Funder and award, one string each.'),
  related_identifiers: z
    .array(
      z
        .object({
          identifier: z.string().describe('Identifier.'),
          scheme: z.string().optional().describe('Scheme, e.g. doi, url.'),
          relation: z.string().optional().describe('Relation type, e.g. isdescribedby.'),
        })
        .describe('One related identifier.'),
    )
    .describe('Related identifiers.'),
  dates: z.array(z.string()).describe('Typed dates, "type: date".'),
  languages: z.array(z.string()).describe('Language ids.'),
  publisher: z.string().optional().describe('Publisher, when set.'),
  embargo_until: z.string().optional().describe('Embargo end date, when an embargo is active.'),
  parent_id: z.string().optional().describe('Concept (parent) id shared by all versions.'),
  version_index: z.number().optional().describe('Position in the version series, 1 = first.'),
  is_latest: z.boolean().optional().describe('True for the newest published version.'),
  communities: z.array(z.string()).describe('Ids of the communities the record belongs to.'),
  custom_fields: z
    .record(z.string(), z.string())
    .describe('Custom fields such as rai:dataCollection (AI-Readiness), as text (untrusted).'),
  files: z
    .array(
      z
        .object({
          key: z.string().describe('File name — feeds invenio_read_file key.'),
          size: z.number().optional().describe('Bytes.'),
          mimetype: z.string().optional().describe('MIME type.'),
          checksum: z.string().optional().describe('Checksum, e.g. md5:….'),
        })
        .describe('One file.'),
    )
    .describe(`First ${FILES_CAP} files; page more with invenio_list_files.`),
  views: z.number().optional().describe('Unique views of this version, when reported.'),
  downloads: z.number().optional().describe('Unique downloads of this version, when reported.'),
  citation: z.string().optional().describe('Formatted citation, when citation_style was given.'),
}).describe('The record.');

function people(list: unknown): Person[] {
  return (Array.isArray(list) ? list : [])
    .slice(0, LIST_CAP)
    .map((p) => person(p as RawRecord))
    .filter(Boolean) as Person[];
}

function detail(raw: RawRecord, field: string) {
  const m = raw.metadata ?? {};
  const desc = descriptionText(m.description);
  const files = fileEntries(raw.files?.entries).slice(0, FILES_CAP);
  const stats = raw.stats?.this_version ?? {};
  const embargo = raw.access?.embargo;
  const parentId = typeof raw.parent?.id === 'string' ? raw.parent.id : undefined;
  return {
    ...summarize(raw, field),
    ...(desc
      ? {
          description: desc.slice(0, DESCRIPTION_CAP),
          ...(desc.length > DESCRIPTION_CAP ? { description_truncated: true } : {}),
        }
      : {}),
    creators_full: people(m.creators),
    contributors: people(m.contributors),
    subjects: (Array.isArray(m.subjects) ? m.subjects : [])
      .map((s: RawRecord) => s?.subject ?? s?.id)
      .filter((s: unknown) => typeof s === 'string')
      .slice(0, LIST_CAP),
    rights: (Array.isArray(m.rights) ? m.rights : [])
      .map((r: RawRecord) => label(r?.title) ?? r?.id)
      .filter((s: unknown) => typeof s === 'string'),
    funding: (Array.isArray(m.funding) ? m.funding : [])
      .slice(0, LIST_CAP)
      .map((f: RawRecord) =>
        [f?.funder?.name ?? f?.funder?.id, f?.award?.number, label(f?.award?.title)]
          .filter(Boolean)
          .join(' — '),
      ),
    related_identifiers: (Array.isArray(m.related_identifiers) ? m.related_identifiers : [])
      .slice(0, LIST_CAP)
      .filter((r: RawRecord) => typeof r?.identifier === 'string')
      .map((r: RawRecord) => ({
        identifier: r.identifier,
        ...(r.scheme ? { scheme: String(r.scheme) } : {}),
        ...(r.relation_type?.id ? { relation: String(r.relation_type.id) } : {}),
      })),
    dates: (Array.isArray(m.dates) ? m.dates : [])
      .map((d: RawRecord) => `${label(d?.type?.title) ?? d?.type?.id ?? 'date'}: ${d?.date}`)
      .slice(0, LIST_CAP),
    languages: (Array.isArray(m.languages) ? m.languages : [])
      .map((l: RawRecord) => String(l?.id ?? ''))
      .filter(Boolean),
    ...(typeof m.publisher === 'string' && m.publisher ? { publisher: m.publisher } : {}),
    ...(embargo?.active && embargo?.until ? { embargo_until: String(embargo.until) } : {}),
    ...(parentId ? { parent_id: parentId } : {}),
    ...(typeof raw.versions?.index === 'number' ? { version_index: raw.versions.index } : {}),
    ...(typeof raw.versions?.is_latest === 'boolean' ? { is_latest: raw.versions.is_latest } : {}),
    communities: (Array.isArray(raw.parent?.communities?.ids)
      ? raw.parent.communities.ids
      : []
    ).map(String),
    custom_fields: customFields(raw, field),
    files: files.map(({ status: _s, ...f }) => f),
    ...(typeof stats.unique_views === 'number' ? { views: stats.unique_views } : {}),
    ...(typeof stats.unique_downloads === 'number' ? { downloads: stats.unique_downloads } : {}),
  };
}

export const getRecord = tool('invenio_get_record', {
  title: 'Get an InvenioRDM record',
  description:
    'Get one record (or, with draft: true, its draft) from a record id, DOI, or record URL on this instance: visibility level first, then full metadata, creators with ORCID and ROR, funding, related identifiers, communities, custom fields such as the AI-Readiness rai:* fields, the first 25 files, usage, and an optional formatted citation. A missing, deleted, inaccessible or non-public record returns found: false with guidance.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('Record id (ey6z3-3n645), DOI, or record URL on this instance or doi.org.'),
    draft: z
      .boolean()
      .default(false)
      .describe('Return the draft (unpublished or pending edits) instead of the published record.'),
    citation_style: z
      .preprocess(enumPreprocess(STYLES), z.enum(STYLES).optional())
      .describe('Add a formatted citation in this style.'),
  }),
  output: z.object({
    found: z.boolean().describe('True when the record was returned.'),
    input_kind: z.enum(['record_id', 'doi', 'url']).describe('How id was read.'),
    miss_kind: MissKindSchema.optional().describe(
      'Why nothing was returned. Present when not found.',
    ),
    guidance: z.string().optional().describe('What to do next. Present when not found.'),
    tombstone_reason: z
      .string()
      .optional()
      .describe('Why a deleted record was removed, when known.'),
    record: DetailSchema.optional().describe('The record. Present when found.'),
  }),
  errors: [...UPSTREAM_ERRORS, INVALID_ID_ERROR],

  async handler(input, ctx) {
    const service = getInvenioService();
    const ref = parseRecordRef(input.id, service.http.origin);
    if (ref.kind === 'invalid') throw ctx.fail('invalid_identifier', ref.message);
    const inputKind = ref.inputKind;

    let lookup: RecordLookup;
    if (input.draft && ref.kind === 'recid') {
      lookup = await service.getRecord(ref.recid, ctx, true);
    } else {
      lookup = await service.resolve(ref, ctx);
      if (input.draft && lookup.status === 'found') {
        lookup = await service.getRecord(String(lookup.raw.id), ctx, true);
      }
    }

    if (lookup.status === 'miss') {
      const reason = blankToUndefined(
        lookup.tombstone?.tombstone?.removal_reason?.id ?? lookup.tombstone?.message,
      );
      return {
        found: false,
        input_kind: inputKind,
        miss_kind: lookup.miss,
        guidance: MISS_GUIDANCE[lookup.miss],
        ...(typeof reason === 'string' ? { tombstone_reason: reason } : {}),
      };
    }

    const record = detail(lookup.raw, service.field);
    if (input.citation_style && lookup.raw.is_published) {
      const res = await service.http.request(
        {
          operation: 'citation',
          path: `/api/records/${encodeURIComponent(record.id)}`,
          accept: 'text/x-bibliography',
          query: [
            ['style', input.citation_style],
            ['locale', 'en-US'],
          ],
          okStatuses: [400, 406],
        },
        ctx,
      );
      const text = res.ok ? (await res.text()).trim() : '';
      if (text) (record as { citation?: string }).citation = text.slice(0, 2000);
    }
    return { found: true, input_kind: inputKind, record };
  },

  format: (r) => {
    const lines = [`**Found:** ${r.found} | **Input kind:** ${r.input_kind}`];
    if (r.miss_kind) lines.push(`**Miss kind:** ${r.miss_kind}`);
    if (r.guidance) lines.push(`**Guidance:** ${r.guidance}`);
    if (r.tombstone_reason) lines.push(`**Removal reason:** ${inline(r.tombstone_reason)}`);
    const rec = r.record;
    if (!rec) return [{ type: 'text', text: lines.join('\n') }];
    lines.push('', ...renderSummary(rec));
    const facts = [
      rec.parent_id ? `**Parent id:** ${rec.parent_id}` : undefined,
      rec.version_index !== undefined ? `**Version index:** ${rec.version_index}` : undefined,
      rec.is_latest !== undefined ? `**Latest:** ${rec.is_latest}` : undefined,
      rec.publisher ? `**Publisher:** ${inline(rec.publisher)}` : undefined,
      rec.embargo_until ? `**Embargo until:** ${rec.embargo_until}` : undefined,
      rec.views !== undefined ? `**Views:** ${rec.views}` : undefined,
      rec.downloads !== undefined ? `**Downloads:** ${rec.downloads}` : undefined,
    ].filter(Boolean);
    if (facts.length) lines.push(facts.join(' | '));
    const personLine = (p: Person) =>
      `- ${inline(p.name)}${p.type ? ` [${p.type}]` : ''}${p.role ? ` (${inline(p.role)})` : ''}${p.orcid ? ` ORCID ${p.orcid}` : ''}${p.affiliations?.length ? ` — ${p.affiliations.map((a) => `${inline(a.name)}${a.ror ? ` (ROR ${a.ror})` : ''}`).join('; ')}` : ''}`;
    lines.push(
      '',
      '**Creators (full):**',
      ...(rec.creators_full.length ? rec.creators_full.map(personLine) : ['- none']),
    );
    if (rec.contributors.length)
      lines.push('**Contributors:**', ...rec.contributors.map(personLine));
    if (rec.description) {
      lines.push(
        '',
        hasLineBreak(rec.description)
          ? quoteBlock(rec.description)
          : `**Description (untrusted):** ${inline(rec.description)}`,
      );
      if (rec.description_truncated) lines.push('_Description truncated._');
    }
    const list = (name: string, items: string[]) => {
      if (items.length) lines.push(`**${name}:** ${items.map(inline).join('; ')}`);
    };
    list('Subjects', rec.subjects);
    list('Rights', rec.rights);
    list('Funding', rec.funding);
    list('Dates', rec.dates);
    list('Languages', rec.languages);
    list('Communities', rec.communities);
    if (rec.related_identifiers.length) {
      lines.push('**Related identifiers:**');
      for (const ri of rec.related_identifiers) {
        lines.push(
          `- ${inline(ri.identifier)}${ri.scheme ? ` (${ri.scheme})` : ''}${ri.relation ? ` ${ri.relation}` : ''}`,
        );
      }
    }
    const cf = Object.entries(rec.custom_fields);
    if (cf.length) {
      lines.push('', '**Custom fields (untrusted):**');
      for (const [k, v] of cf) lines.push(`- ${inline(k)}: ${inline(v)}`);
    }
    lines.push('', `**Files (${rec.files.length} shown):**`);
    for (const f of rec.files) {
      lines.push(
        `- ${inline(f.key)}${f.size !== undefined ? ` — ${f.size} bytes` : ''}${f.mimetype ? ` — ${f.mimetype}` : ''}${f.checksum ? ` — ${f.checksum}` : ''}`,
      );
    }
    if (rec.citation) lines.push('', `**Citation:** ${inline(rec.citation)}`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
