/**
 * @fileoverview Actions on community requests: accept, decline, cancel, comment. The
 * server adds rules on top of InvenioRDM's permission checks:
 *
 * - Requests about public release are never acted on (no accept, decline, cancel or
 *   comment), so the server can never stand in for the review and release process.
 * - Accept, decline and cancel are limited to community submissions and inclusions;
 *   invitations and membership requests stay in the web UI (no member management).
 * - Accept is refused when the record is public or its level cannot be read, because
 *   accepting a submission publishes the draft as it stands.
 *
 * @module services/invenio/request-actions
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { forbidden } from '@cyanheads/mcp-ts-core/errors';
import { discardBody, readJson, seg } from './http.js';
import type { InvenioService } from './invenio-service.js';
import type { RawRecord } from './normalize.js';
import type { VisibilityLevel } from './visibility.js';

export const ACTIONABLE_TYPES = ['community-submission', 'community-inclusion'] as const;

export type RequestAction = 'accept' | 'decline' | 'cancel';

/** True for any request type that concerns public release or making something public. */
export function isReleaseRequest(type: string): boolean {
  return /release|public/i.test(type);
}

export class RequestActions {
  constructor(readonly service: InvenioService) {}

  get(id: string, ctx: Context): Promise<RawRecord> {
    return this.service.getJson(`/api/requests/${seg(id)}`, 'get request', ctx);
  }

  /** The topic record's level, read as the signed-in user; undefined when unreadable. */
  async topicLevel(request: RawRecord, ctx: Context): Promise<VisibilityLevel | undefined> {
    const recid = request?.topic?.record ?? request?.topic?.draft;
    if (!recid) return undefined;
    const draftFirst = request.type === 'community-submission';
    const first = await this.service.getRecord(String(recid), ctx, draftFirst);
    const found =
      first.status === 'found'
        ? first
        : await this.service.getRecord(String(recid), ctx, !draftFirst);
    return found.status === 'found' ? this.service.level(found.raw) : undefined;
  }

  /** Throws unless the server may act on this request at all. */
  assertActionable(request: RawRecord, action: RequestAction | 'comment'): void {
    const type = String(request?.type ?? '');
    if (isReleaseRequest(type)) {
      throw forbidden(
        `Request ${String(request?.id)} is a ${type} request. Public release is decided only through the review and release process, never through this server.`,
        { reason: 'release_request_refused', type },
      );
    }
    if (action !== 'comment' && !(ACTIONABLE_TYPES as readonly string[]).includes(type)) {
      throw forbidden(
        `This server acts only on community submissions and inclusions; ${type} requests stay in the web UI.`,
        { reason: 'request_type_not_supported', type },
      );
    }
  }

  async act(
    id: string,
    action: RequestAction,
    commentHtml: string | undefined,
    ctx: Context,
  ): Promise<RawRecord> {
    const res = await this.service.http.request(
      {
        operation: `${action} request`,
        path: `/api/requests/${seg(id)}/actions/${action}`,
        method: 'POST',
        body: commentHtml ? { payload: { content: commentHtml, format: 'html' } } : {},
      },
      ctx,
    );
    return readJson<RawRecord>(res).catch(() => ({}));
  }

  async comment(id: string, commentHtml: string, ctx: Context): Promise<void> {
    const res = await this.service.http.request(
      {
        operation: 'comment on request',
        path: `/api/requests/${seg(id)}/comments`,
        method: 'POST',
        body: { payload: { content: commentHtml, format: 'html' } },
      },
      ctx,
    );
    await discardBody(res);
  }
}
