/**
 * @fileoverview invenio_list_versions — a record's version series, newest first, each
 * version with its own visibility level.
 * @module mcp-server/tools/definitions/list-versions
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { summarize } from '@/services/invenio/normalize.js';
import {
  INVALID_ID_ERROR,
  RECORD_MISS_ERROR,
  RecordSummarySchema,
  renderSummary,
  UPSTREAM_ERRORS,
} from '../common.js';
import { resolveRecordInput } from '../resolve.js';

export const listVersions = tool('invenio_list_versions', {
  title: 'List record versions',
  description:
    "List every version of a record's version series that the signed-in user can see, newest first, each with its own visibility level (versions of one record can differ). Accepts any id invenio_get_record accepts.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    id: z.string().trim().min(1).max(500).describe('Record id, DOI, or record URL of any version.'),
    page: z.number().int().min(1).max(400).default(1).describe('Page, starting at 1.'),
    size: z.number().int().min(1).max(25).default(25).describe('Versions per page, up to 25.'),
  }),
  output: z.object({
    record_id: z.string().describe('Record id the series was looked up from.'),
    total_versions: z.number().describe('Versions in the series visible to the signed-in user.'),
    page: z.number().describe('Page returned.'),
    has_more: z.boolean().describe('True when another page follows.'),
    versions: z
      .array(
        RecordSummarySchema.extend({
          index: z.number().optional().describe('Position in the series, 1 = first.'),
          is_latest: z.boolean().optional().describe('True for the newest published version.'),
        }).describe('One version.'),
      )
      .describe('Versions on this page, newest first.'),
  }),
  errors: [...UPSTREAM_ERRORS, INVALID_ID_ERROR, RECORD_MISS_ERROR],

  async handler(input, ctx) {
    const service = getInvenioService();
    const { recid } = await resolveRecordInput(service, input.id, false, ctx);
    const page = await service.listVersions(recid, input.page, input.size, ctx);
    const versions = page.hits
      .map((h) => ({
        ...summarize(h, service.field),
        ...(typeof h.versions?.index === 'number' ? { index: h.versions.index } : {}),
        ...(typeof h.versions?.is_latest === 'boolean' ? { is_latest: h.versions.is_latest } : {}),
      }))
      .sort((a, b) => (b.index ?? 0) - (a.index ?? 0));
    return {
      record_id: recid,
      total_versions: page.total,
      page: input.page,
      has_more: input.page * input.size < page.total,
      versions,
    };
  },

  format: (r) => {
    const lines = [
      `**Record:** ${r.record_id} | **Versions:** ${r.total_versions} | **Page:** ${r.page} | **Has more:** ${r.has_more}`,
    ];
    for (const v of r.versions) {
      lines.push(
        '',
        ...renderSummary(v),
        `**Index:** ${v.index ?? 'unknown'} | **Latest:** ${v.is_latest ?? 'unknown'}`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
