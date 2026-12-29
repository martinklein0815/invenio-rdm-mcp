import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { getRecord } from '@/mcp-server/tools/definitions/get-record.tool.js';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { listRequests } from '@/mcp-server/tools/definitions/requests.tool.js';
import { searchRecords } from '@/mcp-server/tools/definitions/search-records.tool.js';
import { disposeInvenioService, initInvenioService } from '@/services/invenio/invenio-service.js';
import { config, FakeInvenio, hits, record } from '../helpers/fake-invenio.js';

afterEach(() => disposeInvenioService());

describe('tool set', () => {
  it('registers only read tools', () => {
    const names = allToolDefinitions.map((d) => d.name);
    expect(names).toHaveLength(12);
    for (const n of names) {
      expect(n).toMatch(/^invenio_/);
      expect(n).not.toMatch(/publish|create|update|delete|share|release|accept|grant/);
    }
    for (const d of allToolDefinitions) {
      expect(d.annotations?.readOnlyHint, d.name).toBe(true);
    }
  });
});

describe('invenio_get_record', () => {
  it('labels an internal record and says so in the text', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records/intrn-00002',
      record('internal', { id: 'intrn-00002' }),
    );
    initInvenioService(config(), fake.fetch);
    const ctx = createMockContext({ errors: getRecord.errors });
    const out = await getRecord.handler(getRecord.input.parse({ id: 'intrn-00002' }), ctx);
    expect(out.found).toBe(true);
    expect(out.record?.visibility_level).toBe('internal');
    const text =
      getRecord
        .format?.(out)
        .map((b) => ('text' in b ? b.text : ''))
        .join('\n') ?? '';
    expect(text).toContain('not for sharing outside the organization');
  });

  it('returns found: false with not_public in public-only mode', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records/intrn-00003',
      record('internal', { id: 'intrn-00003' }),
    );
    initInvenioService(config({ publicOnly: true }), fake.fetch);
    const ctx = createMockContext({ errors: getRecord.errors });
    const out = await getRecord.handler(getRecord.input.parse({ id: 'intrn-00003' }), ctx);
    expect(out).toMatchObject({ found: false, miss_kind: 'not_public' });
    expect(out.record).toBeUndefined();
  });

  it('refuses ids on other hosts', async () => {
    initInvenioService(config(), new FakeInvenio().fetch);
    const ctx = createMockContext({ errors: getRecord.errors });
    await expect(
      getRecord.handler(
        getRecord.input.parse({ id: 'https://evil.example/records/abcde-fghij' }),
        ctx,
      ),
    ).rejects.toMatchObject({ data: expect.objectContaining({ reason: 'invalid_identifier' }) });
  });
});

describe('invenio_search_records', () => {
  it('marks every hit with its level', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records',
      hits([record('public'), record('internal_files_restricted')]),
    );
    initInvenioService(config(), fake.fetch);
    const ctx = createMockContext({ errors: searchRecords.errors });
    const out = await searchRecords.handler(searchRecords.input.parse({ query: 'x' }), ctx);
    expect(out.hits.map((h) => h.visibility_level)).toEqual([
      'public',
      'internal_files_restricted',
    ]);
  });
});

describe('invenio_list_requests', () => {
  it('is refused in public-only mode without calling the instance', async () => {
    const fake = new FakeInvenio();
    initInvenioService(config({ publicOnly: true }), fake.fetch);
    const ctx = createMockContext({ errors: listRequests.errors });
    await expect(listRequests.handler(listRequests.input.parse({}), ctx)).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'public_only_mode' }),
    });
    expect(fake.calls).toHaveLength(0);
  });
});
