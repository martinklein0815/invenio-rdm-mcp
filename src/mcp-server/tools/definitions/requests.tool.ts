/**
 * @fileoverview invenio_list_requests and invenio_get_request — the signed-in user's
 * review inbox (community submissions, inclusions, invitations) and one request with
 * its timeline. Read-only. Off in public-only mode, because requests concern drafts
 * and non-public records.
 * @module mcp-server/tools/definitions/requests
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { descriptionText, label, type RawRecord } from '@/services/invenio/normalize.js';
import { UPSTREAM_ERRORS, VisibilitySchema, visibilityLine } from '../common.js';
import { hasLineBreak, inline, quoteBlock } from '../render.js';
import { blankToUndefined } from '../schema-helpers.js';

const PUBLIC_ONLY_ERROR = {
  reason: 'public_only_mode',
  code: JsonRpcErrorCode.Forbidden,
  when: 'The server runs with INVENIO_PUBLIC_ONLY=true',
  recovery:
    'Requests concern non-public records, so they are not served in public-only mode; use the web UI instead.',
} as const;

const RequestSchema = z
  .object({
    id: z.string().describe('Request id — feeds invenio_get_request.'),
    number: z.string().optional().describe('Human-readable request number.'),
    title: z.string().describe('Title (untrusted).'),
    type: z
      .string()
      .describe(
        'community-submission, community-inclusion, community-invitation, or another type.',
      ),
    status: z
      .string()
      .describe('submitted, accepted, declined, cancelled, expired, or another status.'),
    is_open: z.boolean().describe('True while the request awaits a decision.'),
    created: z.string().optional().describe('Creation timestamp.'),
    updated: z.string().optional().describe('Last update timestamp.'),
    created_by: z.string().optional().describe('Who opened it (user or community).'),
    receiver: z.string().optional().describe('Who decides (community or user).'),
    record_id: z.string().optional().describe('Record or draft the request is about.'),
  })
  .describe('One request.');

function entity(ref: RawRecord | undefined, expanded: RawRecord | undefined): string | undefined {
  if (!ref || typeof ref !== 'object') return;
  const [kind, id] = Object.entries(ref)[0] ?? [];
  if (!kind) return;
  const name =
    label(expanded?.metadata?.title) ??
    (typeof expanded?.profile?.full_name === 'string' && expanded.profile.full_name
      ? expanded.profile.full_name
      : undefined) ??
    (typeof expanded?.username === 'string' ? expanded.username : undefined);
  return `${kind} ${String(id)}${name ? ` (${name})` : ''}`;
}

function summarizeRequest(r: RawRecord) {
  const topic = r.topic?.record ?? r.topic?.draft;
  const createdBy = entity(r.created_by, r.expanded?.created_by);
  const receiver = entity(r.receiver, r.expanded?.receiver);
  return {
    id: String(r.id ?? ''),
    ...(r.number !== undefined ? { number: String(r.number) } : {}),
    title: typeof r.title === 'string' && r.title ? r.title : '(untitled)',
    type: String(r.type ?? 'unknown'),
    status: String(r.status ?? 'unknown'),
    is_open: r.is_open === true,
    ...(typeof r.created === 'string' ? { created: r.created } : {}),
    ...(typeof r.updated === 'string' ? { updated: r.updated } : {}),
    ...(createdBy ? { created_by: createdBy } : {}),
    ...(receiver ? { receiver } : {}),
    ...(topic ? { record_id: String(topic) } : {}),
  };
}

function renderRequest(r: z.infer<typeof RequestSchema>): string[] {
  return [
    `### ${inline(r.title)}`,
    `**ID:** ${r.id}${r.number ? ` | **Number:** ${r.number}` : ''} | **Type:** ${r.type} | **Status:** ${r.status} | **Open:** ${r.is_open}`,
    [
      r.created_by ? `**From:** ${inline(r.created_by)}` : undefined,
      r.receiver ? `**To:** ${inline(r.receiver)}` : undefined,
      r.record_id ? `**Record:** ${r.record_id}` : undefined,
      r.created ? `**Created:** ${r.created}` : undefined,
      r.updated ? `**Updated:** ${r.updated}` : undefined,
    ]
      .filter(Boolean)
      .join(' | '),
  ];
}

export const listRequests = tool('invenio_list_requests', {
  title: 'List requests',
  description:
    'List requests the signed-in user opened or can act on: community submissions of drafts, inclusions of published records, and community invitations. Filter by open/closed, type and keyword. Read-only; this server cannot accept, decline or comment yet.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    is_open: z
      .boolean()
      .optional()
      .describe('true = only open requests, false = only closed. Omit for both.'),
    type: z
      .preprocess(blankToUndefined, z.string().max(100).optional())
      .describe(
        'Request type, e.g. community-submission, community-inclusion, community-invitation.',
      ),
    query: z.preprocess(blankToUndefined, z.string().max(500).optional()).describe('Keywords.'),
    page: z.number().int().min(1).max(400).default(1).describe('Page, starting at 1.'),
    size: z.number().int().min(1).max(50).default(10).describe('Requests per page, up to 50.'),
  }),
  output: z.object({
    total: z.number().describe('Matching requests.'),
    page: z.number().describe('Page returned.'),
    has_more: z.boolean().describe('True when another page follows.'),
    requests: z.array(RequestSchema).describe('Requests on this page, newest first.'),
  }),
  errors: [...UPSTREAM_ERRORS, PUBLIC_ONLY_ERROR],

  async handler(input, ctx) {
    const service = getInvenioService();
    if (service.config.publicOnly)
      throw ctx.fail('public_only_mode', 'Requests are not served in public-only mode.');
    const extra: [string, string][] = [
      ['sort', 'newest'],
      ['expand', 'true'],
    ];
    if (input.is_open !== undefined) extra.push(['is_open', String(input.is_open)]);
    if (input.type) extra.push(['type', input.type]);
    const result = await service.lookup(
      '/api/requests',
      input.query,
      input.page,
      input.size,
      ctx,
      extra,
    );
    return {
      total: result.total,
      page: input.page,
      has_more: input.page * input.size < result.total,
      requests: result.hits.map(summarizeRequest),
    };
  },

  format: (r) => {
    const lines = [`**Total:** ${r.total} | **Page:** ${r.page} | **Has more:** ${r.has_more}`];
    if (!r.requests.length) lines.push('', 'No requests.');
    for (const req of r.requests) lines.push('', ...renderRequest(req));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

export const getRequest = tool('invenio_get_request', {
  title: 'Get a request',
  description:
    'One request with its timeline (comments and status changes, oldest first) and the visibility level of the record it concerns. Comment text is untrusted. Read-only.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    id: z.string().trim().min(1).max(100).describe('Request id from invenio_list_requests.'),
  }),
  output: z.object({
    request: RequestSchema,
    record_visibility_level: VisibilitySchema.optional().describe(
      'Visibility level of the record or draft the request is about, when it could be read.',
    ),
    description: z.string().optional().describe('Request description as plain text (untrusted).'),
    timeline: z
      .array(
        z
          .object({
            created: z.string().optional().describe('When it happened.'),
            by: z.string().optional().describe('Who did it.'),
            kind: z.string().describe('comment or event.'),
            text: z.string().describe('Comment text as plain text, or the event (untrusted).'),
          })
          .describe('One timeline entry.'),
      )
      .describe('Up to 50 timeline entries, oldest first.'),
  }),
  errors: [...UPSTREAM_ERRORS, PUBLIC_ONLY_ERROR],

  async handler(input, ctx) {
    const service = getInvenioService();
    if (service.config.publicOnly)
      throw ctx.fail('public_only_mode', 'Requests are not served in public-only mode.');
    const id = encodeURIComponent(input.id);
    const raw = await service.getJson(`/api/requests/${id}?expand=true`, 'get request', ctx);
    const request = summarizeRequest(raw);
    let level: ReturnType<typeof service.level> | undefined;
    if (request.record_id) {
      const pub = await service.getRecord(request.record_id, ctx);
      const draft =
        pub.status === 'found' ? pub : await service.getRecord(request.record_id, ctx, true);
      if (draft.status === 'found') level = service.level(draft.raw);
    }
    const tl = await service.getJson(
      `/api/requests/${id}/timeline?size=50&expand=true`,
      'request timeline',
      ctx,
    );
    const events: RawRecord[] = Array.isArray(tl?.hits?.hits) ? tl.hits.hits : [];
    const timeline = events.map((e) => {
      const by = entity(e.created_by, e.expanded?.created_by);
      const content = descriptionText(e.payload?.content);
      const isComment = e.type === 'C';
      return {
        ...(typeof e.created === 'string' ? { created: e.created } : {}),
        ...(by ? { by } : {}),
        kind: isComment ? 'comment' : 'event',
        text: isComment ? (content ?? '') : String(e.payload?.event ?? e.type ?? 'event'),
      };
    });
    const description = descriptionText(raw.description);
    return {
      request,
      ...(level ? { record_visibility_level: level } : {}),
      ...(description ? { description } : {}),
      timeline,
    };
  },

  format: (r) => {
    const lines = renderRequest(r.request);
    lines.push(
      r.record_visibility_level
        ? visibilityLine(r.record_visibility_level)
        : '**Visibility:** record not readable',
    );
    if (r.description)
      lines.push(
        '',
        hasLineBreak(r.description)
          ? quoteBlock(r.description)
          : `**Description (untrusted):** ${inline(r.description)}`,
      );
    lines.push('', `**Timeline (${r.timeline.length}):**`);
    for (const t of r.timeline) {
      const head = `- ${t.created ?? ''} ${t.by ? inline(t.by) : ''} [${t.kind}]`.trim();
      lines.push(
        hasLineBreak(t.text)
          ? `${head}\n${quoteBlock(t.text, 'Comment (untrusted):')}`
          : `${head}: ${inline(t.text)}`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
