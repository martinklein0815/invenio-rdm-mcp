/**
 * @fileoverview Two-step confirmation for destructive writes. The first call returns a
 * preview and a short-lived token bound to the action, the record and its revision; the
 * write happens only on a second call that passes the token back unchanged. A change to
 * the record in between (a new revision) invalidates the token.
 * @module services/invenio/confirm
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** How long a confirm token stays valid. */
export const CONFIRM_TTL_MS = 10 * 60 * 1000;

const SECRET = randomBytes(32);

function sign(payload: string): string {
  return createHmac('sha256', SECRET).update(payload).digest('base64url');
}

function payloadOf(action: string, recid: string, revision: unknown, expires: number): string {
  return `${action}\n${recid}\n${String(revision ?? '')}\n${expires}`;
}

export function issueConfirmToken(
  action: string,
  recid: string,
  revision: unknown,
  now = Date.now(),
): { token: string; expiresAt: string } {
  const expires = now + CONFIRM_TTL_MS;
  const token = `${expires}.${sign(payloadOf(action, recid, revision, expires))}`;
  return { token, expiresAt: new Date(expires).toISOString() };
}

/** 'ok', 'expired', or 'invalid' (wrong action, record, revision, or a forged token). */
export function checkConfirmToken(
  token: string,
  action: string,
  recid: string,
  revision: unknown,
  now = Date.now(),
): 'ok' | 'expired' | 'invalid' {
  const [expRaw, sig] = token.split('.', 2);
  const expires = Number(expRaw);
  if (!sig || !Number.isSafeInteger(expires)) return 'invalid';
  const expected = Buffer.from(sign(payloadOf(action, recid, revision, expires)));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return 'invalid';
  return now > expires ? 'expired' : 'ok';
}
