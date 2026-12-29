/**
 * @fileoverview invenio_describe_instance — what this server is connected to: the
 * instance URL, whether the token works, the modes in force, which export formats the
 * instance offers, and how many records the user can see at each visibility level.
 * @module mcp-server/tools/definitions/describe-instance
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { writesEnabled } from '@/config/server-config.js';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { VISIBILITY_LEVELS } from '@/services/invenio/visibility.js';
import { UPSTREAM_ERRORS } from '../common.js';
import { EXPORT_FORMATS, type ExportFormat } from './export-record.tool.js';

export const describeInstance = tool('invenio_describe_instance', {
  title: 'Describe the InvenioRDM instance',
  description:
    'Describe what this server is connected to: the instance URL, whether a token is set and accepted, public-only mode, the visibility custom field, the export formats the instance offers (probed on a recent public record), and how many records the signed-in user can see at each visibility level. Call it first when unsure what the instance supports.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    probe_exports: z
      .boolean()
      .default(true)
      .describe('Probe which export formats work (about 14 small requests).'),
  }),
  output: z.object({
    base_url: z.string().describe('Instance origin every request goes to.'),
    token_set: z
      .boolean()
      .describe(
        'True when a token is in use: INVENIO_TOKEN, or the caller’s own token in hosted mode.',
      ),
    token_accepted: z
      .boolean()
      .describe('True when InvenioRDM accepted the token for /api/user/records.'),
    public_only: z.boolean().describe('True when only public records are served.'),
    visibility_field: z.string().describe('Custom field read for the internal visibility level.'),
    writes_available: z
      .boolean()
      .describe(
        'True when the draft, file and publish tools are registered (INVENIO_ENABLE_WRITES and not public-only).',
      ),
    records_by_visibility: z
      .record(z.string(), z.number())
      .describe('Records (latest versions) visible to the signed-in user, per visibility level.'),
    export_formats: z
      .array(z.string())
      .describe('Export formats that answered on the probe record.'),
    probe_record: z.string().optional().describe('Public record used for the export probe.'),
  }),
  errors: [...UPSTREAM_ERRORS],

  async handler(input, ctx) {
    const service = getInvenioService();
    let tokenAccepted = false;
    if (service.http.authenticated) {
      const res = await service.http.request(
        {
          operation: 'check token',
          path: '/api/user/records',
          query: [['size', '1']],
          okStatuses: [401, 403],
        },
        ctx,
      );
      tokenAccepted = res.ok;
      await res.body?.cancel().catch(() => undefined);
    }
    const counts: Record<string, number> = {};
    for (const level of VISIBILITY_LEVELS) {
      if (service.config.publicOnly && level !== 'public') continue;
      const page = await service.search({ page: 1, size: 1, visibility: level }, ctx);
      counts[level] = page.total;
    }
    const formats: string[] = [];
    let probe: string | undefined;
    if (input.probe_exports) {
      const pub = await service.search(
        { page: 1, size: 1, visibility: 'public', sort: 'newest' },
        ctx,
      );
      probe = pub.hits[0]?.id ? String(pub.hits[0].id) : undefined;
      if (probe) {
        for (const [name, accept] of Object.entries(EXPORT_FORMATS) as [ExportFormat, string][]) {
          const out = await service
            .exportRecord(probe, accept, 512, ctx)
            .catch(() => ({ status: 0, text: '', more: false }));
          if (out.status >= 200 && out.status < 300) formats.push(name);
        }
      }
    }
    return {
      base_url: service.http.origin,
      token_set: service.http.authenticated,
      token_accepted: tokenAccepted,
      public_only: service.config.publicOnly,
      visibility_field: service.field,
      writes_available: writesEnabled(service.config),
      records_by_visibility: counts,
      export_formats: formats,
      ...(probe ? { probe_record: probe } : {}),
    };
  },

  format: (r) => [
    {
      type: 'text',
      text: [
        `**Instance:** ${r.base_url}`,
        `**Token set:** ${r.token_set} | **Token accepted:** ${r.token_accepted} | **Public only:** ${r.public_only} | **Writes available:** ${r.writes_available}`,
        `**Visibility field:** custom_fields.${r.visibility_field}`,
        `**Records by visibility:** ${
          Object.entries(r.records_by_visibility)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ') || 'none'
        }`,
        `**Export formats:** ${r.export_formats.join(', ') || 'not probed or none'}${r.probe_record ? ` (probed on ${r.probe_record})` : ''}`,
      ].join('\n'),
    },
  ],
});
