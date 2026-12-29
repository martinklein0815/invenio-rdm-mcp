/**
 * @fileoverview Schemas, error contracts and helpers shared by the draft and file tools.
 * @module mcp-server/tools/write-common
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, validationError } from '@cyanheads/mcp-ts-core/errors';
import { DraftWriter, type ValidationIssue, validationIssues } from '@/services/invenio/drafts.js';
import { parseRecordRef } from '@/services/invenio/identifiers.js';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { type RawRecord, summarize } from '@/services/invenio/normalize.js';
import { RecordSummarySchema, renderSummary } from './common.js';
import { inline } from './render.js';

export function getWriter(): DraftWriter {
  return new DraftWriter(getInvenioService());
}

/** A draft tool's id: a record id or a /records/ or /uploads/ URL on the instance. */
export function draftIdOf(raw: string): string {
  const ref = parseRecordRef(raw, getInvenioService().http.origin);
  if (ref.kind !== 'recid') {
    throw validationError(
      'Pass a record id like ey6z3-3n645 or a record/upload URL on this instance. Drafts have no DOI to look up.',
      { reason: 'invalid_identifier' },
    );
  }
  return ref.recid;
}

export const DraftIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .describe('Record id of the draft (e.g. ey6z3-3n645), or its /uploads/ or /records/ URL.');

export const ValidationIssueSchema = z
  .object({
    field: z.string().describe('Field path, e.g. metadata.creators.0.person_or_org.family_name.'),
    messages: z.array(z.string()).describe('What InvenioRDM says is wrong.'),
  })
  .describe(
    'One problem InvenioRDM reported; the draft is saved but cannot be published until fixed.',
  );

export const DraftResultSchema = RecordSummarySchema.extend({
  edit_url: z.string().optional().describe('Deposit form URL for the draft in the web UI.'),
  validation_errors: z
    .array(ValidationIssueSchema)
    .describe('Problems to fix before publishing; empty when the draft is complete.'),
}).describe('The draft after the change.');

export type DraftResult = z.infer<typeof DraftResultSchema>;

export function draftResult(raw: RawRecord, field: string): DraftResult {
  const editUrl = typeof raw?.links?.self_html === 'string' ? raw.links.self_html : undefined;
  return {
    ...summarize(raw, field),
    ...(editUrl ? { edit_url: editUrl } : {}),
    validation_errors: validationIssues(raw),
  };
}

export function renderIssues(issues: ValidationIssue[]): string[] {
  if (!issues.length) return ['**Validation:** no problems reported'];
  return [
    `**Validation:** ${issues.length} problem(s) to fix before publishing`,
    ...issues.map((i) => `- ${inline(i.field)}: ${i.messages.map(inline).join('; ')}`),
  ];
}

export function renderDraft(d: DraftResult): string[] {
  return [
    ...renderSummary(d),
    d.edit_url
      ? `**Edit in the web UI:** ${inline(d.edit_url)}`
      : '**Edit in the web UI:** not reported',
    ...renderIssues(d.validation_errors),
  ];
}

/** Errors every draft tool can meet, thrown by the draft service. */
export const WRITE_ERRORS = [
  {
    reason: 'public_record_read_only',
    code: JsonRpcErrorCode.Forbidden,
    when: 'The record or draft is public',
    thrownBy: 'service',
    recovery:
      'Public records are read-only through this server so public content changes only through review and release. Tell the user to edit it in the web UI if they are allowed to.',
  },
  {
    reason: 'draft_not_found',
    code: JsonRpcErrorCode.NotFound,
    when: 'The signed-in user has no draft with this id',
    thrownBy: 'service',
    recovery:
      "Find the user's drafts with invenio_search_records (mine: true), or open one with invenio_create_draft, invenio_edit_record or invenio_new_version.",
  },
  {
    reason: 'invalid_identifier',
    code: JsonRpcErrorCode.ValidationError,
    when: 'id is not a record id or a record/upload URL on this instance',
    thrownBy: 'service',
    recovery:
      'Pass the record id shown by invenio_search_records (mine: true) or invenio_create_draft.',
  },
] as const;

export const PROTECTED_FIELD_ERROR = {
  reason: 'protected_field',
  code: JsonRpcErrorCode.ValidationError,
  when: 'The input tries to set access, identifiers, files settings or the visibility field through metadata or custom_fields',
  thrownBy: 'service',
  recovery:
    'Leave access and visibility out: drafts made here are Internal. Use files_enabled for files, and invenio_reserve_doi for a DOI.',
} as const;

export const VISIBILITY_CHECK_ERROR = {
  reason: 'visibility_check_failed',
  code: JsonRpcErrorCode.Forbidden,
  when: 'The instance returned the new draft at a level other than Internal',
  thrownBy: 'service',
  recovery:
    'Stop and tell the user to check the draft in the web UI; do not continue writing to it.',
} as const;

export const RECORD_UNAVAILABLE_WRITE_ERROR = {
  reason: 'record_unavailable',
  code: JsonRpcErrorCode.NotFound,
  when: 'The published record is not found, deleted or not visible to the signed-in user',
  thrownBy: 'service',
  recovery: 'Check the id with invenio_get_record.',
} as const;

/** Inputs shared by create and update: the simple metadata fields. */
export const CreatorInputSchema = z
  .object({
    orcid: z
      .string()
      .optional()
      .describe(
        'ORCID iD (0000-0002-1825-0097); name and affiliations are filled from the names vocabulary.',
      ),
    name: z
      .string()
      .optional()
      .describe(
        '"Family, Given" (or "Given Family"); for an organization, its name. Overrides the vocabulary name.',
      ),
    organization: z.boolean().optional().describe('True for an organizational creator.'),
    affiliations: z
      .array(z.string())
      .optional()
      .describe('ROR ids (05h992307) or names. Overrides affiliations from the vocabulary.'),
    role: z.string().optional().describe('Creator role id, e.g. researcher or datacollector.'),
  })
  .describe('One creator.');

export const SimpleMetadataShape = {
  title: z.string().trim().min(1).max(1000).optional().describe('Title.'),
  resource_type: z
    .string()
    .optional()
    .describe(
      'Resource type id, e.g. dataset, software, publication-article (see invenio_lookup_vocabulary resource_types).',
    ),
  publication_date: z
    .string()
    .regex(/^\d{4}(-\d{2}(-\d{2})?)?(\/\d{4}(-\d{2}(-\d{2})?)?)?$/)
    .optional()
    .describe('Publication date, YYYY, YYYY-MM or YYYY-MM-DD (or a range a/b).'),
  description: z
    .string()
    .max(100_000)
    .optional()
    .describe('Plain-text description; blank lines start new paragraphs.'),
  creators: z
    .array(CreatorInputSchema)
    .max(200)
    .optional()
    .describe('Creators, in order. Replaces the whole list.'),
  keywords: z
    .array(z.string().min(1))
    .max(100)
    .optional()
    .describe('Free-text keywords. Replaces the whole list.'),
  license: z
    .string()
    .optional()
    .describe('License id, e.g. cc-by-4.0 (see invenio_lookup_vocabulary licenses).'),
  version: z.string().max(100).optional().describe('Version label, e.g. 1.0.0.'),
  publisher: z.string().max(500).optional().describe('Publisher name.'),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Other InvenioRDM metadata fields as JSON, top-level keys replace (e.g. funding, related_identifiers, dates, languages, contributors). null removes a key. Cannot hold access, pids, files or custom_fields.',
    ),
  custom_fields: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Custom fields by key, e.g. {"rai:dataCollection": "..."} for the AI-Readiness fields. null removes a key. The visibility field cannot be set.',
    ),
};
