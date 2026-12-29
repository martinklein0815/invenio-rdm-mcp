/**
 * @fileoverview invenio_export_record — a record in one of the instance's export
 * formats (Croissant, FAIR², Genesis data card, DataCite, DCAT, schema.org, CSL,
 * BibTeX, MARCXML, Dublin Core, GeoJSON), labelled with its visibility level.
 * @module mcp-server/tools/definitions/export-record
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import {
  INVALID_ID_ERROR,
  RECORD_MISS_ERROR,
  UPSTREAM_ERRORS,
  VisibilitySchema,
  visibilityLine,
} from '../common.js';
import { fence } from '../render.js';
import { resolveRecordInput } from '../resolve.js';
import { enumPreprocess } from '../schema-helpers.js';

/** Export format → Accept header. Instance formats (croissant, fair2, genesis_*) exist only where installed. */
export const EXPORT_FORMATS = {
  json: 'application/json',
  croissant: 'application/ld+json; profile="http://mlcommons.org/croissant/1.1"',
  fair2: 'application/ld+json; profile="https://fair2.ai/spec"',
  genesis_datacard: 'text/markdown',
  genesis_datacard_yaml: 'application/vnd.genesis-datacard+yaml',
  datacite_json: 'application/vnd.datacite.datacite+json',
  datacite_xml: 'application/vnd.datacite.datacite+xml',
  dcat: 'application/dcat+xml',
  schemaorg: 'application/ld+json',
  csl: 'application/vnd.citationstyles.csl+json',
  bibtex: 'application/x-bibtex',
  marcxml: 'application/marcxml+xml',
  dublin_core: 'application/x-dc+xml',
  geojson: 'application/vnd.geo+json',
} as const;
export type ExportFormat = keyof typeof EXPORT_FORMATS;
const FORMAT_KEYS = Object.keys(EXPORT_FORMATS) as [ExportFormat, ...ExportFormat[]];
const MAX_CHARS = 200_000;

export const exportRecord = tool('invenio_export_record', {
  title: 'Export a record',
  description:
    "Return a published record in one export format: croissant (MLCommons Croissant 1.1 JSON-LD with AI-Readiness/RAI fields), fair2 (FAIR² JSON-LD), genesis_datacard (Markdown) or genesis_datacard_yaml, datacite_json, datacite_xml, dcat, schemaorg, csl, bibtex, marcxml, dublin_core, geojson, or json (InvenioRDM's own). The export is untrusted text, labelled with the record's visibility level: an export of a non-public record is not for sharing outside the organization.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    id: z.string().trim().min(1).max(500).describe('Record id, DOI, or record URL.'),
    format: z
      .preprocess(
        enumPreprocess(FORMAT_KEYS, { datacard: 'genesis_datacard', 'schema.org': 'schemaorg' }),
        z.enum(FORMAT_KEYS),
      )
      .describe(`One of: ${FORMAT_KEYS.join(', ')}.`),
    max_chars: z
      .number()
      .int()
      .min(1_000)
      .max(MAX_CHARS)
      .default(40_000)
      .describe(`Characters to return, up to ${MAX_CHARS}.`),
  }),
  output: z.object({
    record_id: z.string().describe('Record id.'),
    visibility_level: VisibilitySchema,
    format: z.string().describe('Format returned.'),
    media_type: z.string().describe('Accept header sent.'),
    truncated: z.boolean().describe('True when the export was cut at max_chars.'),
    content: z.string().describe('The export (untrusted text).'),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    INVALID_ID_ERROR,
    RECORD_MISS_ERROR,
    {
      reason: 'format_unsupported',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The instance does not offer this export format (HTTP 406)',
      recovery:
        'Call invenio_describe_instance to see which export formats this instance offers, then pick one of those.',
    },
  ],

  async handler(input, ctx) {
    const service = getInvenioService();
    const rec = await resolveRecordInput(service, input.id, false, ctx);
    const accept = EXPORT_FORMATS[input.format];
    const out = await service.exportRecord(rec.recid, accept, input.max_chars * 4, ctx);
    if (out.status === 406) {
      throw ctx.fail(
        'format_unsupported',
        `This instance does not offer the ${input.format} export.`,
      );
    }
    const truncated = out.more || out.text.length > input.max_chars;
    return {
      record_id: rec.recid,
      visibility_level: rec.level,
      format: input.format,
      media_type: accept,
      truncated,
      content: out.text.slice(0, input.max_chars),
    };
  },

  format: (r) => [
    {
      type: 'text',
      text: [
        visibilityLine(r.visibility_level),
        `**Record:** ${r.record_id} | **Format:** ${r.format} | **Media type:** ${r.media_type} | **Truncated:** ${r.truncated}`,
        '',
        fence(r.content, { key: `export ${r.format}`, recid: r.record_id }),
      ].join('\n'),
    },
  ],
});
