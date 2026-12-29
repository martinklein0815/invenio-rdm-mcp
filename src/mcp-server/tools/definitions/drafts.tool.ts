/**
 * @fileoverview Draft tools: create, update, edit a published record, new version,
 * reserve a DOI, discard. Every draft they make is Internal; public records are refused.
 * Registered only when INVENIO_ENABLE_WRITES=true.
 * @module mcp-server/tools/definitions/drafts
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { checkConfirmToken, issueConfirmToken, principalOf } from '@/services/invenio/confirm.js';
import { buildMetadata } from '@/services/invenio/metadata-builder.js';
import { summarize } from '@/services/invenio/normalize.js';
import { UPSTREAM_ERRORS, VisibilitySchema, visibilityLine } from '../common.js';
import { inline } from '../render.js';
import {
  DraftIdSchema,
  DraftResultSchema,
  draftIdOf,
  draftResult,
  getWriter,
  PROTECTED_FIELD_ERROR,
  RECORD_UNAVAILABLE_WRITE_ERROR,
  renderDraft,
  SimpleMetadataShape,
  VISIBILITY_CHECK_ERROR,
  WRITE_ERRORS,
} from '../write-common.js';

const NotesSchema = z
  .array(z.string())
  .describe('Notes from building the metadata, e.g. an ORCID missing from the names vocabulary.');

const today = () => new Date().toISOString().slice(0, 10);

export const createDraft = tool('invenio_create_draft', {
  title: 'Create a draft',
  description:
    'Create a new draft record as the signed-in user. The draft is always Internal (visible to signed-in users once published; files restricted with internal_files_restricted) and nothing is published. Creators given by ORCID are completed from the names vocabulary. Returns the draft id and the problems InvenioRDM reports; fix them with invenio_update_draft, then add files with invenio_upload_file.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    ...SimpleMetadataShape,
    title: z.string().trim().min(1).max(1000).describe('Title.'),
    resource_type: z
      .string()
      .default('dataset')
      .describe(
        'Resource type id (default dataset; see invenio_lookup_vocabulary resource_types).',
      ),
    visibility_level: z
      .enum(['internal', 'internal_files_restricted'])
      .default('internal')
      .describe(
        'internal (record and files for all signed-in users once published) or internal_files_restricted (files for owner and named people only). Public is never possible here.',
      ),
    files_enabled: z
      .boolean()
      .default(true)
      .describe('False for a metadata-only record without files.'),
  }),
  output: z.object({
    draft: DraftResultSchema,
    notes: NotesSchema,
  }),
  errors: [...UPSTREAM_ERRORS, ...WRITE_ERRORS, PROTECTED_FIELD_ERROR, VISIBILITY_CHECK_ERROR],

  async handler(input, ctx) {
    const writer = getWriter();
    const { metadata, notes } = await buildMetadata(
      writer.service,
      { ...input, publication_date: input.publication_date ?? today() },
      ctx,
    );
    const draft = await writer.create(
      { ...(input.metadata ?? {}), ...metadata },
      input.custom_fields ?? {},
      input.files_enabled,
      input.visibility_level,
      ctx,
    );
    ctx.log.notice('Draft created', { tool: 'invenio_create_draft', recid: String(draft.id) });
    return { draft: draftResult(draft, writer.field), notes };
  },

  format: (r) => {
    const lines = ['**Draft created** (not published)', '', ...renderDraft(r.draft)];
    lines.push(r.notes.length ? `**Notes:** ${r.notes.map(inline).join('; ')}` : '**Notes:** none');
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

export const updateDraft = tool('invenio_update_draft', {
  title: 'Update a draft',
  description:
    "Change fields of one of the signed-in user's drafts: only the fields given change (lists such as creators and keywords are replaced whole). Access and visibility cannot be changed, and drafts of public records are refused. Returns the problems InvenioRDM still reports. Use custom_fields for the AI-Readiness rai:* fields.",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({
    id: DraftIdSchema,
    ...SimpleMetadataShape,
    files_enabled: z
      .boolean()
      .optional()
      .describe('Switch files on or off (off only while the draft has none).'),
  }),
  output: z.object({ draft: DraftResultSchema, notes: NotesSchema }),
  errors: [
    ...UPSTREAM_ERRORS,
    ...WRITE_ERRORS,
    PROTECTED_FIELD_ERROR,
    RECORD_UNAVAILABLE_WRITE_ERROR,
  ],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    const { metadata, notes } = await buildMetadata(writer.service, input, ctx);
    const draft = await writer.update(
      recid,
      { ...(input.metadata ?? {}), ...metadata },
      input.custom_fields ?? {},
      ctx,
      input.files_enabled,
    );
    ctx.log.notice('Draft updated', { tool: 'invenio_update_draft', recid });
    return { draft: draftResult(draft, writer.field), notes };
  },

  format: (r) => {
    const lines = ['**Draft updated** (not published)', '', ...renderDraft(r.draft)];
    lines.push(r.notes.length ? `**Notes:** ${r.notes.map(inline).join('; ')}` : '**Notes:** none');
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

export const editRecord = tool('invenio_edit_record', {
  title: 'Edit a published record',
  description:
    'Open a draft of a published record so its metadata can be changed with invenio_update_draft (files of a published version cannot change; use invenio_new_version). Refused for public records. The published record stays as it is until the draft is published in the web UI.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({ id: DraftIdSchema.describe('Record id of the published record.') }),
  output: z.object({ draft: DraftResultSchema }),
  errors: [...UPSTREAM_ERRORS, ...WRITE_ERRORS, RECORD_UNAVAILABLE_WRITE_ERROR],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    const draft = await writer.edit(recid, ctx);
    ctx.log.notice('Edit draft opened', { tool: 'invenio_edit_record', recid });
    return { draft: draftResult(draft, writer.field) };
  },

  format: (r) => [
    { type: 'text', text: ['**Edit draft opened**', '', ...renderDraft(r.draft)].join('\n') },
  ],
});

export const newVersion = tool('invenio_new_version', {
  title: 'Start a new version',
  description:
    'Start a new version of a published record as a draft, Internal like the previous version, optionally with the previous files imported. Refused for public records. Then change files and metadata, and publish in the web UI.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    id: DraftIdSchema.describe('Record id of any published version.'),
    import_files: z
      .boolean()
      .default(true)
      .describe("Copy the previous version's files into the new draft."),
  }),
  output: z.object({ draft: DraftResultSchema }),
  errors: [
    ...UPSTREAM_ERRORS,
    ...WRITE_ERRORS,
    RECORD_UNAVAILABLE_WRITE_ERROR,
    VISIBILITY_CHECK_ERROR,
  ],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    const draft = await writer.newVersion(recid, input.import_files, ctx);
    ctx.log.notice('New version started', {
      tool: 'invenio_new_version',
      recid,
      new_recid: String(draft.id),
    });
    return { draft: draftResult(draft, writer.field) };
  },

  format: (r) => [
    {
      type: 'text',
      text: ['**New version draft** (not published)', '', ...renderDraft(r.draft)].join('\n'),
    },
  ],
});

export const reserveDoi = tool('invenio_reserve_doi', {
  title: 'Reserve a DOI',
  description:
    'Reserve a DOI for a draft so it can be cited before publication. The DOI is registered only when the record is published. Fails when the instance does not mint DOIs.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({ id: DraftIdSchema }),
  output: z.object({ draft: DraftResultSchema }),
  errors: [...UPSTREAM_ERRORS, ...WRITE_ERRORS, RECORD_UNAVAILABLE_WRITE_ERROR],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    const draft = await writer.reserveDoi(recid, ctx);
    ctx.log.notice('DOI reserved', { tool: 'invenio_reserve_doi', recid });
    return { draft: draftResult(draft, writer.field) };
  },

  format: (r) => [
    { type: 'text', text: ['**DOI reserved**', '', ...renderDraft(r.draft)].join('\n') },
  ],
});

export const discardDraft = tool('invenio_discard_draft', {
  title: 'Discard a draft',
  description:
    "Discard one of the signed-in user's drafts: a never-published draft is deleted with its files; for a published record only the pending edits go. Two steps: call without confirm_token to get a preview and a token (valid 10 minutes), show the preview to the user, and call again with the token only after they agree. Refused for public records.",
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    id: DraftIdSchema,
    confirm_token: z
      .string()
      .max(200)
      .optional()
      .describe('Token from the preview call. Pass it only after the user agreed to discard.'),
  }),
  output: z.object({
    status: z
      .enum(['preview', 'discarded'])
      .describe('preview: nothing changed yet; discarded: done.'),
    id: z.string().describe('Draft id.'),
    title: z.string().describe('Draft title (untrusted).'),
    visibility_level: VisibilitySchema,
    is_published: z
      .boolean()
      .describe('True when only pending edits of a published record are discarded.'),
    file_count: z.number().describe('Files in the draft.'),
    effect: z.string().describe('What discarding does to this draft.'),
    confirm_token: z.string().optional().describe('Pass back to discard; preview only.'),
    expires_at: z.string().optional().describe('When the token expires; preview only.'),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    ...WRITE_ERRORS,
    RECORD_UNAVAILABLE_WRITE_ERROR,
    {
      reason: 'confirm_invalid',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The token is expired, forged, for another draft, or the draft changed since the preview',
      recovery:
        'Call again without confirm_token for a fresh preview, show it to the user, and confirm again.',
    },
  ],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    const draft = await writer.getWritableDraft(recid, ctx);
    const s = summarize(draft, writer.field);
    const isPublished = draft.is_published === true;
    const fileCount = Number(draft.files?.count ?? 0) || 0;
    const effect = isPublished
      ? 'Pending edits are dropped; the published record stays as it is.'
      : `The draft and its ${fileCount} file(s) are deleted permanently.`;
    const base = {
      id: recid,
      title: s.title,
      visibility_level: s.visibility_level,
      is_published: isPublished,
      file_count: fileCount,
      effect,
    };
    if (!input.confirm_token) {
      const { token, expiresAt } = issueConfirmToken(
        'discard',
        recid,
        draft.revision_id,
        principalOf(ctx),
      );
      return { status: 'preview' as const, ...base, confirm_token: token, expires_at: expiresAt };
    }
    const check = checkConfirmToken(
      input.confirm_token,
      'discard',
      recid,
      draft.revision_id,
      principalOf(ctx),
    );
    if (check !== 'ok') {
      throw ctx.fail(
        'confirm_invalid',
        check === 'expired'
          ? 'The confirm token expired.'
          : 'The confirm token does not match this draft as it is now.',
      );
    }
    await writer.discard(recid, ctx);
    ctx.log.notice('Draft discarded', { tool: 'invenio_discard_draft', recid });
    return { status: 'discarded' as const, ...base };
  },

  format: (r) => {
    const lines = [
      r.status === 'preview'
        ? '**Preview: nothing discarded yet.** Show this to the user and call again with confirm_token only if they agree.'
        : '**Discarded.**',
      '',
      `### ${inline(r.title)}`,
      visibilityLine(r.visibility_level),
      `**Status:** ${r.status} | **ID:** ${r.id} | **Published before:** ${r.is_published} | **Files:** ${r.file_count}`,
      `**Effect:** ${r.effect}`,
    ];
    if (r.confirm_token)
      lines.push(`**confirm_token:** ${r.confirm_token} (expires ${r.expires_at})`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
