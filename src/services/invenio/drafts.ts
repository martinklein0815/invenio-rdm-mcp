/**
 * @fileoverview Draft and file writes. Every write goes through {@link DraftWriter},
 * which enforces the owner's rules on top of InvenioRDM's own permission checks:
 *
 * - New drafts and new versions are always Internal (restricted access plus the
 *   internal-visibility custom field); no write sets a record or its files public.
 * - Access settings and the visibility field cannot be changed through these tools.
 * - Public records (and drafts of them) are read-only here, so public content never
 *   changes outside the review and release process.
 *
 * @module services/invenio/drafts
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { forbidden, notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { discardBody, readJson, seg } from './http.js';
import type { InvenioService } from './invenio-service.js';
import type { RawRecord } from './normalize.js';
import type { UploadSource } from './upload-source.js';
import type { VisibilityLevel } from './visibility.js';

/** Internal levels a draft may carry when this server creates it. */
export type InternalLevel = Extract<VisibilityLevel, 'internal' | 'internal_files_restricted'>;

export interface ValidationIssue {
  field: string;
  messages: string[];
}

/** Top-level draft keys a caller may never set through `metadata`. */
const FORBIDDEN_METADATA_KEYS = new Set(['access', 'pids', 'parent', 'custom_fields', 'files']);

/**
 * Access block of an internal draft. Record and files are restricted at the InvenioRDM
 * level; the instance's permission policy opens them to signed-in users according to the
 * visibility field (`all`: record and files, `metadata`: record only).
 */
export function internalAccess(): RawRecord {
  return { record: 'restricted', files: 'restricted', embargo: { active: false } };
}

export function internalFieldValue(level: InternalLevel): 'all' | 'metadata' {
  return level === 'internal' ? 'all' : 'metadata';
}

/** InvenioRDM's draft validation errors as field + messages pairs. */
export function validationIssues(raw: RawRecord): ValidationIssue[] {
  const errors: unknown[] = Array.isArray(raw?.errors) ? raw.errors : [];
  return errors
    .map((e) => e as RawRecord)
    .filter((e) => e && typeof e.field === 'string')
    .map((e) => ({
      field: String(e.field),
      messages: (Array.isArray(e.messages) ? e.messages : [e.messages])
        .flat(3)
        .filter((m: unknown) => typeof m === 'string' && m)
        .map(String),
    }));
}

/** Refuses metadata keys that would touch access, identifiers or the visibility field. */
export function checkMetadataKeys(metadata: RawRecord | undefined): void {
  for (const key of Object.keys(metadata ?? {})) {
    if (FORBIDDEN_METADATA_KEYS.has(key)) {
      throw validationError(
        `metadata.${key} cannot be set here. Access and visibility are fixed to Internal by this server, and identifiers come from invenio_reserve_doi.`,
        { reason: 'protected_field', field: key },
      );
    }
  }
}

/** Refuses custom-field keys that would change the internal-visibility field. */
export function checkCustomFieldKeys(customFields: RawRecord | undefined, field: string): void {
  if (customFields && Object.hasOwn(customFields, field)) {
    throw validationError(
      `custom_fields.${field} holds the record's visibility and cannot be set here; new drafts are Internal, and changing visibility is not available through this server.`,
      { reason: 'protected_field', field: `custom_fields.${field}` },
    );
  }
}

export class DraftWriter {
  constructor(readonly service: InvenioService) {}

  get field(): string {
    return this.service.field;
  }

