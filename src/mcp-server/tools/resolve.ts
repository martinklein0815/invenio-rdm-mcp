/**
 * @fileoverview Resolves a tool's id input to a record the signed-in user can see,
 * for tools that act on a record (files, versions, exports). A miss throws
 * `record_unavailable` with the reason in the message.
 * @module mcp-server/tools/resolve
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { parseRecordRef } from '@/services/invenio/identifiers.js';
import type { InvenioService } from '@/services/invenio/invenio-service.js';
import type { RawRecord } from '@/services/invenio/normalize.js';
import type { VisibilityLevel } from '@/services/invenio/visibility.js';
import { MISS_GUIDANCE } from './common.js';

export interface ResolvedRecord {
  level: VisibilityLevel;
  raw: RawRecord;
  recid: string;
}

export async function resolveRecordInput(
  service: InvenioService,
  id: string,
  draft: boolean,
  ctx: Context,
): Promise<ResolvedRecord> {
  const ref = parseRecordRef(id, service.http.origin);
  if (ref.kind === 'invalid') {
    throw validationError(ref.message, { reason: 'invalid_identifier' });
  }
  let lookup =
    draft && ref.kind === 'recid'
      ? await service.getRecord(ref.recid, ctx, true)
      : await service.resolve(ref, ctx);
  if (draft && ref.kind !== 'recid' && lookup.status === 'found') {
    lookup = await service.getRecord(String(lookup.raw.id), ctx, true);
  }
  if (lookup.status === 'miss') {
    throw notFound(`Record ${id} is unavailable (${lookup.miss}). ${MISS_GUIDANCE[lookup.miss]}`, {
      reason: 'record_unavailable',
      miss_kind: lookup.miss,
    });
  }
  const recid = String(lookup.raw.id);
  return { recid, raw: lookup.raw, level: service.level(lookup.raw) };
}
