/**
 * @fileoverview Hosted-mode authentication: every HTTP request carries its caller's own
 * InvenioRDM personal access token as a Bearer token. The token is checked against the
 * instance (a cheap call that needs a signed-in user) and then used, unchanged, for that
 * caller's upstream requests, so each person acts only with their own permissions.
 * Nothing is shared between callers; a successful check is remembered for one minute,
 * keyed by a hash of the token, never the token itself.
 * @module services/invenio/token-strategy
 */

import { createHash } from 'node:crypto';
import { serviceUnavailable, unauthorized } from '@cyanheads/mcp-ts-core/errors';

/** Shape the MCP framework expects back from a strategy. */
export interface VerifiedToken {
  clientId: string;
  scopes: string[];
  subject: string;
  token: string;
}

const TOKEN_SHAPE = /^[A-Za-z0-9._~+/=-]{16,512}$/;
const TTL_MS = 60_000;
const MAX_ENTRIES = 1000;

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class InvenioTokenStrategy {
  readonly #origin: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #ok = new Map<string, number>();

  constructor(baseUrl: string, timeoutMs: number, fetchImpl: typeof fetch = fetch) {
    this.#origin = new URL(baseUrl).origin;
    this.#timeoutMs = timeoutMs;
    this.#fetch = fetchImpl;
  }

  async verify(token: string, now = Date.now()): Promise<VerifiedToken> {
    if (!TOKEN_SHAPE.test(token)) {
      throw unauthorized('That is not an InvenioRDM personal access token.');
    }
    const hash = tokenHash(token);
    const result: VerifiedToken = {
      token,
      clientId: 'invenio-personal-token',
      scopes: [],
      subject: `invenio-token:${hash.slice(0, 12)}`,
    };
    const until = this.#ok.get(hash);
    if (until !== undefined && until > now) return result;

    let res: Response;
    try {
      res = await this.#fetch(new URL('/api/user/records?size=1', this.#origin), {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw serviceUnavailable('InvenioRDM could not be reached to check the token.');
    }
    await res.body?.cancel().catch(() => undefined);
    if (res.status === 401 || res.status === 403) {
      this.#ok.delete(hash);
      throw unauthorized(
        'InvenioRDM did not accept this token. Create a new one under Applications in your account settings.',
      );
    }
    if (res.status !== 200) {
      throw serviceUnavailable(`InvenioRDM answered HTTP ${res.status} while checking the token.`);
    }
    if (this.#ok.size >= MAX_ENTRIES) {
      for (const [k, v] of this.#ok) if (v <= now) this.#ok.delete(k);
      if (this.#ok.size >= MAX_ENTRIES) this.#ok.clear();
    }
    this.#ok.set(hash, now + TTL_MS);
    return result;
  }
}
