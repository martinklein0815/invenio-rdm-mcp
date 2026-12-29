/**
 * @fileoverview InvenioRDM domain service: every read the tools need, built on the
 * single fetch boundary in `http.ts`. Applies the public-only mode in one place, so no
 * tool can return a non-public record while it is on.
 * @module services/invenio/invenio-service
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { ServerConfig } from '@/config/server-config.js';
import { discardBody, InvenioHttp, readCapped, readJson, seg } from './http.js';
import { quotePhrase, type RecordRef } from './identifiers.js';
import type { RawRecord } from './normalize.js';
import { type VisibilityLevel, visibilityClause, visibilityLevel } from './visibility.js';

export type MissKind = 'not_found' | 'deleted' | 'no_access' | 'not_public';

export type RecordLookup =
  | { status: 'found'; raw: RawRecord }
  | { status: 'miss'; miss: MissKind; recid?: string; tombstone?: RawRecord };

export interface SearchPage {
  aggregations?: Record<string, unknown>;
  /** Hits dropped because their visibility level did not match the request. */
  dropped: number;
  hits: RawRecord[];
  total: number;
}

export interface SearchParams {
  allVersions?: boolean;
  /** Extra filter clauses, ANDed with `q`. */
  clauses?: string[];
  community?: string;
  mine?: boolean;
  page: number;
  q?: string;
  size: number;
  sort?: string;
  visibility?: VisibilityLevel;
}

export class InvenioService {
  readonly http: InvenioHttp;
  readonly config: ServerConfig;

  constructor(config: ServerConfig, fetchImpl?: typeof fetch) {
    this.config = config;
    this.http = new InvenioHttp({
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
      token: config.token,
      perRequestToken: config.tokenSource === 'request',
      ...(fetchImpl ? { fetchImpl } : {}),
    });
  }

  get field(): string {
    return this.config.visibilityField;
  }

  level(raw: RawRecord): VisibilityLevel {
    return visibilityLevel(raw, this.field);
  }

