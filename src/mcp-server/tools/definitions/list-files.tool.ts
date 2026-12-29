/**
 * @fileoverview invenio_list_files — a record's (or draft's) file manifest, or the
 * members of one ZIP file, with the record's visibility level.
 * @module mcp-server/tools/definitions/list-files
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { type FileEntry, fileEntries } from '@/services/invenio/normalize.js';
import {
  INVALID_ID_ERROR,
  RECORD_MISS_ERROR,
  UPSTREAM_ERRORS,
  VisibilitySchema,
  visibilityLine,
} from '../common.js';
import { inline } from '../render.js';
import { resolveRecordInput } from '../resolve.js';
import { blankToUndefined } from '../schema-helpers.js';

const LIMIT_CAP = 500;

export const listFiles = tool('invenio_list_files', {
  title: 'List record files',
  description:
    "Page a record's file manifest (or its draft's, with draft: true), or list the members of one ZIP file with archive_key. Entries carry key, size, MIME type and checksum. The record's visibility level comes first: files of a non-public record are not for sharing outside the organization.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    id: z.string().trim().min(1).max(500).describe('Record id, DOI, or record URL.'),
    draft: z
      .boolean()
      .default(false)
      .describe("List the draft's files instead of the published record's."),
    archive_key: z
      .preprocess(blankToUndefined, z.string().max(1000).optional())
      .describe('Key of a .zip file in the record: list its members instead of the manifest.'),
    key_contains: z
      .preprocess(blankToUndefined, z.string().max(200).optional())
      .describe('Keep only keys containing this text (case-insensitive).'),
    offset: z.number().int().min(0).default(0).describe('Entries to skip.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(LIMIT_CAP)
      .default(50)
      .describe(`Entries to return, up to ${LIMIT_CAP}.`),
  }),
  output: z.object({
    record_id: z.string().describe('Record id.'),
    visibility_level: VisibilitySchema,
    files_restricted: z.boolean().describe('True when the files are not public.'),
    archive_key: z.string().optional().describe('The ZIP listed, when archive_key was given.'),
    total: z.number().describe('Entries after the key filter.'),
    has_more: z.boolean().describe('True when entries remain past this page.'),
    next_offset: z.number().optional().describe('Offset of the next page, when has_more.'),
    archive_truncated: z
      .boolean()
      .optional()
      .describe('True when InvenioRDM cut the ZIP listing short.'),
    entries: z
      .array(
        z
          .object({
            key: z
              .string()
              .describe('File key, or member path inside the ZIP — feeds invenio_read_file.'),
            size: z.number().optional().describe('Bytes.'),
            mimetype: z.string().optional().describe('MIME type.'),
            checksum: z.string().optional().describe('Checksum.'),
          })
          .describe('One file or member.'),
      )
      .describe('Entries on this page.'),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    INVALID_ID_ERROR,
    RECORD_MISS_ERROR,
    {
      reason: 'not_an_archive',
      code: JsonRpcErrorCode.ValidationError,
      when: 'archive_key is not a .zip file of the record',
      recovery:
        'Call invenio_list_files without archive_key to see the keys, then pass a key ending in .zip.',
    },
  ],

  async handler(input, ctx) {
    const service = getInvenioService();
    const rec = await resolveRecordInput(service, input.id, input.draft, ctx);
    let entries: FileEntry[];
    let archiveTruncated: boolean | undefined;
    if (input.archive_key) {
      if (!input.archive_key.toLowerCase().endsWith('.zip') || input.draft) {
        throw ctx.fail('not_an_archive', 'Only ZIP files of a published record can be listed.');
      }
      const listing = await service.listContainer(rec.recid, input.archive_key, ctx);
      entries = fileEntries(listing.entries);
      archiveTruncated = listing.truncated === true;
    } else {
      const manifest = await service.listFiles(rec.recid, input.draft, ctx);
      entries = fileEntries(manifest.entries);
    }
    const needle = input.key_contains?.toLowerCase();
    const filtered = needle ? entries.filter((e) => e.key.toLowerCase().includes(needle)) : entries;
    const pageEntries = filtered
      .slice(input.offset, input.offset + input.limit)
      .map(({ status: _s, ...e }) => e);
    const hasMore = input.offset + input.limit < filtered.length;
    return {
      record_id: rec.recid,
      visibility_level: rec.level,
      files_restricted: rec.raw.access?.files !== 'public',
      ...(input.archive_key ? { archive_key: input.archive_key } : {}),
      total: filtered.length,
      has_more: hasMore,
      ...(hasMore ? { next_offset: input.offset + input.limit } : {}),
      ...(archiveTruncated !== undefined ? { archive_truncated: archiveTruncated } : {}),
      entries: pageEntries,
    };
  },

  format: (r) => {
    const lines = [
      visibilityLine(r.visibility_level, r.files_restricted),
      `**Record:** ${r.record_id} | **Files restricted:** ${r.files_restricted}${r.archive_key ? ` | **Archive:** ${inline(r.archive_key)}` : ''}`,
      `**Total:** ${r.total} | **Has more:** ${r.has_more}${r.next_offset !== undefined ? ` | **Next offset:** ${r.next_offset}` : ''}${r.archive_truncated !== undefined ? ` | **Archive listing truncated:** ${r.archive_truncated}` : ''}`,
      '',
    ];
    if (!r.entries.length) lines.push('No entries.');
    for (const e of r.entries) {
      lines.push(
        `- ${inline(e.key)}${e.size !== undefined ? ` — ${e.size} bytes` : ''}${e.mimetype ? ` — ${e.mimetype}` : ''}${e.checksum ? ` — ${e.checksum}` : ''}`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
