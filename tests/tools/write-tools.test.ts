import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { writesEnabled } from '@/config/server-config.js';
import { deleteDraftFile, uploadFile } from '@/mcp-server/tools/definitions/draft-files.tool.js';
import {
  createDraft,
  discardDraft,
  editRecord,
  newVersion,
  updateDraft,
} from '@/mcp-server/tools/definitions/drafts.tool.js';
import { allToolDefinitions, writeToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { disposeInvenioService, initInvenioService } from '@/services/invenio/invenio-service.js';
import type { RawRecord } from '@/services/invenio/normalize.js';
import {
  config,
  type FakeInvenio as Fake,
  FakeInvenio,
  json,
  record,
} from '../helpers/fake-invenio.js';

afterEach(() => disposeInvenioService());

async function run(def: any, input: Record<string, unknown>) {
  const ctx = createMockContext({ errors: def.errors });
  return def.handler(def.input.parse(input), ctx);
}

const draft = (level: Parameters<typeof record>[0], extra: RawRecord = {}) =>
  record(level, { status: 'draft', is_published: false, revision_id: 3, ...extra });

const posted = (fake: Fake, path: string) =>
  fake.calls.find((c) => c.method !== 'GET' && c.url.pathname === path);

describe('write switch', () => {
  it('is off by default and always off in public-only mode', () => {
    expect(writesEnabled(config({ enableWrites: false }))).toBe(false);
    expect(writesEnabled(config({ enableWrites: true, publicOnly: true }))).toBe(false);
    expect(writesEnabled(config({ enableWrites: true }))).toBe(true);
  });

  it('keeps write tools out of the read set and offers no publish, share or release tool', () => {
    const read = allToolDefinitions.map((d) => d.name);
    for (const d of writeToolDefinitions) {
      expect(read).not.toContain(d.name);
      expect(d.name).not.toMatch(/publish|share|release|grant|access|visibility|accept/);
      expect(d.annotations?.readOnlyHint).toBe(false);
    }
  });
});

describe('invenio_create_draft', () => {
  it('always creates an Internal draft and completes ORCID creators from the names vocabulary', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/names', {
        hits: {
          hits: [
            {
              family_name: 'Doe',
              given_name: 'Jane',
              affiliations: [{ id: '05h992307', name: 'PNNL' }],
            },
          ],
          total: 1,
        },
      })
      .on('POST', '/api/records', () => json(draft('internal', { id: 'newdr-00001' }), 201));
    initInvenioService(config(), fake.fetch);
    const out = await run(createDraft, {
      title: 'Soil moisture',
      creators: [{ orcid: '0000-0002-1825-0097' }],
      description: 'Line one.\n\nLine <two>.',
    });
    const body = posted(fake, '/api/records')?.json as RawRecord;
    expect(body.access).toMatchObject({ record: 'restricted', files: 'restricted' });
    expect(body.custom_fields.pnnl_visibility).toBe('all');
    expect(body.metadata.resource_type).toEqual({ id: 'dataset' });
    expect(body.metadata.description).toBe('<p>Line one.</p><p>Line &lt;two&gt;.</p>');
    expect(body.metadata.creators[0]).toMatchObject({
      person_or_org: {
        type: 'personal',
        family_name: 'Doe',
        given_name: 'Jane',
        identifiers: [{ scheme: 'orcid', identifier: '0000-0002-1825-0097' }],
      },
      affiliations: [{ id: '05h992307' }],
    });
    expect(out.draft.visibility_level).toBe('internal');
  });

  it('maps internal_files_restricted to the metadata value', async () => {
    const fake = new FakeInvenio().on('POST', '/api/records', () =>
      json(draft('internal_files_restricted'), 201),
    );
    initInvenioService(config(), fake.fetch);
    await run(createDraft, { title: 'X', visibility_level: 'internal_files_restricted' });
    expect(
      (posted(fake, '/api/records')?.json as RawRecord | undefined)?.custom_fields.pnnl_visibility,
    ).toBe('metadata');
  });

  it('refuses access, pids or the visibility field in passthrough input', async () => {
    const fake = new FakeInvenio();
    initInvenioService(config(), fake.fetch);
    await expect(
      run(createDraft, { title: 'X', metadata: { access: { record: 'public' } } }),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'protected_field' }),
    });
    await expect(
      run(createDraft, { title: 'X', custom_fields: { pnnl_visibility: 'public' } }),
    ).rejects.toMatchObject({ data: expect.objectContaining({ reason: 'protected_field' }) });
    expect(fake.calls).toHaveLength(0);
  });

  it('fails when the instance hands back a non-internal draft', async () => {
    const fake = new FakeInvenio().on('POST', '/api/records', () => json(draft('public'), 201));
    initInvenioService(config(), fake.fetch);
    await expect(run(createDraft, { title: 'X' })).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'visibility_check_failed' }),
    });
  });
});

