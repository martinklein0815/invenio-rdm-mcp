import { describe, expect, it } from 'vitest';
import { parseRecordRef } from '@/services/invenio/identifiers.js';

const O = 'https://repo.example';

describe('parseRecordRef', () => {
  it('accepts record ids', () => {
    expect(parseRecordRef('ey6z3-3n645', O)).toMatchObject({ kind: 'recid', recid: 'ey6z3-3n645' });
    expect(parseRecordRef(' EY6Z3-3N645 ', O)).toMatchObject({
      kind: 'recid',
      recid: 'ey6z3-3n645',
    });
  });

  it('accepts DOIs and doi.org links', () => {
    expect(parseRecordRef('10.1234/abc.5', O)).toMatchObject({ kind: 'doi', doi: '10.1234/abc.5' });
    expect(parseRecordRef('https://doi.org/10.1234/abc', O)).toMatchObject({ kind: 'doi' });
  });

  it('accepts record URLs on the instance, including latest links', () => {
    expect(parseRecordRef(`${O}/records/ey6z3-3n645`, O)).toMatchObject({
      kind: 'recid',
      recid: 'ey6z3-3n645',
    });
    expect(parseRecordRef(`${O}/records/ey6z3-3n645/latest`, O)).toMatchObject({
      kind: 'recid',
      latest: true,
    });
  });

  it('refuses URLs on other hosts and junk', () => {
    expect(parseRecordRef('https://evil.example/records/ey6z3-3n645', O).kind).toBe('invalid');
    expect(parseRecordRef('soccer teams', O).kind).toBe('invalid');
  });
});
