/**
 * @fileoverview Phase 3 write tools: publish Internal (two-step), choose between the two
 * internal levels, submit to a community, and act on community requests (accept is
 * two-step). Registered only when INVENIO_ENABLE_WRITES=true.
 * @module mcp-server/tools/definitions/publish
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { checkConfirmToken, issueConfirmToken, principalOf } from '@/services/invenio/confirm.js';
import { validationIssues } from '@/services/invenio/drafts.js';
import { textToHtml } from '@/services/invenio/metadata-builder.js';
import { label, type RawRecord, summarize } from '@/services/invenio/normalize.js';
import { RequestActions } from '@/services/invenio/request-actions.js';
import type { VisibilityLevel } from '@/services/invenio/visibility.js';
import {
  RecordSummarySchema,
  renderSummary,
  UPSTREAM_ERRORS,
  VisibilitySchema,
  visibilityLine,
} from '../common.js';
import { inline } from '../render.js';
import {
  DraftIdSchema,
  DraftResultSchema,
  draftIdOf,
  draftResult,
  getWriter,
  RECORD_UNAVAILABLE_WRITE_ERROR,
  renderDraft,
  renderIssues,
  ValidationIssueSchema,
  VISIBILITY_CHECK_ERROR,
  WRITE_ERRORS,
} from '../write-common.js';

const CONFIRM_ERROR = {
  reason: 'confirm_invalid',
  code: JsonRpcErrorCode.ValidationError,
  when: 'The token is expired, forged, for another item, or the item changed since the preview',
  recovery:
    'Call again without confirm_token for a fresh preview, show it to the user, and confirm again.',
} as const;

const InternalLevelSchema = z
  .enum(['internal', 'internal_files_restricted'])
  .describe(
    'internal (record and files for all signed-in users) or internal_files_restricted (files for owner and named people only).',
  );

export const publishRecord = tool('invenio_publish', {
  title: 'Publish a draft as Internal',
  description:
    "Publish one of the signed-in user's drafts as Internal, the only publishing mode: the server sets the draft to its internal level (internal unless it is internal_files_restricted), publishes, reads the record back and reports a failure if it is not Internal. Public release is never possible here. Two steps: call without confirm_token for a preview and a token (valid 10 minutes), show the preview to the user, and call again with the token only after they agree. Drafts submitted to a community are published by its curators instead.",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    id: DraftIdSchema,
    confirm_token: z
      .string()
      .max(200)
      .optional()
      .describe('Token from the preview call. Pass it only after the user agreed to publish.'),
  }),
  output: z.object({
    status: z
      .enum(['preview', 'published', 'blocked'])
      .describe(
        'preview: nothing changed; published: done; blocked: validation problems must be fixed first.',
      ),
    id: z.string().describe('Record id.'),
    title: z.string().describe('Title (untrusted).'),
    level_now: VisibilitySchema.describe('Visibility level of the draft now.'),
    level_after: InternalLevelSchema.describe('Level the record is published at.'),
    is_new_version_or_edit: z
      .boolean()
      .describe('True when this publishes changes to an existing record.'),
    file_count: z.number().describe('Files in the draft.'),
    validation_errors: z
      .array(ValidationIssueSchema)
      .describe('Problems InvenioRDM reports; publishing needs none.'),
    confirm_token: z.string().optional().describe('Pass back to publish; preview only.'),
    expires_at: z.string().optional().describe('When the token expires; preview only.'),
    record: RecordSummarySchema.optional().describe(
      'The published record, read back; published only.',
    ),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    ...WRITE_ERRORS,
    RECORD_UNAVAILABLE_WRITE_ERROR,
    VISIBILITY_CHECK_ERROR,
    CONFIRM_ERROR,
  ],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    const draft = await writer.getWritableDraft(recid, ctx);
    const s = summarize(draft, writer.field);
    const issues = validationIssues(draft);
    const base = {
      id: recid,
      title: s.title,
      level_now: s.visibility_level,
      level_after: writer.publishLevel(draft),
      is_new_version_or_edit: draft.is_published === true || Number(draft.versions?.index ?? 1) > 1,
      file_count: Number(draft.files?.count ?? 0) || 0,
      validation_errors: issues,
    };
    if (issues.length) return { status: 'blocked' as const, ...base };
    if (!input.confirm_token) {
      const { token, expiresAt } = issueConfirmToken(
        'publish',
        recid,
        draft.revision_id,
        principalOf(ctx),
      );
      return { status: 'preview' as const, ...base, confirm_token: token, expires_at: expiresAt };
    }
    const check = checkConfirmToken(
      input.confirm_token,
      'publish',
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
    const { record } = await writer.publishInternal(recid, ctx);
    ctx.log.notice('Published as Internal', {
      tool: 'invenio_publish',
      recid,
      level: base.level_after,
    });
    return { status: 'published' as const, ...base, record: summarize(record, writer.field) };
  },

  format: (r) => {
    const head =
      r.status === 'preview'
        ? '**Preview: nothing published yet.** Show this to the user and call again with confirm_token only if they agree.'
        : r.status === 'blocked'
          ? '**Not publishable yet:** fix the validation problems below with invenio_update_draft.'
          : '**Published as Internal.**';
    const lines = [
      head,
      '',
      `### ${inline(r.title)}`,
      `**Status:** ${r.status} | **ID:** ${r.id} | **Files:** ${r.file_count} | **Changes an existing record:** ${r.is_new_version_or_edit}`,
      `**Level now:** ${r.level_now} → **published as:** ${r.level_after}`,
      ...renderIssues(r.validation_errors),
    ];
    if (r.confirm_token)
      lines.push(`**confirm_token:** ${r.confirm_token} (expires ${r.expires_at})`);
    if (r.record) lines.push('', ...renderSummary(r.record));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

export const setVisibility = tool('invenio_set_visibility', {
  title: 'Choose the internal level of a draft',
  description:
    "Switch one of the signed-in user's drafts between the two internal levels: internal (record and files for every signed-in user) and internal_files_restricted (files for the owner and named people only). No other level is possible: nothing here makes a record public or restricted. Takes effect when the draft is published.",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({ id: DraftIdSchema, level: InternalLevelSchema }),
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
    const draft = await writer.setLevel(recid, input.level, ctx);
    ctx.log.notice('Draft level set', {
      tool: 'invenio_set_visibility',
      recid,
      level: input.level,
    });
    return { draft: draftResult(draft, writer.field) };
  },

  format: (r) => [
    {
      type: 'text',
      text: ['**Visibility set** (on the draft)', '', ...renderDraft(r.draft)].join('\n'),
    },
  ],
});

export const submitToCommunity = tool('invenio_submit_to_community', {
  title: 'Submit to a community',
  description:
    "Submit one of the signed-in user's records to a community. A never-published draft goes to the community's curators for review (they publish it, Internal as it stands); a published record gets an inclusion request. InvenioRDM refuses communities the user may not submit to, and the community's review policy applies. Public records are refused. The record's visibility does not change.",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    id: DraftIdSchema,
    community: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe('Community slug or id (see invenio_lookup_vocabulary communities, mine: true).'),
    comment: z.string().max(5000).optional().describe('Plain-text message to the curators.'),
  }),
  output: z.object({
    id: z.string().describe('Record id.'),
    kind: z
      .enum(['review_submitted', 'inclusion_requested'])
      .describe('Which kind of request was made.'),
    community: z.string().describe('Community slug.'),
    community_title: z.string().describe('Community title (untrusted).'),
    request_id: z.string().optional().describe('Request id — feeds invenio_get_request.'),
    request_status: z
      .string()
      .optional()
      .describe('Request status, e.g. submitted, or accepted when no review is needed.'),
    visibility_level: VisibilitySchema,
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    ...WRITE_ERRORS,
    RECORD_UNAVAILABLE_WRITE_ERROR,
    {
      reason: 'community_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No community with this slug or id is visible to the signed-in user',
      thrownBy: 'service',
      recovery:
        'Find the slug with invenio_lookup_vocabulary (vocabulary communities, mine: true).',
    },
  ],

  async handler(input, ctx) {
    const writer = getWriter();
    const recid = draftIdOf(input.id);
    const community = await writer.community(input.community, ctx);
    const communityId = String(community.id);
    const html = input.comment ? textToHtml(input.comment) : undefined;
    let draft = await writer.getDraft(recid, ctx).catch(() => undefined);
    let kind: 'review_submitted' | 'inclusion_requested';
    let request: RawRecord;
    let level: VisibilityLevel;
    if (draft && draft.is_published !== true) {
      draft = await writer.getWritableDraft(recid, ctx);
      level = writer.service.level(draft);
      request = await writer.submitForReview(recid, communityId, html, ctx);
      kind = 'review_submitted';
    } else {
      const published = await writer.assertPublishedNotPublic(recid, ctx);
      level = writer.service.level(published);
      request = await writer.requestInclusion(recid, communityId, ctx);
      kind = 'inclusion_requested';
      if (html && request?.request_id) {
        await new RequestActions(writer.service)
          .comment(String(request.request_id), html, ctx)
          .catch(() => undefined);
      }
    }
    const requestId = request?.id ?? request?.request_id;
    const status = request?.status;
    ctx.log.notice('Community request made', {
      tool: 'invenio_submit_to_community',
      recid,
      kind,
      community: communityId,
    });
    return {
      id: recid,
      kind,
      community: String(community.slug ?? communityId),
      community_title: label(community.metadata?.title) ?? String(community.slug ?? communityId),
      ...(requestId ? { request_id: String(requestId) } : {}),
      ...(typeof status === 'string' ? { request_status: status } : {}),
      visibility_level: level,
    };
  },

  format: (r) => [
    {
      type: 'text',
      text: [
        r.kind === 'review_submitted'
          ? `**Submitted for review** to ${inline(r.community_title)} (${inline(r.community)})`
          : `**Inclusion requested** in ${inline(r.community_title)} (${inline(r.community)})`,
        `**Kind:** ${r.kind} | **Record:** ${r.id} | **Request:** ${r.request_id ?? 'not reported'} | **Request status:** ${r.request_status ?? 'not reported'}`,
        visibilityLine(r.visibility_level),
      ].join('\n'),
    },
  ],
});

export const actOnRequest = tool('invenio_act_on_request', {
  title: 'Act on a community request',
  description:
    'Accept, decline or cancel a community submission or inclusion request, or comment on a request, as the signed-in user (InvenioRDM checks they are a curator or the creator). Accepting a submission publishes the draft as it stands, so accept is refused for public records and needs two steps: call without confirm_token for a preview, show it to the user, then call again with the token. Requests about public release are always refused; invitations and membership requests stay in the web UI.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    id: z.string().trim().min(1).max(100).describe('Request id from invenio_list_requests.'),
    action: z.enum(['accept', 'decline', 'cancel', 'comment']).describe('What to do.'),
    comment: z
      .string()
      .max(10_000)
      .optional()
      .describe('Plain-text comment; required for comment, optional otherwise.'),
    confirm_token: z
      .string()
      .max(200)
      .optional()
      .describe('Accept only: token from the preview call, after the user agreed.'),
  }),
  output: z.object({
    status: z
      .enum(['preview', 'done'])
      .describe('preview: nothing changed (accept only); done: the action was taken.'),
    id: z.string().describe('Request id.'),
    action: z.string().describe('Action requested.'),
    type: z.string().describe('Request type.'),
    title: z.string().describe('Request title (untrusted).'),
    record_id: z.string().optional().describe('Record the request is about.'),
    record_level: VisibilitySchema.optional().describe(
      'Visibility level of that record, as the signed-in user sees it.',
    ),
    request_status: z
      .string()
      .describe('Request status after the action (before it, for a preview).'),
    confirm_token: z.string().optional().describe('Pass back to accept; preview only.'),
    expires_at: z.string().optional().describe('When the token expires; preview only.'),
  }),
  errors: [
    ...UPSTREAM_ERRORS,
    CONFIRM_ERROR,
    {
      reason: 'release_request_refused',
      code: JsonRpcErrorCode.Forbidden,
      when: 'The request concerns public release',
      thrownBy: 'service',
      recovery:
        'Public release is decided only through the review and release process; tell the user to use it.',
    },
    {
      reason: 'request_type_not_supported',
      code: JsonRpcErrorCode.Forbidden,
      when: 'The request is not a community submission or inclusion (e.g. an invitation)',
      thrownBy: 'service',
      recovery: 'Tell the user to handle this request in the web UI.',
    },
    {
      reason: 'comment_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'action is comment but no comment was given',
      recovery: 'Pass the comment text in comment.',
    },
    {
      reason: 'record_not_verifiable',
      code: JsonRpcErrorCode.Forbidden,
      when: 'Accept: the record is public, or its visibility cannot be read',
      recovery: 'Do not accept here; tell the user to review the record and decide in the web UI.',
    },
  ],

  async handler(input, ctx) {
    const actions = new RequestActions(getWriter().service);
    const request = await actions.get(input.id, ctx);
    actions.assertActionable(request, input.action);
    const recid = request?.topic?.record ?? request?.topic?.draft;
    const html = input.comment ? textToHtml(input.comment) : undefined;
    const base = {
      id: input.id,
      action: input.action,
      type: String(request.type ?? 'unknown'),
      title: typeof request.title === 'string' && request.title ? request.title : '(untitled)',
      ...(recid ? { record_id: String(recid) } : {}),
    };
    if (input.action === 'comment') {
      if (!html) throw ctx.fail('comment_required', 'Pass the comment text.');
      await actions.comment(input.id, html, ctx);
      ctx.log.notice('Request comment', { tool: 'invenio_act_on_request', request: input.id });
      return {
        status: 'done' as const,
        ...base,
        request_status: String(request.status ?? 'unknown'),
      };
    }
    if (input.action === 'accept') {
      const level = await actions.topicLevel(request, ctx);
      if (!level || level === 'public') {
        throw ctx.fail(
          'record_not_verifiable',
          level === 'public'
            ? 'The record is public; accepting is not done through this server.'
            : 'The record could not be read, so its visibility cannot be checked.',
        );
      }
      if (!input.confirm_token) {
        const { token, expiresAt } = issueConfirmToken(
          'accept',
          input.id,
          request.revision_id,
          principalOf(ctx),
        );
        return {
          status: 'preview' as const,
          ...base,
          record_level: level,
          request_status: String(request.status ?? 'unknown'),
          confirm_token: token,
          expires_at: expiresAt,
        };
      }
      const check = checkConfirmToken(
        input.confirm_token,
        'accept',
        input.id,
        request.revision_id,
        principalOf(ctx),
      );
      if (check !== 'ok') {
        throw ctx.fail(
          'confirm_invalid',
          check === 'expired'
            ? 'The confirm token expired.'
            : 'The confirm token does not match this request as it is now.',
        );
      }
      const after = await actions.act(input.id, 'accept', html, ctx);
      ctx.log.notice('Request accepted', { tool: 'invenio_act_on_request', request: input.id });
      return {
        status: 'done' as const,
        ...base,
        record_level: level,
        request_status: String(after?.status ?? 'accepted'),
      };
    }
    const after = await actions.act(input.id, input.action, html, ctx);
    ctx.log.notice(`Request ${input.action}`, {
      tool: 'invenio_act_on_request',
      request: input.id,
    });
    return {
      status: 'done' as const,
      ...base,
      request_status: String(after?.status ?? input.action),
    };
  },

  format: (r) => {
    const lines = [
      r.status === 'preview'
        ? '**Preview: nothing accepted yet.** Accepting a submission publishes the record. Show this to the user and call again with confirm_token only if they agree.'
        : `**Done:** ${r.action}`,
      '',
      `### ${inline(r.title)}`,
      `**Status:** ${r.status} | **Action:** ${r.action} | **Request:** ${r.id} | **Type:** ${r.type} | **Request status:** ${r.request_status}`,
      `**Record:** ${r.record_id ?? 'none'}`,
    ];
    if (r.record_level) lines.push(visibilityLine(r.record_level));
    if (r.confirm_token)
      lines.push(`**confirm_token:** ${r.confirm_token} (expires ${r.expires_at})`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