  #refusePublic(recid: string): never {
    throw forbidden(
      `Record ${recid} is public. Public records are read-only through this server, so public content changes only through the review and release process; edit it in the web UI if you are allowed to.`,
      { reason: 'public_record_read_only', recid },
    );
  }

  /** The user's draft of `recid`, or a not_found error. */
  async getDraft(recid: string, ctx: Context): Promise<RawRecord> {
    const res = await this.service.http.request(
      {
        operation: 'get draft',
        path: `/api/records/${seg(recid)}/draft`,
        okStatuses: [404, 410],
      },
      ctx,
    );
    if (res.status === 404 || res.status === 410) {
      await discardBody(res);
      throw notFound(
        `No draft ${recid} for the signed-in user. Create one with invenio_create_draft, open a published record with invenio_edit_record, or start a new version with invenio_new_version.`,
        { reason: 'draft_not_found', recid },
      );
    }
    return readJson<RawRecord>(res);
  }

  /**
   * Loads a draft and checks it may be changed here: neither the draft nor its published
   * record may be public.
   */
  async getWritableDraft(recid: string, ctx: Context): Promise<RawRecord> {
    const draft = await this.getDraft(recid, ctx);
    if (this.service.level(draft) === 'public') this.#refusePublic(recid);
    if (draft.is_published) await this.assertPublishedNotPublic(recid, ctx);
    return draft;
  }

  /** Refuses when the published record `recid` is public. */
  async assertPublishedNotPublic(recid: string, ctx: Context): Promise<RawRecord> {
    const lookup = await this.service.getRecord(recid, ctx);
    if (lookup.status === 'miss') {
      throw notFound(`Published record ${recid} is unavailable (${lookup.miss}).`, {
        reason: 'record_unavailable',
        miss_kind: lookup.miss,
      });
    }
    if (this.service.level(lookup.raw) === 'public') this.#refusePublic(recid);
    return lookup.raw;
  }

  /** Creates a draft that is Internal from the start. */
  async create(
    metadata: RawRecord,
    customFields: RawRecord,
    filesEnabled: boolean,
    level: InternalLevel,
    ctx: Context,
  ): Promise<RawRecord> {
    checkMetadataKeys(metadata);
    checkCustomFieldKeys(customFields, this.field);
    const body = {
      access: internalAccess(),
      files: { enabled: filesEnabled },
      metadata,
      custom_fields: { ...customFields, [this.field]: internalFieldValue(level) },
    };
    const res = await this.service.http.request(
      { operation: 'create draft', path: '/api/records', method: 'POST', body },
      ctx,
    );
    const draft = await readJson<RawRecord>(res);
    this.assertInternal(draft, 'create draft');
    return draft;
  }

  /**
   * Merges `metadata` (top-level keys replace) and `customFields` (keys replace) into the
   * draft and writes it back. Access, files settings, identifiers and the visibility field
   * are carried over unchanged.
   */
  async update(
    recid: string,
    metadata: RawRecord,
    customFields: RawRecord,
    ctx: Context,
    filesEnabled?: boolean,
  ): Promise<RawRecord> {
    checkMetadataKeys(metadata);
    checkCustomFieldKeys(customFields, this.field);
    const draft = await this.getWritableDraft(recid, ctx);
    const merged: RawRecord = { ...(draft.metadata ?? {}) };
    for (const [k, v] of Object.entries(metadata)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    const cf: RawRecord = { ...(draft.custom_fields ?? {}) };
    for (const [k, v] of Object.entries(customFields)) {
      if (v === null) delete cf[k];
      else cf[k] = v;
    }
    const body: RawRecord = {
      access: draft.access,
      files: { enabled: filesEnabled ?? draft.files?.enabled ?? true },
      metadata: merged,
      custom_fields: cf,
      ...(draft.pids ? { pids: draft.pids } : {}),
    };
    const res = await this.service.http.request(
      { operation: 'update draft', path: `/api/records/${seg(recid)}/draft`, method: 'PUT', body },
      ctx,
    );
    return readJson<RawRecord>(res);
  }

  /** Opens an edit draft of a published, non-public record. */
  async edit(recid: string, ctx: Context): Promise<RawRecord> {
    await this.assertPublishedNotPublic(recid, ctx);
    const res = await this.service.http.request(
      { operation: 'edit record', path: `/api/records/${seg(recid)}/draft`, method: 'POST' },
      ctx,
    );
    return readJson<RawRecord>(res);
  }

  /**
   * Starts a new version of a published, non-public record, makes it Internal, and
   * optionally imports the previous version's files.
   */
  async newVersion(recid: string, importFiles: boolean, ctx: Context): Promise<RawRecord> {
    const published = await this.assertPublishedNotPublic(recid, ctx);
    const res = await this.service.http.request(
      { operation: 'new version', path: `/api/records/${seg(recid)}/versions`, method: 'POST' },
      ctx,
    );
    let draft = await readJson<RawRecord>(res);
    const newId = String(draft.id);
    const current = this.service.level(draft);
    if (current !== 'internal' && current !== 'internal_files_restricted') {
      // Carry over the previous version's internal level when it had one, else Internal.
      const prev = this.service.level(published);
      const level: InternalLevel = prev === 'internal_files_restricted' ? prev : 'internal';
      draft = await this.#forceInternal(draft, level, ctx);
    }
    if (importFiles) {
      const imp = await this.service.http.request(
        {
          operation: 'import files',
          path: `/api/records/${seg(newId)}/draft/actions/files-import`,
          method: 'POST',
        },
        ctx,
      );
      await discardBody(imp);
      draft = await this.getDraft(newId, ctx);
    }
    this.assertInternal(draft, 'new version');
    return draft;
  }

  async #forceInternal(draft: RawRecord, level: InternalLevel, ctx: Context): Promise<RawRecord> {
    const body: RawRecord = {
      access: internalAccess(),
      files: { enabled: draft.files?.enabled ?? true },
      metadata: draft.metadata ?? {},
      custom_fields: { ...(draft.custom_fields ?? {}), [this.field]: internalFieldValue(level) },
      ...(draft.pids ? { pids: draft.pids } : {}),
    };
    const res = await this.service.http.request(
      {
        operation: 'set internal',
        path: `/api/records/${seg(String(draft.id))}/draft`,
        method: 'PUT',
        body,
      },
      ctx,
    );
    return readJson<RawRecord>(res);
  }

  /** Throws when a draft this server just wrote is not at an internal level. */
  assertInternal(draft: RawRecord, operation: string): void {
    const level = this.service.level(draft);
    if (level !== 'internal' && level !== 'internal_files_restricted') {
      throw forbidden(
        `${operation}: the instance returned draft ${String(draft.id)} at level ${level}, not Internal. Stop and check the draft in the web UI.`,
        { reason: 'visibility_check_failed', level },
      );
    }
  }

  async reserveDoi(recid: string, ctx: Context): Promise<RawRecord> {
    await this.getWritableDraft(recid, ctx);
    const res = await this.service.http.request(
      {
        operation: 'reserve DOI',
        path: `/api/records/${seg(recid)}/draft/pids/doi`,
        method: 'POST',
      },
      ctx,
    );
    return readJson<RawRecord>(res);
  }

  async discard(recid: string, ctx: Context): Promise<void> {
    const res = await this.service.http.request(
      { operation: 'discard draft', path: `/api/records/${seg(recid)}/draft`, method: 'DELETE' },
      ctx,
    );
    await discardBody(res);
  }

  /** Draft file manifest entries. */
  async draftFiles(recid: string, ctx: Context): Promise<RawRecord[]> {
    const body = await this.service.listFiles(recid, true, ctx);
    return Array.isArray(body?.entries) ? body.entries : [];
  }

  async deleteFile(recid: string, key: string, ctx: Context): Promise<void> {
    const res = await this.service.http.request(
      {
        operation: 'delete draft file',
        path: `/api/records/${seg(recid)}/draft/files/${seg(key)}`,
        method: 'DELETE',
      },
      ctx,
    );
    await discardBody(res);
  }

  /** Start, upload content, commit. On a failure after start, removes the half-made entry. */
  async uploadFile(
    recid: string,
    key: string,
    source: UploadSource,
    timeoutMs: number,
    ctx: Context,
  ): Promise<RawRecord> {
    const base = `/api/records/${seg(recid)}/draft/files`;
    const start = await this.service.http.request(
      { operation: 'start upload', path: base, method: 'POST', body: [{ key }] },
      ctx,
    );
    await discardBody(start);
    try {
      const put = await this.service.http.request(
        {
          operation: 'upload content',
          path: `${base}/${seg(key)}/content`,
          method: 'PUT',
          rawBody: source.body(),
          contentLength: source.size,
          timeoutMs,
        },
        ctx,
      );
      await discardBody(put);
      const commit = await this.service.http.request(
        { operation: 'commit upload', path: `${base}/${seg(key)}/commit`, method: 'POST' },
        ctx,
      );
      return await readJson<RawRecord>(commit);
    } catch (error) {
      await this.deleteFile(recid, key, ctx).catch(() => undefined);
      throw error;
    }
  }
}
