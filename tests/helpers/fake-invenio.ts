/**
 * @fileoverview A small fake InvenioRDM: routes requests by method and path to
 * handlers and records every call, so tests can check what the server sent.
 * @module tests/helpers/fake-invenio
 */

import type { ServerConfig } from '@/config/server-config.js';
import type { RawRecord } from '@/services/invenio/normalize.js';

export const ORIGIN = 'https://repo.example';

export function config(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    baseUrl: ORIGIN,
    token: 'secret-token',
    publicOnly: false,
    visibilityField: 'pnnl_visibility',
    timeoutMs: 5000,
    enableWrites: true,
    uploadDirs: [],
    maxUploadBytes: 1024 * 1024,
    uploadTimeoutMs: 60_000,
    ...overrides,
  } as ServerConfig;
}

export interface Call {
  headers: Record<string, string>;
  /** JSON body, parsed, when the request carried one. */
  json?: unknown;
  method: string;
  /** Raw body length in bytes, for uploads. */
  rawLength?: number;
  url: URL;
}

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export class FakeInvenio {
  readonly calls: Call[] = [];
  readonly #routes: { method: string; path: string | RegExp; handler: Handler }[] = [];

  on(method: string, path: string | RegExp, handler: Handler | unknown): this {
    const h: Handler =
      typeof handler === 'function' ? (handler as Handler) : () => json(handler as unknown);
    this.#routes.push({ method, path, handler: h });
    return this;
  }

  readonly fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init.method ?? 'GET';
    const call: Call = { method, url, headers: { ...(init.headers as Record<string, string>) } };
    if (typeof init.body === 'string') call.json = JSON.parse(init.body);
    else if (init.body instanceof Uint8Array) call.rawLength = init.body.byteLength;
    else if (init.body instanceof ReadableStream) {
      call.rawLength = (await new Response(init.body).arrayBuffer()).byteLength;
    }
    this.calls.push(call);
    const route = this.#routes.find(
      (r) =>
        r.method === method &&
        (typeof r.path === 'string' ? r.path === url.pathname : r.path.test(url.pathname)),
    );
    if (!route) return json({ status: 404, message: 'not routed' }, 404);
    return route.handler(url, init);
  }) as typeof fetch;
}

let n = 0;

/** A record at one of the four levels. */
export function record(
  level: 'public' | 'internal' | 'internal_files_restricted' | 'restricted',
  extra: RawRecord = {},
): RawRecord {
  n += 1;
  const id = extra.id ?? `rec${String(n).padStart(2, '0')}-aaaaa`;
  const access =
    level === 'public'
      ? { record: 'public', files: 'public' }
      : { record: 'restricted', files: 'restricted' };
  const custom_fields: RawRecord =
    level === 'internal'
      ? { pnnl_visibility: 'all' }
      : level === 'internal_files_restricted'
        ? { pnnl_visibility: 'metadata' }
        : level === 'restricted'
          ? { pnnl_visibility: 'restricted' }
          : {};
  return {
    id,
    access,
    custom_fields,
    status: 'published',
    is_published: true,
    created: '2026-12-01T00:00:00+00:00',
    updated: '2026-12-02T00:00:00+00:00',
    links: { self_html: `${ORIGIN}/records/${id}` },
    metadata: {
      title: `Record ${id}`,
      publication_date: '2026-12-01',
      creators: [{ person_or_org: { name: 'Doe, Jane', type: 'personal' } }],
      resource_type: { id: 'dataset', title: { en: 'Dataset' } },
    },
    files: { enabled: true, count: 0, entries: {} },
    ...extra,
  };
}

export function hits(records: RawRecord[], total = records.length): RawRecord {
  return { hits: { hits: records, total } };
}
