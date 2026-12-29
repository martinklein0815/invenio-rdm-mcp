/**
 * @fileoverview Where an uploaded file's bytes come from: a local file inside an
 * allowed folder, an https URL on a public host, or text given inline. Each source is
 * checked before anything is sent to InvenioRDM.
 * @module services/invenio/upload-source
 */

import { lookup } from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import { basename, isAbsolute, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { validationError } from '@cyanheads/mcp-ts-core/errors';

export interface UploadSource {
  /** Fresh body stream (called once per upload). */
  body(): ReadableStream<Uint8Array> | Uint8Array;
  /** Where the bytes came from, for the result. */
  origin: string;
  size: number;
  /** File name suggested by the source. */
  suggestedKey: string;
}

/** Largest inline text upload. */
export const MAX_TEXT_BYTES = 1024 * 1024;
/** Largest URL download held in memory when the server sends no Content-Length. */
const MAX_BUFFERED_URL_BYTES = 256 * 1024 * 1024;

function reject(message: string, reason: string, extra: Record<string, unknown> = {}): never {
  throw validationError(message, { reason, ...extra });
}

export function textSource(text: string, key: string | undefined): UploadSource {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > MAX_TEXT_BYTES) {
    reject(
      `Inline text is over ${MAX_TEXT_BYTES} bytes; save it to a file and upload that.`,
      'source_too_large',
    );
  }
  if (!key) reject('A file key (name) is required for inline text.', 'key_required');
  return { body: () => bytes, origin: 'inline text', size: bytes.byteLength, suggestedKey: key };
}

/**
 * A local file. Its real path (links resolved) must lie inside one of `allowedDirs`, no
 * part of the path below that folder may be hidden (start with a dot), and it must be a
 * regular file no larger than `maxBytes`.
 */
export async function localSource(
  path: string,
  allowedDirs: readonly string[],
  maxBytes: number,
): Promise<UploadSource> {
  if (!allowedDirs.length) {
    reject(
      'Local uploads are off: set INVENIO_UPLOAD_DIRS to the folders files may be uploaded from.',
      'local_uploads_disabled',
    );
  }
  if (!isAbsolute(path)) reject('path must be absolute.', 'path_not_allowed');
  const real = await realpath(path).catch(() => reject(`No file at ${path}.`, 'source_not_found'));
  let inside = false;
  for (const dir of allowedDirs) {
    const root = await realpath(dir).catch(() => undefined);
    if (!root) continue;
    const rel = relative(root, real);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      if (rel.split(sep).some((part) => part.startsWith('.'))) {
        reject('Hidden files and files in hidden folders are never uploaded.', 'path_not_allowed');
      }
      inside = true;
      break;
    }
  }
  if (!inside) {
    reject(
      `${path} is outside the upload folders (INVENIO_UPLOAD_DIRS: ${allowedDirs.join(', ')}).`,
      'path_not_allowed',
    );
  }
  const info = await stat(real);
  if (!info.isFile()) reject(`${path} is not a regular file.`, 'path_not_allowed');
  if (info.size > maxBytes) {
    reject(`${path} is ${info.size} bytes, over the ${maxBytes}-byte limit.`, 'source_too_large');
  }
  return {
    body: () => Readable.toWeb(createReadStream(real)) as ReadableStream<Uint8Array>,
    origin: real,
    size: info.size,
    suggestedKey: basename(real),
  };
}

/** True for loopback, private, link-local, CGNAT, multicast and other non-public addresses. */
export function isNonPublicAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) {
    const [a = 0, b = 0] = address.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (v === 6) {
    const x = address.toLowerCase();
    if (x === '::' || x === '::1') return true;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return isNonPublicAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
  }
  return true;
}

type Resolver = (host: string) => Promise<string[]>;

const defaultResolver: Resolver = async (host) =>
  (await lookup(host, { all: true })).map((r) => r.address);

async function checkUrl(url: URL, resolve: Resolver): Promise<void> {
  if (url.protocol !== 'https:') reject('Only https URLs can be uploaded from.', 'url_not_allowed');
  if (url.username || url.password) reject('URLs with credentials are refused.', 'url_not_allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    isIP(host) ||
    host === 'localhost' ||
    /\.(localhost|local|internal|lan|home|corp)$/.test(host)
  ) {
    reject(`${host} is not a public host name.`, 'url_not_allowed');
  }
  const addresses = await resolve(host).catch(() =>
    reject(`${host} does not resolve.`, 'url_not_allowed'),
  );
  if (!addresses.length || addresses.some(isNonPublicAddress)) {
    reject(
      `${host} resolves to a non-public address; only public hosts are fetched.`,
      'url_not_allowed',
    );
  }
}

/**
 * Fetches an https URL on a public host (each redirect hop is checked again). No
 * credentials are sent. The body is streamed when the size is known, else buffered up
 * to 256 MiB.
 */
export async function urlSource(
  raw: string,
  maxBytes: number,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
  resolve: Resolver = defaultResolver,
): Promise<UploadSource> {
  let url = URL.parse(raw) ?? reject(`${raw} is not a URL.`, 'url_not_allowed');
  let res: Response | undefined;
  for (let hop = 0; hop <= 3; hop++) {
    await checkUrl(url, resolve);
    res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (![301, 302, 303, 307, 308].includes(res.status)) break;
    const next = URL.parse(res.headers.get('location') ?? '', url);
    await res.body?.cancel();
    if (!next || hop === 3) reject('Too many or invalid redirects.', 'url_not_allowed');
    url = next;
  }
  if (!res?.ok || !res.body) {
    await res?.body?.cancel();
    reject(`Fetching ${url.href} failed with HTTP ${res?.status}.`, 'source_not_found');
  }
  const fromPath = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  const suggestedKey = fromPath || 'download';
  const length = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(length) && length > 0) {
    if (length > maxBytes) {
      await res.body.cancel();
      reject(
        `${url.href} is ${length} bytes, over the ${maxBytes}-byte limit.`,
        'source_too_large',
      );
    }
    const stream = res.body;
    let used = false;
    return {
      body: () => {
        if (used) throw new Error('URL body can be sent once');
        used = true;
        return stream;
      },
      origin: url.href,
      size: length,
      suggestedKey,
    };
  }
  const cap = Math.min(maxBytes, MAX_BUFFERED_URL_BYTES);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.byteLength;
    if (total > cap) {
      await res.body.cancel().catch(() => undefined);
      reject(`${url.href} sent no size and is over ${cap} bytes.`, 'source_too_large');
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  return { body: () => bytes, origin: url.href, size: total, suggestedKey };
}
