import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { InvenioService } from '@/services/invenio/invenio-service.js';
import { config, FakeInvenio, hits, json, ORIGIN, record } from '../helpers/fake-invenio.js';

const ctx = () => createMockContext();

describe('InvenioHttp origin lock', () => {
  it('sends the token only to the configured origin and refuses off-origin redirects', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records/abcde-fghij',
      () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } }),
    );
    const service = new InvenioService(config(), fake.fetch);
    await expect(service.getRecord('abcde-fghij', ctx())).rejects.toThrow();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url.origin).toBe(ORIGIN);
    expect(fake.calls[0]?.headers.Authorization).toBe('Bearer secret-token');
  });

  it('maps 401 and 429 to typed errors', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/records/aaaaa-11111', () => json({}, 401))
      .on('GET', '/api/records/aaaaa-22222', () => json({}, 429, { 'retry-after': '5' }));
    const service = new InvenioService(config(), fake.fetch);
    await expect(service.getRecord('aaaaa-11111', ctx())).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'unauthenticated' }),
    });
    await expect(service.getRecord('aaaaa-22222', ctx())).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'rate_limited' }),
    });
  });
});

describe('getRecord', () => {
  it('classifies misses', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/records/aaaaa-00404', () => json({}, 404))
      .on('GET', '/api/records/aaaaa-00403', () => json({}, 403))
      .on('GET', '/api/records/aaaaa-00410', () =>
        json({ tombstone: { removal_reason: 'spam' } }, 410),
      );
    const s = new InvenioService(config(), fake.fetch);
    expect(await s.getRecord('aaaaa-00404', ctx())).toMatchObject({
      status: 'miss',
      miss: 'not_found',
    });
    expect(await s.getRecord('aaaaa-00403', ctx())).toMatchObject({
      status: 'miss',
      miss: 'no_access',
    });
    expect(await s.getRecord('aaaaa-00410', ctx())).toMatchObject({
      status: 'miss',
      miss: 'deleted',
    });
  });

  it('hides non-public records and drafts in public-only mode', async () => {
    const internal = record('internal', { id: 'intrn-00001' });
    const pub = record('public', { id: 'publc-00001' });
    const fake = new FakeInvenio()
      .on('GET', '/api/records/intrn-00001', internal)
      .on('GET', '/api/records/publc-00001', pub);
    const s = new InvenioService(config({ publicOnly: true }), fake.fetch);
    expect(await s.getRecord('intrn-00001', ctx())).toMatchObject({
      status: 'miss',
      miss: 'not_public',
    });
    expect(await s.getRecord('publc-00001', ctx())).toMatchObject({ status: 'found' });
    expect(await s.getRecord('publc-00001', ctx(), true)).toMatchObject({ miss: 'not_public' });
    // the draft was refused without a request
    expect(fake.calls.filter((c) => c.url.pathname.endsWith('/draft'))).toHaveLength(0);
  });
});

describe('search', () => {
  it('adds the visibility clause and drops hits whose level does not match', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records',
      hits([record('internal'), record('public'), record('restricted')], 3),
    );
    const s = new InvenioService(config(), fake.fetch);
    const page = await s.search({ q: 'soccer', page: 1, size: 10, visibility: 'internal' }, ctx());
    const q = fake.calls[0]?.url.searchParams.get('q') ?? '';
    expect(q).toContain('soccer');
    expect(q).toContain('custom_fields.pnnl_visibility:all');
    expect(page.hits).toHaveLength(1);
    expect(page.dropped).toBe(2);
  });

  it('forces public in public-only mode, whatever was asked', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records',
      hits([record('internal'), record('public')]),
    );
    const s = new InvenioService(config({ publicOnly: true }), fake.fetch);
    const page = await s.search({ page: 1, size: 10, visibility: 'internal' }, ctx());
    expect(fake.calls[0]?.url.searchParams.get('q')).toBe('access.record:public');
    expect(page.hits.map((h) => h.access.record)).toEqual(['public']);
  });

  it('uses the user and community endpoints', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/user/records', hits([]))
      .on('GET', '/api/communities/my-comm/records', hits([]));
    const s = new InvenioService(config(), fake.fetch);
    await s.search({ page: 1, size: 5, mine: true }, ctx());
    await s.search({ page: 1, size: 5, community: 'my-comm' }, ctx());
    expect(fake.calls.map((c) => c.url.pathname)).toEqual([
      '/api/user/records',
      '/api/communities/my-comm/records',
    ]);
  });
});