  /** Applies public-only mode to a fetched record. */
  #gate(raw: RawRecord): RecordLookup {
    if (this.config.publicOnly && this.level(raw) !== 'public') {
      return { status: 'miss', miss: 'not_public', recid: String(raw.id ?? '') };
    }
    return { status: 'found', raw };
  }

  /** Fetches a published record, or the draft of a record when `draft` is true. */
  async getRecord(recid: string, ctx: Context, draft = false): Promise<RecordLookup> {
    if (draft && this.config.publicOnly) return { status: 'miss', miss: 'not_public', recid };
    const res = await this.http.request(
      {
        operation: draft ? 'get draft' : 'get record',
        path: `/api/records/${seg(recid)}${draft ? '/draft' : ''}`,
        okStatuses: [403, 404, 410],
      },
      ctx,
    );
    if (res.status === 404) {
      await discardBody(res);
      return { status: 'miss', miss: 'not_found', recid };
    }
    if (res.status === 403) {
      await discardBody(res);
      return { status: 'miss', miss: 'no_access', recid };
    }
    if (res.status === 410) {
      const tombstone = await readJson<RawRecord>(res).catch(() => ({}));
      return { status: 'miss', miss: 'deleted', recid, tombstone };
    }
    return this.#gate(await readJson<RawRecord>(res));
  }

  /** Resolves a parsed reference to a record (the latest version for a `latest` URL). */
  async resolve(ref: Exclude<RecordRef, { kind: 'invalid' }>, ctx: Context): Promise<RecordLookup> {
    if (ref.kind === 'recid') {
      if (!ref.latest) return this.getRecord(ref.recid, ctx);
      const res = await this.http.request(
        {
          operation: 'latest version',
          path: `/api/records/${seg(ref.recid)}/versions/latest`,
          okStatuses: [302, 403, 404, 410],
        },
        ctx,
      );
      if (res.status !== 200) {
        await discardBody(res);
        return this.getRecord(ref.recid, ctx);
      }
      return this.#gate(await readJson<RawRecord>(res));
    }
    const page = await this.search(
      { q: `pids.doi.identifier:${quotePhrase(ref.doi)}`, page: 1, size: 1, allVersions: true },
      ctx,
    );
    const hit = page.hits[0];
    if (!hit) return { status: 'miss', miss: 'not_found' };
    return this.getRecord(String(hit.id), ctx);
  }

  /** Searches published records (or the user's own records and drafts when `mine`). */
  async search(params: SearchParams, ctx: Context): Promise<SearchPage> {
    const clauses = [...(params.clauses ?? [])];
    if (params.q) clauses.unshift(clauses.length ? `(${params.q})` : params.q);
    const wanted: VisibilityLevel | undefined = this.config.publicOnly
      ? 'public'
      : params.visibility;
    if (wanted) clauses.push(visibilityClause(wanted, this.field));
    const query: [string, string][] = [
      ['page', String(params.page)],
      ['size', String(params.size)],
    ];
    if (clauses.length) query.push(['q', clauses.join(' AND ')]);
    if (params.sort) query.push(['sort', params.sort]);
    if (params.allVersions) query.push(['allversions', 'true']);

    let path = '/api/records';
    if (params.mine) path = '/api/user/records';
    else if (params.community) path = `/api/communities/${seg(params.community)}/records`;

    const res = await this.http.request({ operation: 'search records', path, query }, ctx);
    const body = await readJson<RawRecord>(res);
    const rawHits: RawRecord[] = Array.isArray(body?.hits?.hits) ? body.hits.hits : [];
    const total = typeof body?.hits?.total === 'number' ? body.hits.total : rawHits.length;
    // The query clause narrows; this check enforces. A hit whose level does not match is never returned.
    const hits = wanted ? rawHits.filter((h) => this.level(h) === wanted) : rawHits;
    return {
      total,
      hits,
      dropped: rawHits.length - hits.length,
      ...(body?.aggregations ? { aggregations: body.aggregations } : {}),
    };
  }

  async listVersions(recid: string, page: number, size: number, ctx: Context): Promise<SearchPage> {
    const res = await this.http.request(
      {
        operation: 'list versions',
        path: `/api/records/${seg(recid)}/versions`,
        query: [
          ['page', String(page)],
          ['size', String(size)],
          ['sort', 'version'],
        ],
      },
      ctx,
    );
    const body = await readJson<RawRecord>(res);
    const rawHits: RawRecord[] = Array.isArray(body?.hits?.hits) ? body.hits.hits : [];
    const hits = this.config.publicOnly
      ? rawHits.filter((h) => this.level(h) === 'public')
      : rawHits;
    return {
      total: typeof body?.hits?.total === 'number' ? body.hits.total : rawHits.length,
      hits,
      dropped: rawHits.length - hits.length,
    };
  }

  /** File manifest of a record or draft. */
  async listFiles(recid: string, draft: boolean, ctx: Context): Promise<RawRecord> {
    const res = await this.http.request(
      {
        operation: 'list files',
        path: `/api/records/${seg(recid)}${draft ? '/draft' : ''}/files`,
      },
      ctx,
    );
    return readJson<RawRecord>(res);
  }

  /** Members of a ZIP file (InvenioRDM's container listing). */
  async listContainer(recid: string, key: string, ctx: Context): Promise<RawRecord> {
    const res = await this.http.request(
      {
        operation: 'list archive',
        path: `/api/records/${seg(recid)}/files/${seg(key)}/container`,
      },
      ctx,
    );
    return readJson<RawRecord>(res);
  }

  /** Reads up to `maxBytes` of a file from `offset`, using an HTTP Range request. */
  async readFile(
    recid: string,
    key: string,
    offset: number,
    maxBytes: number,
    draft: boolean,
    ctx: Context,
    member?: string,
  ): Promise<{ bytes: Uint8Array; more: boolean; totalSize?: number; contentType?: string }> {
    const base = `/api/records/${seg(recid)}${draft ? '/draft' : ''}/files/${seg(key)}`;
    const path = member
      ? `${base}/container/${member.split('/').map(seg).join('/')}`
      : `${base}/content`;
    const res = await this.http.request(
      {
        operation: 'read file',
        path,
        accept: '*/*',
        range: `bytes=${offset}-${offset + maxBytes}`,
        okStatuses: [206, 416],
      },
      ctx,
    );
    if (res.status === 416) {
      await discardBody(res);
      return { bytes: new Uint8Array(0), more: false };
    }
    const contentType = res.headers.get('content-type') ?? undefined;
    const rangeTotal = res.headers.get('content-range')?.match(/\/(\d+)$/)?.[1];
    // A server that ignores Range sends the whole file from byte 0: skip to the offset ourselves.
    const ignoredRange = res.status === 200 && offset > 0;
    const { bytes, more } = await readCapped(res, (ignoredRange ? offset : 0) + maxBytes + 1);
    const view = ignoredRange ? bytes.subarray(offset) : bytes;
    const kept = view.subarray(0, maxBytes);
    const totalSize = rangeTotal
      ? Number(rangeTotal)
      : res.status === 200 && !more
        ? bytes.byteLength
        : undefined;
    return {
      bytes: kept,
      more: more || view.byteLength > maxBytes,
      ...(totalSize !== undefined ? { totalSize } : {}),
      ...(contentType ? { contentType } : {}),
    };
  }

  /** A record in another serialization (export format), as text. */
  async exportRecord(
    recid: string,
    accept: string,
    maxBytes: number,
    ctx: Context,
  ): Promise<{ status: number; text: string; more: boolean }> {
    const res = await this.http.request(
      {
        operation: 'export record',
        path: `/api/records/${seg(recid)}`,
        accept,
        okStatuses: [406],
      },
      ctx,
    );
    if (res.status === 406) {
      await discardBody(res);
      return { status: 406, text: '', more: false };
    }
    const { bytes, more } = await readCapped(res, maxBytes);
    return { status: res.status, text: new TextDecoder().decode(bytes), more };
  }

  /** Paged vocabulary or community lookup. */
  async lookup(
    path: string,
    q: string | undefined,
    page: number,
    size: number,
    ctx: Context,
    extra: [string, string][] = [],
  ): Promise<{ total: number; hits: RawRecord[] }> {
    const query: [string, string][] = [['page', String(page)], ['size', String(size)], ...extra];
    if (q) query.push(['q', q]);
    const res = await this.http.request({ operation: 'lookup', path, query }, ctx);
    const body = await readJson<RawRecord>(res);
    const hits: RawRecord[] = Array.isArray(body?.hits?.hits) ? body.hits.hits : [];
    return { total: typeof body?.hits?.total === 'number' ? body.hits.total : hits.length, hits };
  }

  async getJson(path: string, operation: string, ctx: Context): Promise<RawRecord> {
    const res = await this.http.request({ operation, path }, ctx);
    return readJson<RawRecord>(res);
  }

  /** Record views and downloads (this version and all versions) from the statistics API. */
  async recordStats(recid: string, parentId: string | undefined, ctx: Context): Promise<RawRecord> {
    const body: Record<string, unknown> = {
      views: { stat: 'record-view', params: { recid } },
      downloads: { stat: 'record-download', params: { recid } },
    };
    if (parentId) {
      body.views_all = { stat: 'record-view-all-versions', params: { parent_recid: parentId } };
      body.downloads_all = {
        stat: 'record-download-all-versions',
        params: { parent_recid: parentId },
      };
    }
    const res = await this.http.request(
      { operation: 'record stats', path: '/api/stats', method: 'POST', body },
      ctx,
    );
    return readJson<RawRecord>(res);
  }
}

let _service: InvenioService | undefined;

export function initInvenioService(config: ServerConfig, fetchImpl?: typeof fetch): InvenioService {
  _service = new InvenioService(config, fetchImpl);
  return _service;
}

export function getInvenioService(): InvenioService {
  if (!_service) {
    throw serviceUnavailable('InvenioRDM service is not initialized.', {
      reason: 'upstream_unavailable',
    });
  }
  return _service;
}

export function disposeInvenioService(): void {
  _service = undefined;
}
