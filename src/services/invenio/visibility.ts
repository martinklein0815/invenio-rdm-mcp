/**
 * @fileoverview Visibility levels. Every record the server returns carries one, so an
 * agent can never mistake internal content for public content.
 *
 * InvenioRDM itself knows only public and restricted. The instance adds an internal
 * level through a custom field on restricted records (default `pnnl_visibility`):
 * `all` = record and files visible to every signed-in user, `metadata` = metadata to
 * every signed-in user and files to the owner and grants, `restricted` = owner and
 * grants only. Public is set only through the instance's approved release process.
 * @module services/invenio/visibility
 */

export const VISIBILITY_LEVELS = [
  'public',
  'internal',
  'internal_files_restricted',
  'restricted',
] as const;

export type VisibilityLevel = (typeof VISIBILITY_LEVELS)[number];

/** Short label shown beside every record in text output. */
export const VISIBILITY_LABELS: Record<VisibilityLevel, string> = {
  public: 'Public (approved for public release)',
  internal: 'Internal: not for sharing outside the organization',
  internal_files_restricted: 'Internal, files restricted: not for sharing outside the organization',
  restricted: 'Restricted: owner and named people only, not for sharing',
};

interface AccessLike {
  access?: { record?: unknown; files?: unknown } | undefined;
  custom_fields?: Record<string, unknown> | undefined;
}

/**
 * Derives the visibility level of a record or draft from its access settings and the
 * internal-visibility custom field. Anything not explicitly public is treated as
 * non-public, and an unknown or missing field value as `restricted`, so a gap in the
 * data can only make a record look less visible than it is, never more.
 */
export function visibilityLevel(record: AccessLike, field: string): VisibilityLevel {
  if (record.access?.record === 'public') return 'public';
  const value = record.custom_fields?.[field];
  if (value === 'all') return 'internal';
  if (value === 'metadata') return 'internal_files_restricted';
  return 'restricted';
}

/** True when the record's files are restricted even though its level may allow the metadata. */
export function filesRestricted(record: AccessLike): boolean {
  return record.access?.files !== 'public';
}

/**
 * Search clause selecting one level, for the records index. The clause narrows the
 * search; every hit is still checked with {@link visibilityLevel} afterwards.
 */
export function visibilityClause(level: VisibilityLevel, field: string): string {
  const cf = `custom_fields.${field}`;
  switch (level) {
    case 'public':
      return 'access.record:public';
    case 'internal':
      return `(access.record:restricted AND ${cf}:all)`;
    case 'internal_files_restricted':
      return `(access.record:restricted AND ${cf}:metadata)`;
    case 'restricted':
      return `(access.record:restricted AND NOT ${cf}:(all OR metadata))`;
  }
}
