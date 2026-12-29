/**
 * @fileoverview Local parsing of record references: a record id, a DOI, or a URL on
 * the configured instance or doi.org. URLs are parsed, never fetched, and a URL on
 * any other host is refused.
 * @module services/invenio/identifiers
 */

/** InvenioRDM record ids: two groups of 5 base32 characters (`ey6z3-3n645`), or legacy digits. */
const RECID = /^(?:[a-z0-9]{5}-[a-z0-9]{5}|\d{1,12})$/;
const DOI = /^10\.\d{4,9}\/\S+$/i;

export type RecordRef =
  | { kind: 'recid'; recid: string; latest?: boolean; inputKind: 'record_id' | 'url' }
  | { kind: 'doi'; doi: string; inputKind: 'doi' | 'url' }
  | { kind: 'invalid'; message: string };

function stripWrapping(raw: string): string {
  return raw
    .trim()
    .replace(/^[<"'(]+|[>"')]+$/g, '')
    .replace(/[.,;]+$/, '')
    .trim();
}

/** Parses a record reference against the instance origin. */
export function parseRecordRef(raw: string, origin: string): RecordRef {
  const value = stripWrapping(raw);
  const lower = value.toLowerCase();
  if (RECID.test(lower)) return { kind: 'recid', recid: lower, inputKind: 'record_id' };

  const doiBody = lower.replace(/^doi:\s*/, '');
  if (DOI.test(doiBody)) return { kind: 'doi', doi: doiBody, inputKind: 'doi' };

  const url = URL.parse(value);
  if (!url) {
    return {
      kind: 'invalid',
      message: `"${value.slice(0, 120)}" is not a record id (like ey6z3-3n645), a DOI, or a record URL.`,
    };
  }
  if (url.hostname === 'doi.org' || url.hostname === 'dx.doi.org') {
    const doi = decodeURIComponent(url.pathname.slice(1)).toLowerCase();
    if (DOI.test(doi)) return { kind: 'doi', doi, inputKind: 'url' };
    return { kind: 'invalid', message: `${url.href} does not carry a DOI.` };
  }
  if (url.origin !== origin) {
    return {
      kind: 'invalid',
      message: `${url.host} is not this instance (${new URL(origin).host}); only its records are served.`,
    };
  }
  const match = url.pathname.match(/^\/(?:api\/)?(?:records|uploads)\/([^/?#]+)(\/latest)?/);
  const recid = match?.[1]?.toLowerCase();
  if (recid && RECID.test(recid)) {
    return { kind: 'recid', recid, inputKind: 'url', ...(match?.[2] ? { latest: true } : {}) };
  }
  const doiPath = url.pathname.match(/^\/doi\/(10\..+)$/);
  if (doiPath?.[1]) {
    const doi = decodeURIComponent(doiPath[1]).toLowerCase();
    if (DOI.test(doi)) return { kind: 'doi', doi, inputKind: 'url' };
  }
  return { kind: 'invalid', message: `The path ${url.pathname} does not name a record.` };
}

/** Quotes a value for an InvenioRDM (Elasticsearch/OpenSearch query-string) phrase. */
export function quotePhrase(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`;
}
