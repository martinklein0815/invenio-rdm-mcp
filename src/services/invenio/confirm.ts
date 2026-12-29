/**
 * @fileoverview Two-step confirmation for destructive writes. The first call returns a
 * preview and a short-lived token bound to the action, the record and its revision; the
 * write happens only on a second call that passes the token back unchanged. A change to
 * the record in between (a new revision) invalidates the token.
 * @module services/invenio/confirm
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from '@cyanheads/mcp-ts-core';

/** How long a confirm token stays valid. */
export const CONFIRM_TTL_MS = 10 * 60 * 1000;

const SECRET = randomBytes(32);

function sign(payload: string): string {
  return createHmac('sha256', SECRET).update(payload).digest('base64url');
}

/**
 * Who a token belongs to: in hosted mode a hash of the caller's InvenioRDM token, so a
 * confirm token issued to one person is useless to another; '' for a single-user install.
 */
export function principalOf(ctx: Pick<Context, 'auth'>): string {
  const token = ctx.auth?.token;
  return token ? createHash('sha256').update(token).digest('hex') : '';
}

function payloadOf(
  action: string,
  recid: string,
  revision: unknown,
  expires: number,
  principal: string,
): string {
  return `${action}\n${recid}\n${String(revision ?? '')}\n${expires}\n${principal}`;
}

export function issueConfirmToken(
  action: string,
  recid: string,
  revision: unknown,
  principal = '',
  now = Date.now(),
): { token: string; expiresAt: string } {
  const expires = now + CONFIRM_TTL_MS;
  const token = `${expires}.${sign(payloadOf(action, recid, revision, expires, principal))}`;
  return { token, expiresAt: new Date(expires).toISOString() };
}

/** 'ok', 'expired', or 'invalid' (wrong action, record, revision, or a forged token). */
export function checkConfirmToken(
  token: string,
  action: string,
  recid: string,
  revision: unknown,
  principal = '',
  now = Date.now(),
): 'ok' | 'expired' | 'invalid' {
  const [expRaw, sig] = token.split('.', 2);
  const expires = Number(expRaw);
  if (!sig || !Number.isSafeInteger(expires)) return 'invalid';
  const expected = Buffer.from(sign(payloadOf(action, recid, revision, expires, principal)));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 'invalid';
  return now > expires ? 'expired' : 'ok';
}
