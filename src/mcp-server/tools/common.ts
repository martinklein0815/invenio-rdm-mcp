/**
 * @fileoverview Schemas, error contracts and render helpers shared by the tools.
 * @module mcp-server/tools/common
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { MissKind } from '@/services/invenio/invenio-service.js';
import type { RecordSummary } from '@/services/invenio/normalize.js';
import { VISIBILITY_LABELS, VISIBILITY_LEVELS } from '@/services/invenio/visibility.js';
import { inline } from './render.js';

export const VisibilitySchema = z
  .enum(VISIBILITY_LEVELS)
  .describe(
    'Visibility level: public (approved for public release), internal (every signed-in user of the instance), internal_files_restricted (metadata internal, files owner-only), or restricted (owner and named people). Anything but public must not be shared outside the organization.',
  );

export const RecordSummarySchema = z
  .object({
    id: z.string().describe('Record id, e.g. ey6z3-3n645 — feeds invenio_get_record id.'),
    title: z.string().describe('Title as deposited (untrusted text).'),
    visibility_level: VisibilitySchema,
    files_restricted: z.boolean().describe('True when the files are not public.'),
    status: z
      .string()
      .describe(
        'published, draft (never published), or another InvenioRDM status such as new_version_draft.',
      ),
    is_published: z.boolean().describe('True when a published version exists.'),
    doi: z.string().optional().describe('DOI, when one is registered or reserved.'),
    resource_type: z.string().optional().describe('Resource type label.'),
    publication_date: z.string().optional().describe('Publication date as deposited (EDTF).'),
    version: z.string().optional().describe('Version label, when set.'),
    creators: z.array(z.string()).describe('Up to 10 creator names.'),
    created: z.string().optional().describe('Creation timestamp, ISO 8601.'),
    updated: z.string().optional().describe('Last update timestamp, ISO 8601.'),
    url: z.string().optional().describe('Landing page URL on the instance.'),
    file_count: z.number().optional().describe('Number of files, when reported.'),
  })
  .describe('One record or draft.');

export const MissKindSchema = z
  .enum(['not_found', 'deleted', 'no_access', 'not_public'])
  .describe(
    'Why nothing was returned: not_found, deleted (removed, see tombstone), no_access (the signed-in user may not see it), or not_public (this server only serves public records).',
  );

export const MISS_GUIDANCE: Record<MissKind, string> = {
  not_found:
    'No record with this id on the instance. Check the id, or find the record with invenio_search_records (mine: true includes your drafts).',
  deleted: 'The record was removed; its tombstone says why. Do not cite it as available.',
  no_access:
    'The record exists but the signed-in user may not see it. Ask its owner for access in the web UI; this server cannot grant access.',
  not_public:
    'This server runs in public-only mode and serves only records approved for public release.',
};

/** Upstream failures every tool can meet; thrown by the service with these reasons. */
export const UPSTREAM_ERRORS = [
  {
    reason: 'unauthenticated',
    code: JsonRpcErrorCode.Unauthorized,
    when: 'InvenioRDM refused the token (missing, expired or revoked)',
    thrownBy: 'service',
    recovery:
      'Create a new personal access token in InvenioRDM under Applications and set it as INVENIO_TOKEN in the MCP server config.',
  },
  {
    reason: 'permission_denied',
    code: JsonRpcErrorCode.Forbidden,
    when: 'The signed-in user is not allowed to do this',
    thrownBy: 'service',
    recovery:
      'Tell the user they lack permission; access is granted by the owner or a community manager in the web UI, never by this server.',
  },
  {
    reason: 'rate_limited',
    code: JsonRpcErrorCode.RateLimited,
    when: 'InvenioRDM answered HTTP 429',
    retryable: true,
    thrownBy: 'service',
    recovery: 'Wait for the retryAfter seconds in the error data, then call the same tool again.',
  },
  {
    reason: 'upstream_unavailable',
    code: JsonRpcErrorCode.ServiceUnavailable,
    when: 'InvenioRDM could not be reached or answered with a server error',
    thrownBy: 'service',
    recovery:
      'Check that INVENIO_BASE_URL is right and the instance is up in a browser, then call the same tool again.',
  },
  {
    reason: 'upstream_timeout',
    code: JsonRpcErrorCode.Timeout,
    when: 'InvenioRDM sent no complete response within INVENIO_TIMEOUT_MS',
    thrownBy: 'service',
    recovery: 'Call the same tool again with a smaller page size, or raise INVENIO_TIMEOUT_MS.',
  },
  {
    reason: 'upstream_rejected',
    code: JsonRpcErrorCode.ValidationError,
    when: 'InvenioRDM rejected the request as invalid (HTTP 400, 409 or 422)',
    thrownBy: 'service',
    recovery:
      'Read the message and detail in the error data, correct the input (an id, filter, field value or file key), and call again.',
  },
] as const;

export const INVALID_ID_ERROR = {
  reason: 'invalid_identifier',
  code: JsonRpcErrorCode.ValidationError,
  when: 'id is not a record id, DOI, or URL on this instance or doi.org',
  recovery:
    'Pass a record id like ey6z3-3n645, a DOI like 10.1234/abcd, or a record URL from this instance; for a title or keyword use invenio_search_records.',
  thrownBy: 'service',
} as const;

/** One line naming the visibility level, shown first for every record. */
export function visibilityLine(
  level: keyof typeof VISIBILITY_LABELS,
  filesRestricted?: boolean,
): string {
  const files = filesRestricted && level === 'public' ? ' (files restricted)' : '';
  return `**Visibility:** ${level} — ${VISIBILITY_LABELS[level]}${files}`;
}

/** Markdown block for one record summary. */
export function renderSummary(r: RecordSummary): string[] {
  return [
    `### ${inline(r.title)}`,
    visibilityLine(r.visibility_level, r.files_restricted),
    [
      `**ID:** ${r.id}`,
      `**Status:** ${r.status}`,
      `**Published:** ${r.is_published}`,
      r.doi ? `**DOI:** ${inline(r.doi)}` : undefined,
      r.version ? `**Version:** ${inline(r.version)}` : undefined,
      r.resource_type ? `**Type:** ${inline(r.resource_type)}` : undefined,
      r.publication_date ? `**Date:** ${inline(r.publication_date)}` : undefined,
      r.file_count !== undefined ? `**Files:** ${r.file_count}` : undefined,
    ]
      .filter(Boolean)
      .join(' | '),
    `**Files restricted:** ${r.files_restricted}`,
    r.creators.length
      ? `**Creators:** ${r.creators.map(inline).join('; ')}`
      : '**Creators:** none listed',
    [
      r.created ? `**Created:** ${r.created}` : undefined,
      r.updated ? `**Updated:** ${r.updated}` : undefined,
      r.url ? `**URL:** ${inline(r.url)}` : undefined,
    ]
      .filter(Boolean)
      .join(' | '),
  ].filter((l) => l !== '');
}

export const RECORD_MISS_ERROR = {
  reason: 'record_unavailable',
  code: JsonRpcErrorCode.NotFound,
  when: 'The record is not found, deleted, not visible to the signed-in user, or not public in public-only mode',
  recovery:
    'Check the id with invenio_get_record, which explains why the record is unavailable, or find it with invenio_search_records.',
  thrownBy: 'service',
} as const;
