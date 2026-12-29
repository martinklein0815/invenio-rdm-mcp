/**
 * @fileoverview invenio_upload_file and invenio_delete_draft_file: add files to, or
 * remove them from, one of the signed-in user's drafts. Registered only when
 * INVENIO_ENABLE_WRITES=true.
 * @module mcp-server/tools/definitions/draft-files
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  localSource,
  textSource,
  type UploadSource,
  urlSource,
} from '@/services/invenio/upload-source.js';
import { UPSTREAM_ERRORS, VisibilitySchema, visibilityLine } from '../common.js';
import { inline } from '../render.js';
import {
  DraftIdSchema,
  draftIdOf,
  getWriter,
  RECORD_UNAVAILABLE_WRITE_ERROR,
  WRITE_ERRORS,
} from '../write-common.js';

const KEY = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((k) => !k.includes('/') && !k.includes('\\') && k !== '.' && k !== '..', {
    message: 'A file key is a plain file name without slashes.',
  });

const SOURCE_ERRORS = [
  {
    reason: 'local_uploads_disabled',
    code: JsonRpcErrorCode.Forbidden,
    when: 'path was given but INVENIO_UPLOAD_DIRS is not set, or the server is hosted (it never reads its own disk)',
    thrownBy: 'service',
    recovery:
      "Upload from a public https URL or as inline text instead; local paths work only when the server runs on the user's own computer with INVENIO_UPLOAD_DIRS set.",
  },
  {
    reason: 'path_not_allowed',
    code: JsonRpcErrorCode.Forbidden,
    when: 'The path is outside the upload folders, hidden, relative, or not a regular file',
    thrownBy: 'service',
    recovery:
      'Use a file inside one of the folders named in the message; hidden files are never uploaded.',
  },
  {
    reason: 'url_not_allowed',
    code: JsonRpcErrorCode.Forbidden,
    when: 'The URL is not https, carries credentials, or points at a private or local host',
    thrownBy: 'service',
    recovery:
      'Use a public https URL, or download the file into an upload folder and pass its path.',
  },
  {
    reason: 'source_not_found',
    code: JsonRpcErrorCode.NotFound,
    when: 'The local file does not exist or the URL did not answer with a file',
    thrownBy: 'service',
    recovery: 'Check the path or URL and call again.',
  },
  {
    reason: 'source_too_large',
    code: JsonRpcErrorCode.ValidationError,
    when: 'The file is over INVENIO_MAX_UPLOAD_BYTES (or inline text over 1 MiB)',
    thrownBy: 'service',
    recovery: 'Upload a smaller file, or upload it in the web UI.',
  },
  {
    reason: 'key_required',
    code: JsonRpcErrorCode.ValidationError,
    when: 'Inline text was given without a key',
    thrownBy: 'service',
    recovery: 'Pass a key with the text, e.g. README.md.',
  },
] as const;

export const uploadFile = tool('invenio_upload_file', {
  title: 'Upload a file to a draft',
  description:
    "Add one file to one of the signed-in user's drafts, from exactly one source: path (a local file inside the folders set in INVENIO_UPLOAD_DIRS), url (a public https URL), or text (up to 1 MiB, e.g. a README). The file inherits the draft's Internal visibility. Refused for drafts of public records and for published versions (start a new version first).",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    id: DraftIdSchema,
    path: z
      .string()
      .max(4096)
      .optional()
      .describe('Absolute path of a local file inside an upload folder.'),
    url: z.string().max(4096).optional().describe('Public https URL to fetch the file from.'),
    text: z.string().optional().describe('File content as text (UTF-8), up to 1 MiB.'),
    key: KEY.optional().describe(
      'File name in the record; defaults to the source file name. Required with text.',
    ),
    replace: z.boolean().default(false).describe('Replace a file with the same key in the draft.'),
  }),
  output: z.object({
    id: z.string().describe('Draft id.'),
    visibility_level: VisibilitySchema,
    key: z.string().describe('File name in the record.'),
    size: z.number().describe('Bytes uploaded.'),
    checksum: z.string().optional().describe('Checksum InvenioRDM computed, e.g. md5:….'),
    status: z.string().optional().describe('File status, completed when the upload is committed.'),
    source: z.string().describe('Where the bytes came from (path, URL, or inline text).'),
    replaced: z.boolean().describe('True when a file with the same key was replaced.'),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    ...WRITE_ERRORS,
    ...SOURCE_ERRORS,
    RECORD_UNAVAILABLE_WRITE_ERROR,
    {
      reason: 'one_source',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Not exactly one of path, url and text was given',
      recovery: 'Pass exactly one of path, url or text.',
    },
    {
      reason: 'file_exists',
      code: JsonRpcErrorCode.Conflict,
      when: 'The draft already has a file with this key',
      recovery: 'Pass replace: true to overwrite it, or another key.',
    },
    {
      reason: 'files_disabled',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The draft is metadata-only',
      recovery: 'Turn files on with invenio_update_draft (files_enabled: true), then upload.',
    },
  ],

  async handler(input, ctx) {
    const sources = [input.path, input.url, input.text].filter((s) => s !== undefined);
    if (sources.length !== 1)
      throw ctx.fail('one_source', 'Pass exactly one of path, url or text.');
    const writer = getWriter();
    const config = writer.service.config;
    const recid = draftIdOf(input.id);
    const draft = await writer.getWritableDraft(recid, ctx);
    if (draft.files?.enabled === false) {
      throw ctx.fail('files_disabled', `Draft ${recid} is metadata-only.`);
    }
    let source: UploadSource;
    if (input.text !== undefined) source = textSource(input.text, input.key);
    else if (input.path !== undefined) {
      // Hosted mode reads no files from the server's own disk, whatever INVENIO_UPLOAD_DIRS says.
      const dirs = config.tokenSource === 'request' ? [] : config.uploadDirs;
      source = await localSource(input.path, dirs, config.maxUploadBytes);
    } else {
      source = await urlSource(input.url ?? '', config.maxUploadBytes, config.uploadTimeoutMs);
    }
    const key = KEY.parse(input.key ?? source.suggestedKey);
    const existing = await writer.draftFiles(recid, ctx);
    const exists = existing.some((f) => f?.key === key);
    if (exists && !input.replace) {
      throw ctx.fail('file_exists', `Draft ${recid} already has ${key}.`);
    }
    if (exists) await writer.deleteFile(recid, key, ctx);
    const committed = await writer.uploadFile(recid, key, source, config.uploadTimeoutMs, ctx);
    ctx.log.notice('File uploaded', { tool: 'invenio_upload_file', recid, key, size: source.size });
    const checksum = typeof committed?.checksum === 'string' ? committed.checksum : undefined;
    const status = typeof committed?.status === 'string' ? committed.status : undefined;
    return {
      id: recid,
      visibility_level: writer.service.level(draft),
      key,
      size: typeof committed?.size === 'number' ? committed.size : source.size,
      ...(checksum ? { checksum } : {}),
      ...(status ? { status } : {}),
      source: source.origin,
      replaced: exists,
    };
  },

  format: (r) => [
    {
      type: 'text',
      text: [
        `**Uploaded** ${inline(r.key)} to draft ${r.id}${r.replaced ? ' (replaced the earlier file)' : ''}`,
        visibilityLine(r.visibility_level),
        `**Size:** ${r.size} bytes | **Checksum:** ${r.checksum ?? 'not reported'} | **Status:** ${r.status ?? 'not reported'}`,
        `**Source:** ${inline(r.source)}`,
      ].join('\n'),
    },
  ],
});

export const deleteDraftFile = tool('invenio_delete_draft_file', {
  title: 'Remove a file from a draft',
  description:
    "Remove one file from one of the signed-in user's drafts. Published versions keep their files; this only changes the draft. Refused for drafts of public records.",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({
    id: DraftIdSchema,
    key: KEY.describe('File name to remove (see invenio_list_files with draft: true).'),
  }),
  output: z.object({
    id: z.string().describe('Draft id.'),
    key: z.string().describe('File removed.'),
    remaining: z.number().describe('Files left in the draft.'),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    ...WRITE_ERRORS,
    RECORD_UNAVAILABLE_WRITE_ERROR,
    {
      reason: 'file_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The draft has no file with this key',
      recovery: 'List the draft files with invenio_list_files (draft: true) and use an exact key.',
    },
  ],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    await writer.getWritableDraft(recid, ctx);
    const files = await writer.draftFiles(recid, ctx);
    if (!files.some((f) => f?.key === input.key)) {
      throw ctx.fail('file_not_found', `Draft ${recid} has no file ${input.key}.`);
    }
    await writer.deleteFile(recid, input.key, ctx);
    ctx.log.notice('Draft file removed', {
      tool: 'invenio_delete_draft_file',
      recid,
      key: input.key,
    });
    return { id: recid, key: input.key, remaining: files.length - 1 };
  },

  format: (r) => [
    {
      type: 'text',
      text: `**Removed** ${inline(r.key)} from draft ${r.id}. **Files left:** ${r.remaining}`,
    },
  ],
});
