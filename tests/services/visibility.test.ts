import { describe, expect, it } from 'vitest';
import { visibilityClause, visibilityLevel } from '@/services/invenio/visibility.js';

const F = 'pnnl_visibility';

describe('visibilityLevel', () => {
  it('is public only when the record access is public', () => {
    expect(visibilityLevel({ access: { record: 'public' } }, F)).toBe('public');
    expect(
      visibilityLevel({ access: { record: 'public' }, custom_fields: { [F]: 'all' } }, F),
    ).toBe('public');
  });

  it('maps the internal field values', () => {
    expect(
      visibilityLevel({ access: { record: 'restricted' }, custom_fields: { [F]: 'all' } }, F),
    ).toBe('internal');
    expect(
      visibilityLevel({ access: { record: 'restricted' }, custom_fields: { [F]: 'metadata' } }, F),
    ).toBe('internal_files_restricted');
  });

  it('treats anything unknown or missing as restricted, never as more visible', () => {
    expect(visibilityLevel({ access: { record: 'restricted' } }, F)).toBe('restricted');
    expect(visibilityLevel({}, F)).toBe('restricted');
    expect(visibilityLevel({ access: { record: 'PUBLIC' } }, F)).toBe('restricted');
    expect(
      visibilityLevel({ access: { record: 'restricted' }, custom_fields: { [F]: 'everyone' } }, F),
    ).toBe('restricted');
    expect(
      visibilityLevel({ access: { record: 'restricted' }, custom_fields: { other: 'all' } }, F),
    ).toBe('restricted');
  });

  it('builds one clause per level on the configured field', () => {
    expect(visibilityClause('public', F)).toBe('access.record:public');
    expect(visibilityClause('internal', 'x')).toContain('custom_fields.x:all');
    expect(visibilityClause('restricted', F)).toContain('NOT custom_fields.pnnl_visibility');
  });
});