describe('invenio_update_draft', () => {
  it('merges fields and carries access and the visibility field over unchanged', async () => {
    const d = draft('internal', { id: 'updte-00001' });
    d.metadata.version = '1.0';
    const fake = new FakeInvenio()
      .on('GET', '/api/records/updte-00001/draft', d)
      .on('PUT', '/api/records/updte-00001/draft', () =>
        json({ ...d, errors: [{ field: 'metadata.creators', messages: ['Missing'] }] }),
      );
    initInvenioService(config(), fake.fetch);
    const out = await run(updateDraft, {
      id: 'updte-00001',
      title: 'New title',
      custom_fields: { 'rai:dataBiases': 'None known' },
    });
    const body = posted(fake, '/api/records/updte-00001/draft')?.json as RawRecord;
    expect(body.metadata.title).toBe('New title');
    expect(body.metadata.version).toBe('1.0');
    expect(body.access).toEqual(d.access);
    expect(body.custom_fields).toMatchObject({
      pnnl_visibility: 'all',
      'rai:dataBiases': 'None known',
    });
    expect(out.draft.validation_errors).toEqual([
      { field: 'metadata.creators', messages: ['Missing'] },
    ]);
  });

  it('refuses a public draft and an edit draft of a public record', async () => {
    const pubDraft = draft('public', { id: 'pubdr-00001' });
    const editOfPublic = draft('internal', { id: 'pubrc-00001', is_published: true });
    const fake = new FakeInvenio()
      .on('GET', '/api/records/pubdr-00001/draft', pubDraft)
      .on('GET', '/api/records/pubrc-00001/draft', editOfPublic)
      .on('GET', '/api/records/pubrc-00001', record('public', { id: 'pubrc-00001' }));
    initInvenioService(config(), fake.fetch);
    for (const id of ['pubdr-00001', 'pubrc-00001']) {
      await expect(run(updateDraft, { id, title: 'X' })).rejects.toMatchObject({
        data: expect.objectContaining({ reason: 'public_record_read_only' }),
      });
    }
    expect(fake.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });
});

describe('invenio_edit_record and invenio_new_version', () => {
  it('refuse public records without writing', async () => {
    const fake = new FakeInvenio().on(
      'GET',
      '/api/records/publc-00009',
      record('public', { id: 'publc-00009' }),
    );
    initInvenioService(config(), fake.fetch);
    for (const def of [editRecord, newVersion]) {
      await expect(run(def, { id: 'publc-00009' })).rejects.toMatchObject({
        data: expect.objectContaining({ reason: 'public_record_read_only' }),
      });
    }
    expect(fake.calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('forces a new version to the previous internal level', async () => {
    const prev = record('internal_files_restricted', { id: 'versn-00001' });
    const created = draft('restricted', { id: 'versn-00002' });
    created.custom_fields = {};
    const fake = new FakeInvenio()
      .on('GET', '/api/records/versn-00001', prev)
      .on('POST', '/api/records/versn-00001/versions', () => json(created, 201))
      .on('PUT', '/api/records/versn-00002/draft', () =>
        json(draft('internal_files_restricted', { id: 'versn-00002' })),
      );
    initInvenioService(config(), fake.fetch);
    const out = await run(newVersion, { id: 'versn-00001', import_files: false });
    const body = posted(fake, '/api/records/versn-00002/draft')?.json as RawRecord;
    expect(body.custom_fields.pnnl_visibility).toBe('metadata');
    expect(body.access.record).toBe('restricted');
    expect(out.draft.visibility_level).toBe('internal_files_restricted');
  });
});

describe('invenio_discard_draft', () => {
  it('previews first and discards only with a matching token', async () => {
    let rev = 3;
    const fake = new FakeInvenio()
      .on('GET', '/api/records/dscrd-00001/draft', () =>
        json(draft('internal', { id: 'dscrd-00001', revision_id: rev })),
      )
      .on('DELETE', '/api/records/dscrd-00001/draft', () => new Response(null, { status: 204 }));
    initInvenioService(config(), fake.fetch);
    const preview = await run(discardDraft, { id: 'dscrd-00001' });
    expect(preview.status).toBe('preview');
    expect(fake.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);

    await expect(
      run(discardDraft, { id: 'dscrd-00001', confirm_token: '1.forged' }),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'confirm_invalid' }),
    });
    rev = 4; // the draft changed after the preview
    await expect(
      run(discardDraft, { id: 'dscrd-00001', confirm_token: preview.confirm_token }),
    ).rejects.toMatchObject({ data: expect.objectContaining({ reason: 'confirm_invalid' }) });
    rev = 3;
    const done = await run(discardDraft, {
      id: 'dscrd-00001',
      confirm_token: preview.confirm_token,
    });
    expect(done.status).toBe('discarded');
    expect(fake.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });
});

describe('invenio_upload_file', () => {
  const uploadRoutes = (fake: FakeInvenio, id: string, files: RawRecord[] = []) =>
    fake
      .on('GET', `/api/records/${id}/draft`, draft('internal', { id }))
      .on('GET', `/api/records/${id}/draft/files`, { entries: files })
      .on('POST', `/api/records/${id}/draft/files`, () => json({}, 201))
      .on('PUT', new RegExp(`/api/records/${id}/draft/files/.+/content`), () => json({}))
      .on('POST', new RegExp(`/api/records/${id}/draft/files/.+/commit`), () =>
        json({ key: 'x', size: 5, checksum: 'md5:abc', status: 'completed' }),
      )
      .on(
        'DELETE',
        new RegExp(`/api/records/${id}/draft/files/.+`),
        () => new Response(null, { status: 204 }),
      );

  it('uploads inline text in three steps', async () => {
    const fake = uploadRoutes(new FakeInvenio(), 'upld0-00001');
    initInvenioService(config(), fake.fetch);
    const out = await run(uploadFile, { id: 'upld0-00001', text: 'hello', key: 'README.md' });
    const writes = fake.calls
      .filter((c) => c.method !== 'GET')
      .map((c) => `${c.method} ${c.url.pathname}`);
    expect(writes).toEqual([
      'POST /api/records/upld0-00001/draft/files',
      'PUT /api/records/upld0-00001/draft/files/README.md/content',
      'POST /api/records/upld0-00001/draft/files/README.md/commit',
    ]);
    expect(fake.calls.find((c) => c.method === 'PUT')?.rawLength).toBe(5);
    expect(out).toMatchObject({
      key: 'README.md',
      checksum: 'md5:abc',
      visibility_level: 'internal',
    });
  });

  it('refuses an existing key unless replace is set', async () => {
    const fake = uploadRoutes(new FakeInvenio(), 'upld0-00002', [{ key: 'README.md' }]);
    initInvenioService(config(), fake.fetch);
    await expect(
      run(uploadFile, { id: 'upld0-00002', text: 'x', key: 'README.md' }),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'file_exists' }),
    });
    const out = await run(uploadFile, {
      id: 'upld0-00002',
      text: 'x',
      key: 'README.md',
      replace: true,
    });
    expect(out.replaced).toBe(true);
  });

  it('reads local files only inside the upload folders and never hidden ones', async () => {
    const root = mkdtempSync(join(tmpdir(), 'up-'));
    const allowed = join(root, 'allowed');
    mkdirSync(join(allowed, '.secret'), { recursive: true });
    writeFileSync(join(allowed, 'data.csv'), 'a,b\n1,2\n');
    writeFileSync(join(allowed, '.secret', 'key'), 'x');
    writeFileSync(join(root, 'outside.txt'), 'x');
    const fake = uploadRoutes(new FakeInvenio(), 'upld0-00003');

    initInvenioService(config(), fake.fetch);
    await expect(
      run(uploadFile, { id: 'upld0-00003', path: join(allowed, 'data.csv') }),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'local_uploads_disabled' }),
    });
    disposeInvenioService();

    initInvenioService(config({ uploadDirs: [allowed] }), fake.fetch);
    for (const path of [
      join(root, 'outside.txt'),
      join(allowed, '.secret', 'key'),
      join(allowed, '..', 'outside.txt'),
    ]) {
      await expect(run(uploadFile, { id: 'upld0-00003', path })).rejects.toMatchObject({
        data: expect.objectContaining({ reason: 'path_not_allowed' }),
      });
    }
    const out = await run(uploadFile, { id: 'upld0-00003', path: join(allowed, 'data.csv') });
    expect(out.key).toBe('data.csv');
    expect(fake.calls.find((c) => c.method === 'PUT')?.rawLength).toBe(8);
  });

  it('needs exactly one source', async () => {
    initInvenioService(config(), new FakeInvenio().fetch);
    await expect(
      run(uploadFile, { id: 'upld0-00004', text: 'x', url: 'https://example.org/x', key: 'k' }),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'one_source' }),
    });
  });
});

describe('invenio_delete_draft_file', () => {
  it('removes a listed file and refuses an unknown key', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/records/delfl-00001/draft', draft('internal', { id: 'delfl-00001' }))
      .on('GET', '/api/records/delfl-00001/draft/files', {
        entries: [{ key: 'a.csv' }, { key: 'b.csv' }],
      })
      .on(
        'DELETE',
        '/api/records/delfl-00001/draft/files/a.csv',
        () => new Response(null, { status: 204 }),
      );
    initInvenioService(config(), fake.fetch);
    await expect(run(deleteDraftFile, { id: 'delfl-00001', key: 'zzz' })).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'file_not_found' }),
    });
    expect(await run(deleteDraftFile, { id: 'delfl-00001', key: 'a.csv' })).toEqual({
      id: 'delfl-00001',
      key: 'a.csv',
      remaining: 1,
    });
  });
});
