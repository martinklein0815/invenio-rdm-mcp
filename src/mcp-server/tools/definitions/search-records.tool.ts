/**
 * @fileoverview invenio_search_records — searches records on the instance with
 * filters, or the signed-in user's own records and drafts. Every hit carries its
 * visibility level; a visibility filter is enforced on each hit, not only in the query.
 * @module mcp-server/tools/definitions/search-records
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { quotePhrase } from '@/services/invenio/identifiers.js';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { summarize } from '@/services/invenio/normalize.js';
import { VISIBILITY_LEVELS } from '@/services/invenio/visibility.js';
import { RecordSummarySchema, renderSummary, UPSTREAM_ERRORS } from '../common.js';
import { inline } from '../render.js';
import { blankToUndefined, enumPreprocess } from '../schema-helpers.js';

const SORTS = ['bestmatch', 'newest', 'oldest', 'updated-desc', 'updated-asc', 'version'] as const;
const PAGE_CAP = 25;
const DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

export const searchRecords = tool('invenio_search_records', {
  title: 'Search InvenioRDM records',
  description:
    'Search records on the InvenioRDM instance by keyword plus filters (community, resource type, creator ORCID, funder, award, license, visibility level, publication dates), or search only your own records and drafts with mine: true. Every hit carries its visibility_level; with a visibility_level filter, hits are checked one by one and any mismatch is dropped. Query syntax is OpenSearch query-string (field:value, AND/OR, quoted phrases).',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    query: z
      .preprocess(blankToUndefined, z.string().max(1000).optional())
      .describe(
        'Keywords or query-string syntax, e.g. soccer AND metadata.title:"teams". Omit to browse.',
      ),
    mine: z
      .boolean()
      .default(false)
      .describe(
        'Search only records and drafts owned by the signed-in user (includes unpublished drafts).',
      ),
    community: z
      .preprocess(blankToUndefined, z.string().max(200).optional())
      .describe(
        'Community slug or id; resolve a name with invenio_lookup_vocabulary (communities).',
      ),
    visibility_level: z
      .preprocess(enumPreprocess(VISIBILITY_LEVELS), z.enum(VISIBILITY_LEVELS).optional())
      .describe(
        'Only records at this level: public, internal, internal_files_restricted, or restricted.',
      ),
    resource_type: z
      .preprocess(blankToUndefined, z.string().max(100).optional())
      .describe('Resource type id, e.g. dataset, publication-article, software.'),
    creator_orcid: z
      .preprocess(blankToUndefined, z.string().max(50).optional())
      .describe('ORCID iD of a creator, e.g. 0000-0002-1825-0097.'),
    funder: z
      .preprocess(blankToUndefined, z.string().max(100).optional())
      .describe('Funder id (ROR id) from invenio_lookup_vocabulary (funders).'),
    award: z
      .preprocess(blankToUndefined, z.string().max(200).optional())
      .describe('Award id from invenio_lookup_vocabulary (awards).'),
    license: z
      .preprocess(blankToUndefined, z.string().max(100).optional())
      .describe('License id, e.g. cc-by-4.0.'),
    published_from: z
      .preprocess(blankToUndefined, z.string().regex(DATE).optional())
      .describe('Earliest publication date, YYYY, YYYY-MM or YYYY-MM-DD.'),
    published_to: z
      .preprocess(blankToUndefined, z.string().regex(DATE).optional())
      .describe('Latest publication date, YYYY, YYYY-MM or YYYY-MM-DD.'),
    all_versions: z
      .boolean()
      .default(false)
      .describe('Include every version, not only the latest.'),
    sort: z
      .preprocess(enumPreprocess(SORTS), z.enum(SORTS).optional())
      .describe(
        'bestmatch (default with a query), newest (default without), oldest, updated-desc, updated-asc, or version.',
      ),
    page: z.number().int().min(1).max(400).default(1).describe('Result page, starting at 1.'),
    size: z
      .number()
      .int()
      .min(1)
      .max(PAGE_CAP)
      .default(10)
      .describe(`Hits per page, up to ${PAGE_CAP}.`),
  }),
  output: z.object({
    total: z.number().describe('Matches InvenioRDM reported before any visibility check.'),
    page: z.number().describe('Page returned.'),
    size: z.number().describe('Page size applied.'),
    has_more: z.boolean().describe('True when another page follows.'),
    effective_query: z
      .string()
      .describe('The q sent to InvenioRDM, filters included; empty when none.'),
    dropped: z
      .number()
      .describe(
        'Hits removed because their visibility level did not match the requested level (normally 0).',
      ),
    hits: z.array(RecordSummarySchema).describe('Records on this page.'),
    facets: z
      .array(
        z
          .object({
            name: z.string().describe('Facet name, e.g. resource_type or access_status.'),
            buckets: z
              .array(
                z
                  .object({
                    key: z.string().describe('Facet value.'),
                    count: z.number().describe('Matches with this value.'),
                  })
                  .describe('One facet value.'),
              )
              .describe('Top values.'),
          })
          .describe('One facet.'),
      )
      .describe('Facet counts over all matches, when InvenioRDM returns them.'),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'published_from is after published_to',
      recovery:
        'Swap published_from and published_to so the earlier date comes first, then search again.',
    },
  ],

  async handler(input, ctx) {
    const service = getInvenioService();
    if (input.published_from && input.published_to && input.published_from > input.published_to) {
      throw ctx.fail('invalid_date_range', 'published_from is after published_to.');
    }
    const clauses: string[] = [];
    if (input.resource_type)
      clauses.push(`metadata.resource_type.id:${quotePhrase(input.resource_type)}`);
    if (input.creator_orcid) {
      clauses.push(
        `metadata.creators.person_or_org.identifiers.identifier:${quotePhrase(input.creator_orcid)}`,
      );
    }
    if (input.funder) clauses.push(`metadata.funding.funder.id:${quotePhrase(input.funder)}`);
    if (input.award) clauses.push(`metadata.funding.award.id:${quotePhrase(input.award)}`);
    if (input.license) clauses.push(`metadata.rights.id:${quotePhrase(input.license)}`);
    if (input.published_from || input.published_to) {
      clauses.push(
        `metadata.publication_date:[${input.published_from ?? '*'} TO ${input.published_to ?? '*'}]`,
      );
    }
    const sort = input.sort ?? (input.query ? 'bestmatch' : 'newest');
    const page = await service.search(
      {
        ...(input.query ? { q: input.query } : {}),
        clauses,
        page: input.page,
        size: input.size,
        sort,
        allVersions: input.all_versions,
        mine: input.mine,
        ...(input.community ? { community: input.community } : {}),
        ...(input.visibility_level ? { visibility: input.visibility_level } : {}),
      },
      ctx,
    );
    const effective = [
      ...(input.query ? [clauses.length ? `(${input.query})` : input.query] : []),
      ...clauses,
    ].join(' AND ');
    const facets = Object.entries(page.aggregations ?? {}).map(([name, agg]) => {
      const buckets = Array.isArray((agg as { buckets?: unknown })?.buckets)
        ? (agg as { buckets: { key: unknown; doc_count: unknown }[] }).buckets
        : [];
      return {
        name,
        buckets: buckets
          .slice(0, 10)
          .map((b) => ({ key: String(b.key), count: Number(b.doc_count) || 0 })),
      };
    });
    if (page.dropped) {
      ctx.log.warning('Dropped hits that did not match the requested visibility level', {
        dropped: page.dropped,
      });
    }
    return {
      total: page.total,
      page: input.page,
      size: input.size,
      has_more: input.page * input.size < page.total,
      effective_query: effective,
      dropped: page.dropped,
      hits: page.hits.map((h) => summarize(h, service.field)),
      facets,
    };
  },

  format: (r) => {
    const lines = [
      `**Total:** ${r.total} | **Page:** ${r.page} | **Size:** ${r.size} | **Has more:** ${r.has_more} | **Dropped:** ${r.dropped}`,
      `**Effective query:** ${r.effective_query ? inline(r.effective_query) : '(none)'}`,
    ];
    if (!r.hits.length) lines.push('', 'No records on this page.');
    for (const hit of r.hits) lines.push('', ...renderSummary(hit));
    for (const f of r.facets) {
      lines.push(
        '',
        `**Facet ${inline(f.name)}:** ${f.buckets.map((b) => `${inline(b.key)} (${b.count})`).join(', ') || 'none'}`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
