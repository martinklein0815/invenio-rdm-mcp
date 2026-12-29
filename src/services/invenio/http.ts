/**
 * @fileoverview The single fetch boundary to the InvenioRDM REST API. Every request
 * goes to the configured origin only: callers pass a path the service built, never
 * a URL, redirects are followed only within that origin, and the token is sent only
 * there. Upstream failures map to typed errors that carry a `reason`.
 * @module services/invenio/http
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import {
  forbidden,
  rateLimited,
  serviceUnavailable,
  timeout,
  unauthorized,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;
/** Largest JSON or text body read into memory. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** One upstream request as the service builds it. */
export interface InvenioRequest {
  /** Accept header; JSON by default. */
  accept?: string;
  /** JSON request body; makes the request a POST unless `method` says otherwise. */
  body?: unknown;
  /** Content-Length for `rawBody`, when known. */
  contentLength?: number | undefined;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Statuses returned to the caller as results rather than mapped to errors. */
  okStatuses?: readonly number[];
  /** Log label. */
  operation: string;
  /** Path under the origin, starting with `/api/`, already percent-encoded. */
  path: string;
  query?: readonly (readonly [string, string])[];
  range?: string;
  /** Raw request body (file content), sent as application/octet-stream. Never retried. */
  rawBody?: ReadableStream<Uint8Array> | Uint8Array | undefined;
  /** Overrides the configured per-request timeout (uploads). */
  timeoutMs?: number | undefined;
}

export interface HttpOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Hosted mode: take each request's token from the caller (ctx.auth.token), never `token`. */
  perRequestToken?: boolean | undefined;
  timeoutMs: number;
  token?: string | undefined;
}

/** Percent-encodes one path segment (a record id, file key, vocabulary type). */
export function seg(value: string): string {
  return encodeURIComponent(value);
}

/** Cancels a response body that will not be read. */
export async function discardBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => undefined);
}

/**
 * Streams a body, keeping at most `maxBytes`, and cancels the stream once the cap is
 * passed. `more` is true when bytes remained past the cap.
 */
export async function readCapped(
  res: Response,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; more: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(0), more: false };
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let more = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = maxBytes - kept;
    if (value.byteLength > room) {
      if (room > 0) chunks.push(value.subarray(0, room));
      kept = maxBytes;
      more = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    kept += value.byteLength;
  }
  const bytes = new Uint8Array(kept);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, more };
}

/** Reads a JSON body; an HTML page or unparseable body is an upstream fault. */
export async function readJson<T>(res: Response): Promise<T> {
  const { bytes, more } = await readCapped(res, MAX_BODY_BYTES);
  if (more) {
    throw serviceUnavailable('InvenioRDM returned a body too large to read.', {
      reason: 'upstream_unavailable',
      retryable: false,
    });
  }
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text) as T;
  } catch (cause) {
    throw serviceUnavailable(
      'InvenioRDM returned a body that is not valid JSON (an error page or a proxy in the way).',
      { reason: 'upstream_unavailable', status: res.status },
      { cause },
    );
  }
}

/** HTTP client bound to one InvenioRDM origin. */
export class InvenioHttp {
  readonly origin: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;
  readonly #token: string | undefined;
  readonly #perRequestToken: boolean;

  constructor(options: HttpOptions) {
    this.origin = new URL(options.baseUrl).origin;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#timeoutMs = options.timeoutMs;
    this.#perRequestToken = options.perRequestToken === true;
    this.#token = this.#perRequestToken ? undefined : options.token;
  }

  get authenticated(): boolean {
    return this.#perRequestToken || Boolean(this.#token);
  }

