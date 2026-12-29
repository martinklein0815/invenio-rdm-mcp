import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { uploadFile } from '@/mcp-server/tools/definitions/draft-files.tool.js';
import {
  disposeInvenioService,
  InvenioService,
  initInvenioService,
} from '@/services/invenio/invenio-service.js';
import { InvenioTokenStrategy } from '@/services/invenio/token-strategy.js';
import { config, FakeInvenio, json, record } from '../helpers/fake-invenio.js';

const TOKEN_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

afterEach(() => disposeInvenioService());

const ctxWith = (token?: string) => {
  const ctx = createMockContext();
  return token ? Object.assign(ctx, { auth: { sub: 'x', scopes: [], clientId: 'c', token } }) : ctx;
};

describe('InvenioTokenStrategy', () => {
  it('accepts a token InvenioRDM accepts, remembers it briefly, and rejects others', async () => {
    let calls = 0;
    const fake = (async (_url: URL, init: RequestInit) => {
      calls += 1;
      const auth = (init.headers as Record<string, string>).Authorization;
      return auth === `Bearer ${TOKEN_A}` ? json({ hits: { hits: [], total: 0 } }) : json({}, 401);
    }) as unknown as typeof fetch;
    const s = new InvenioTokenStrategy('https://repo.example', 1000, fake);
    const info = await s.verify(TOKEN_A, 0);
    expect(info).toMatchObject({ token: TOKEN_A, scopes: [] });
    expect(info.subject).not.toContain(TOKEN_A);
    await s.verify(TOKEN_A, 30_000);
    expect(calls).toBe(1);
    await s.verify(TOKEN_A, 61_000);
    expect(calls).toBe(2);
    await expect(s.verify(TOKEN_B, 0)).rejects.toThrow(/did not accept/);
    await expect(s.verify('short', 0)).rejects.toThrow(/not an InvenioRDM/);
    await expect(s.verify(`${TOKEN_A}\r\nX: y`, 0)).rejects.toThrow(/not an InvenioRDM/);
  });
});

describe('per-request tokens', () => {
  it("sends each caller's own token and never the configured one", async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records/abcde-12345',
      record('internal', { id: 'abcde-12345' }),
    );
    const s = new InvenioService(
      config({ tokenSource: 'request', token: 'configured-token-should-not-leak' }),
      fake.fetch,
    );
    await s.getRecord('abcde-12345', ctxWith(TOKEN_A));
    await s.getRecord('abcde-12345', ctxWith(TOKEN_B));
    expect(fake.calls.map((c) => c.headers.Authorization)).toEqual([
      `Bearer ${TOKEN_A}`,
      `Bearer ${TOKEN_B}`,
    ]);
    await expect(s.getRecord('abcde-12345', ctxWith())).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'unauthenticated' }),
    });
    expect(fake.calls).toHaveLength(2);
  });

  it('never reads local files in hosted mode', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records/upld0-00009/draft',
      record('internal', { id: 'upld0-00009', is_published: false }),
    );
    initInvenioService(config({ tokenSource: 'request', uploadDirs: ['/'] }), fake.fetch);
    const ctx = Object.assign(createMockContext({ errors: uploadFile.errors }), {
      auth: { sub: 'x', scopes: [], clientId: 'c', token: TOKEN_A },
    });
    await expect(
      uploadFile.handler(uploadFile.input.parse({ id: 'upld0-00009', path: '/etc/hostname' }), ctx),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'local_uploads_disabled' }),
    });
  });
});
