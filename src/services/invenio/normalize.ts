/**
 * @fileoverview Turns InvenioRDM record JSON into the compact shapes the tools return.
 * Upstream fields that are missing stay absent; nothing is defaulted to 0 or ''.
 * @module services/invenio/normalize
 */

import { htmlToText } from './html-to-text.js';
import { filesRestricted, type VisibilityLevel, visibilityLevel } from './visibility.js';

// biome-ignore lint/suspicious/noExplicitAny: upstream JSON is loosely typed on purpose
export type RawRecord = Record<string, any>;

export interface Person {
  affiliations?: { name: string; ror?: string | undefined }[] | undefined;
  name: string;
  orcid?: string | undefined;
  role?: string | undefined;
  type?: string | undefined;
}

export interface RecordSummary {
  created?: string | undefined;
  creators: string[];
  doi?: string | undefined;
  file_count?: number | undefined;
  files_restricted: boolean;
  id: string;
  is_published: boolean;
  publication_date?: string | undefined;
  resource_type?: string | undefined;
  status: string;
  title: string;
  updated?: string | undefined;
  url?: string | undefined;
  version?: string | undefined;
  visibility_level: VisibilityLevel;
}

export interface FileEntry {
  checksum?: string | undefined;
  key: string;
  mimetype?: string | undefined;
  size?: number | undefined;
  status?: string | undefined;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** Picks an English (or first) label from an InvenioRDM i18n object or plain string. */
export function label(v: unknown): string | undefined {
  if (typeof v === 'string') return str(v);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return str(o.en) ?? str(Object.values(o).find((x) => typeof x === 'string'));
  }
  return;
}

function orcidOf(identifiers: unknown): string | undefined {
  if (!Array.isArray(identifiers)) return;
  const hit = identifiers.find((i) => i?.scheme === 'orcid');
  return str(hit?.identifier);
}

export function person(raw: RawRecord): Person | undefined {
  const p = raw?.person_or_org ?? {};
  const name =
    str(p.name) ??
    ([str(p.family_name), str(p.given_name)].filter(Boolean).join(', ') || undefined);
  if (!name) return;
  const affiliations = (Array.isArray(raw.affiliations) ? raw.affiliations : []).flatMap(
    (a: RawRecord) => {
      const n = str(a?.name);
      if (!n) return [];
      const ror = str(a?.id);
      return [{ name: n, ...(ror ? { ror } : {}) }];
    },
  ) as { name: string; ror?: string }[];
  const orcid = orcidOf(p.identifiers);
  const type = str(p.type);
  const role = label(raw?.role?.title) ?? str(raw?.role?.id);
  return {
    name,
    ...(type ? { type } : {}),
    ...(orcid ? { orcid } : {}),
    ...(role ? { role } : {}),
    ...(affiliations.length ? { affiliations } : {}),
  };
}

export function doiOf(raw: RawRecord): string | undefined {
  return str(raw?.pids?.doi?.identifier);
}

/** Status of a record: `published`, `draft` (never published), or `edit` (published, with pending edits). */
export function statusOf(raw: RawRecord): string {
  return str(raw?.status) ?? (raw?.is_published ? 'published' : 'draft');
}

export function summarize(raw: RawRecord, field: string): RecordSummary {
  const m = raw?.metadata ?? {};
  const creators = (Array.isArray(m.creators) ? m.creators : [])
    .map((c: RawRecord) => person(c)?.name)
    .filter(Boolean) as string[];
  const doi = doiOf(raw);
  const resourceType = label(m.resource_type?.title) ?? str(m.resource_type?.id);
  const pub = str(m.publication_date);
  const version = str(m.version);
  const created = str(raw?.created);
  const updated = str(raw?.updated);
  const url = str(raw?.links?.self_html);
  const fileCount = num(raw?.files?.count);
  return {
    id: String(raw?.id ?? ''),
    title: str(m.title) ?? '(untitled)',
    visibility_level: visibilityLevel(raw, field),
    files_restricted: filesRestricted(raw),
    status: statusOf(raw),
    is_published: raw?.is_published === true,
    ...(doi ? { doi } : {}),
    ...(resourceType ? { resource_type: resourceType } : {}),
    ...(pub ? { publication_date: pub } : {}),
    ...(version ? { version } : {}),
    creators: creators.slice(0, 10),
    ...(created ? { created } : {}),
    ...(updated ? { updated } : {}),
    ...(url ? { url } : {}),
    ...(fileCount !== undefined ? { file_count: fileCount } : {}),
  };
}

/** Description as plain text: InvenioRDM stores HTML. */
export function descriptionText(html: unknown): string | undefined {
  const s = str(html);
  if (!s) return;
  const text = htmlToText(s).trim();
  return text || undefined;
}

/** File entries from a record's embedded `files.entries` (object keyed by name) or a files listing (`entries` array). */
export function fileEntries(raw: unknown): FileEntry[] {
  const entries = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Object.values(raw as Record<string, unknown>)
      : [];
  return entries.flatMap((e): FileEntry[] => {
    const f = e as RawRecord;
    const key = str(f?.key);
    if (!key) return [];
    const size = num(f.size);
    const mimetype = str(f.mimetype);
    const checksum = str(f.checksum);
    const status = str(f.status);
    return [
      {
        key,
        ...(size !== undefined ? { size } : {}),
        ...(mimetype ? { mimetype } : {}),
        ...(checksum ? { checksum } : {}),
        ...(status ? { status } : {}),
      },
    ];
  });
}

/** Custom fields as flat string values (lists joined), excluding the visibility field. */
export function customFields(raw: RawRecord, field: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((raw?.custom_fields ?? {}) as Record<string, unknown>)) {
    if (k === field || v === null || v === undefined || v === '') continue;
    out[k] =
      typeof v === 'string'
        ? v
        : Array.isArray(v)
          ? v
              .map((x) => (typeof x === 'string' ? x : (label(x?.title) ?? JSON.stringify(x))))
              .join('; ')
          : (label((v as RawRecord)?.title) ?? JSON.stringify(v));
  }
  return out;
}