  /** The token for this call: the caller's own in hosted mode, else the configured one. */
  tokenFor(ctx: Context): string | undefined {
    if (!this.#perRequestToken) return this.#token;
    const token = ctx.auth?.token;
    if (!token) {
      throw unauthorized(
        'This server needs your own InvenioRDM token: send it as "Authorization: Bearer <token>".',
        { reason: 'unauthenticated' },
      );
    }
    return token;
  }

  /** Builds the absolute URL for a service-built path. */
  url(path: string, query?: readonly (readonly [string, string])[]): URL {
    if (!path.startsWith('/')) throw new Error(`Path must start with "/": ${path}`);
    const url = new URL(path, this.origin);
    for (const [k, v] of query ?? []) url.searchParams.append(k, v);
    return url;
  }

  /**
   * Sends one request. Statuses in `okStatuses` (plus any 2xx) are returned; 401,
   * 403, 429, 5xx and timeouts become typed errors. One retry on a 502/503/504 or a
   * network failure for GETs.
   */
  async request(req: InvenioRequest, ctx: Context): Promise<Response> {
    const method =
      req.method ?? (req.body === undefined && req.rawBody === undefined ? 'GET' : 'POST');
    const attempts = method === 'GET' ? 2 : 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const res = await this.#send(req, method, ctx);
        if (attempt < attempts && [502, 503, 504].includes(res.status)) {
          await discardBody(res);
          lastError = serviceUnavailable(`InvenioRDM answered HTTP ${res.status}.`, {
            reason: 'upstream_unavailable',
            status: res.status,
          });
          continue;
        }
        return await this.#classify(res, req);
      } catch (error) {
        if (ctx.signal?.aborted) throw error;
        const isNetwork = error instanceof TypeError || (error as Error)?.name === 'TimeoutError';
        if (!isNetwork) throw error;
        lastError = error;
        if (attempt === attempts) break;
      }
    }
    if ((lastError as Error)?.name === 'TimeoutError') {
      throw timeout(
        `${req.operation}: InvenioRDM sent no complete response within ${this.#timeoutMs} ms.`,
        { reason: 'upstream_timeout' },
      );
    }
    if (lastError instanceof Error && 'code' in lastError) throw lastError;
    throw serviceUnavailable(
      `${req.operation}: InvenioRDM could not be reached (${(lastError as Error)?.message ?? 'network error'}).`,
      { reason: 'upstream_unavailable' },
      { cause: lastError },
    );
  }

  async #send(req: InvenioRequest, method: string, ctx: Context): Promise<Response> {
    let url = this.url(req.path, req.query);
    const headers: Record<string, string> = { Accept: req.accept ?? 'application/json' };
    const token = this.tokenFor(ctx);
    if (token) headers.Authorization = `Bearer ${token}`;
    if (req.range) headers.Range = req.range;
    if (req.body !== undefined) headers['Content-Type'] = 'application/json';
    if (req.rawBody !== undefined) {
      headers['Content-Type'] = 'application/octet-stream';
      if (req.contentLength !== undefined) headers['Content-Length'] = String(req.contentLength);
    }
    const signals = [AbortSignal.timeout(req.timeoutMs ?? this.#timeoutMs)];
    if (ctx.signal) signals.push(ctx.signal);
    const signal = AbortSignal.any(signals);

    for (let hop = 0; ; hop++) {
      ctx.log.debug('InvenioRDM request', { operation: req.operation, path: url.pathname });
      const res = await this.#fetch(url, {
        method,
        headers,
        redirect: 'manual',
        signal,
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
        ...(req.rawBody !== undefined ? { body: req.rawBody, duplex: 'half' } : {}),
      } as RequestInit);
      if (!REDIRECT_STATUSES.has(res.status) || req.okStatuses?.includes(res.status)) return res;
      const location = res.headers.get('location');
      await discardBody(res);
      const next = location ? URL.parse(location, url) : null;
      if (
        !next ||
        next.origin !== this.origin ||
        hop >= MAX_REDIRECTS ||
        req.rawBody !== undefined
      ) {
        throw serviceUnavailable(
          `${req.operation}: InvenioRDM redirected off ${this.origin}; the redirect was not followed.`,
          { reason: 'upstream_unavailable', retryable: false },
        );
      }
      url = next;
    }
  }

  async #classify(res: Response, req: InvenioRequest): Promise<Response> {
    if (res.ok || req.okStatuses?.includes(res.status)) return res;
    const status = res.status;
    const detail = await res
      .text()
      .then((t) => t.slice(0, 300))
      .catch(() => '');
    const message = extractMessage(detail);
    if (status === 401) {
      throw unauthorized(
        `${req.operation}: InvenioRDM refused the request as unauthenticated${message ? ` (${message})` : ''}.`,
        { reason: 'unauthenticated', status },
      );
    }
    if (status === 400 || status === 409 || status === 422) {
      throw validationError(
        `${req.operation}: InvenioRDM rejected the request (HTTP ${status})${message ? `: ${message}` : ''}.`,
        {
          reason: 'upstream_rejected',
          status,
          ...(detail ? { detail: detail.slice(0, 300) } : {}),
        },
      );
    }
    if (status === 403) {
      throw forbidden(
        `${req.operation}: the signed-in user is not allowed to do this${message ? ` (${message})` : ''}.`,
        { reason: 'permission_denied', status },
      );
    }
    if (status === 429) {
      const retryAfter = Number(res.headers.get('retry-after') ?? '') || 60;
      throw rateLimited(`${req.operation}: InvenioRDM rate limit reached.`, {
        reason: 'rate_limited',
        retryAfter,
        status,
      });
    }
    throw serviceUnavailable(
      `${req.operation}: InvenioRDM answered HTTP ${status}${message ? ` (${message})` : ''}.`,
      { reason: 'upstream_unavailable', status, retryable: status >= 500 },
    );
  }
}

/** Pulls the `message` field from an InvenioRDM JSON error body, if there is one. */
function extractMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    return typeof parsed.message === 'string' ? parsed.message.slice(0, 200) : '';
  } catch {
    return '';
  }
}
