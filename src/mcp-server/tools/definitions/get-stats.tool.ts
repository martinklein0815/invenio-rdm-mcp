/**
 * @fileoverview invenio_get_stats — views and downloads of one record, for this
 * version and all versions, from the statistics API.
 * @module mcp-server/tools/definitions/get-stats
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import type { RawRecord } from '@/services/invenio/normalize.js';
import {
  INVALID_ID_ERROR,
  RECORD_MISS_ERROR,
  UPSTREAM_ERRORS,
  VisibilitySchema,
  visibilityLine,
} from '../common.js';
import { resolveRecordInput } from '../resolve.js';

const n = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const CountsSchema = z
  .object({
    views: z.number().optional().describe('Page views.'),
    unique_views: z.number().optional().describe('Unique visitors.'),
    downloads: z.number().optional().describe('File downloads.'),
    unique_downloads: z.number().optional().describe('Unique downloaders.'),
    data_volume: z.number().optional().describe('Bytes downloaded.'),
  })
  .describe('Usage counts; a count the instance does not report is absent.');

function counts(views: RawRecord | undefined, downloads: RawRecord | undefined) {
  const out: Record<string, number> = {};
  const set = (k: string, v: unknown) => {
    const x = n(v);
    if (x !== undefined) out[k] = x;
  };
  set('views', views?.views);
  set('unique_views', views?.unique_views);
  set('downloads', downloads?.downloads);
  set('unique_downloads', downloads?.unique_downloads);
  set('data_volume', downloads?.data_volume);
  return out;
}

export const getStats = tool('invenio_get_stats', {
  title: 'Get record usage',
  description:
    "Views and downloads of one published record: this version and all versions together. Uses the instance's statistics API, falling back to the counts embedded in the record.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    id: z.string().trim().min(1).max(500).describe('Record id, DOI, or record URL.'),
  }),
  output: z.object({
    record_id: z.string().describe('Record id.'),
    visibility_level: VisibilitySchema,
    source: z.enum(['stats_api', 'record']).describe('Where the counts came from.'),
    this_version: CountsSchema,
    all_versions: CountsSchema,
  }),
  errors: [...UPSTREAM_ERRORS, INVALID_ID_ERROR, RECORD_MISS_ERROR],

  async handler(input, ctx) {
    const service = getInvenioService();
    const rec = await resolveRecordInput(service, input.id, false, ctx);
    const parentId = typeof rec.raw.parent?.id === 'string' ? rec.raw.parent.id : undefined;
    try {
      const s = await service.recordStats(rec.recid, parentId, ctx);
      return {
        record_id: rec.recid,
        visibility_level: rec.level,
        source: 'stats_api' as const,
        this_version: counts(s.views, s.downloads),
        all_versions: counts(s.views_all, s.downloads_all),
      };
    } catch (error) {
      ctx.log.info('Stats API unavailable; using counts embedded in the record', {
        error: (error as Error).message,
      });
      const st = rec.raw.stats ?? {};
      return {
        record_id: rec.recid,
        visibility_level: rec.level,
        source: 'record' as const,
        this_version: counts(st.this_version, st.this_version),
        all_versions: counts(st.all_versions, st.all_versions),
      };
    }
  },

  format: (r) => {
    const line = (name: string, c: Record<string, number | undefined>) =>
      `**${name}:** views ${c.views ?? 'n/a'}, unique views ${c.unique_views ?? 'n/a'}, downloads ${c.downloads ?? 'n/a'}, unique downloads ${c.unique_downloads ?? 'n/a'}, data volume ${c.data_volume ?? 'n/a'} bytes`;
    return [
      {
        type: 'text',
        text: [
          visibilityLine(r.visibility_level),
          `**Record:** ${r.record_id} | **Source:** ${r.source}`,
          line('This version', r.this_version),
          line('All versions', r.all_versions),
        ].join('\n'),
      },
    ];
  },
});
