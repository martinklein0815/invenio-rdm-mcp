import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import {
  actOnRequest,
  publishRecord,
  setVisibility,
  submitToCommunity,
} from '@/mcp-server/tools/definitions/publish.tool.js';
import { disposeInvenioService, initInvenioService } from '@/services/invenio/invenio-service.js';
import type { RawRecord } from '@/services/invenio/normalize.js';
import { isReleaseRequest } from '@/services/invenio/request-actions.js';
import { config, FakeInvenio, json, record } from '../helpers/fake-invenio.js';

afterEach(() => disposeInvenioService());

async function run(def: any, input: Record<string, unknown>) {
  return def.handler(def.input.parse(input), createMockContext({ errors: def.errors }));
}

const draft = (level: Parameters<typeof record>[0], extra: RawRecord = {}) =>
  record(level, { status: 'draft', is_published: false, revision_id: 7, ...extra });

const reason = (r: string) => ({ data: expect.objectContaining({ reason: r }) });
const writes = (fake: FakeInvenio) =>
  fake.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url.pathname}`);

describe('invenio_publish', () => {
  function publishFake(id: string, d: RawRecord, after: RawRecord) {
    let published = false;
    const fake = new FakeInvenio()
      .on('GET', `/api/records/${id}/draft`, d)
      .on('PUT', `/api/records/${id}/draft`, () => json(draft('internal', { id })))
      .on('POST', `/api/records/${id}/draft/actions/publish`, () => {
        published = true;
        return json(after, 202);
      })
      .on('GET', `/api/records/${id}`, () => (published ? json(after) : json({}, 404)));
    return fake;
  }

  it('previews, then forces Internal, publishes, and verifies the result', async () => {
    const id = 'publ0-00001';
    const fake = publishFake(id, draft('restricted', { id }), record('internal', { id }));
    initInvenioService(config(), fake.fetch);
    const preview = await run(publishRecord, { id });
    expect(preview).toMatchObject({
      status: 'preview',
      level_now: 'restricted',
      level_after: 'internal',
    });
    expect(writes(fake)).toEqual([]);

    const done = await run(publishRecord, { id, confirm_token: preview.confirm_token });
    expect(done.status).toBe('published');
    expect(writes(fake)).toEqual([
      `PUT /api/records/${id}/draft`,
      `POST /api/records/${id}/draft/actions/publish`,
    ]);
    const put = fake.calls.find((c) => c.method === 'PUT')?.json as RawRecord;
    expect(put.access.record).toBe('restricted');
    expect(put.custom_fields.pnnl_visibility).toBe('all');
    expect(done.record.visibility_level).toBe('internal');
  });

  it('keeps internal_files_restricted', async () => {
    const id = 'publ0-00002';
    const fake = publishFake(
      id,
      draft('internal_files_restricted', { id }),
      record('internal_files_restricted', { id }),
    );
    initInvenioService(config(), fake.fetch);
    const preview = await run(publishRecord, { id });
    expect(preview.level_after).toBe('internal_files_restricted');
  });

  it('fails loudly when the published record is not Internal', async () => {
    const id = 'publ0-00003';
    const fake = publishFake(id, draft('internal', { id }), record('public', { id }));
    initInvenioService(config(), fake.fetch);
    const preview = await run(publishRecord, { id });
    await expect(
      run(publishRecord, { id, confirm_token: preview.confirm_token }),
    ).rejects.toMatchObject(reason('visibility_check_failed'));
  });

  it('blocks drafts with validation problems and refuses public drafts', async () => {
    const fake = new FakeInvenio()
      .on(
        'GET',
        '/api/records/publ0-00004/draft',
        draft('internal', {
          id: 'publ0-00004',
          errors: [{ field: 'metadata.title', messages: ['Missing'] }],
        }),
      )
      .on('GET', '/api/records/publ0-00005/draft', draft('public', { id: 'publ0-00005' }));
    initInvenioService(config(), fake.fetch);
    expect((await run(publishRecord, { id: 'publ0-00004' })).status).toBe('blocked');
    await expect(run(publishRecord, { id: 'publ0-00005' })).rejects.toMatchObject(
      reason('public_record_read_only'),
    );
    expect(writes(fake)).toEqual([]);
  });

  it('rejects a token from another draft', async () => {
    const a = 'publ0-00006';
    const fake = publishFake(a, draft('internal', { id: a }), record('internal', { id: a })).on(
      'GET',
      '/api/records/publ0-00007/draft',
      draft('internal', { id: 'publ0-00007' }),
    );
    initInvenioService(config(), fake.fetch);
    const preview = await run(publishRecord, { id: 'publ0-00007' });
    await expect(
      run(publishRecord, { id: a, confirm_token: preview.confirm_token }),
    ).rejects.toMatchObject(reason('confirm_invalid'));
  });
});

describe('invenio_set_visibility', () => {
  it('only offers the two internal levels', () => {
    expect(setVisibility.input.safeParse({ id: 'x', level: 'public' }).success).toBe(false);
    expect(setVisibility.input.safeParse({ id: 'x', level: 'restricted' }).success).toBe(false);
  });

  it('sets the metadata value for files restricted', async () => {
    const id = 'visib-00001';
    const fake = new FakeInvenio()
      .on('GET', `/api/records/${id}/draft`, draft('internal', { id }))
      .on('PUT', `/api/records/${id}/draft`, () =>
        json(draft('internal_files_restricted', { id })),
      );
    initInvenioService(config(), fake.fetch);
    const out = await run(setVisibility, { id, level: 'internal_files_restricted' });
    expect(
      (fake.calls.find((c) => c.method === 'PUT')?.json as RawRecord | undefined)?.custom_fields
        .pnnl_visibility,
    ).toBe('metadata');
    expect(out.draft.visibility_level).toBe('internal_files_restricted');
  });
});

describe('invenio_submit_to_community', () => {
  const community = { id: 'uuid-1', slug: 'soil', metadata: { title: 'Soil data' } };

  it('submits a new draft for review', async () => {
    const id = 'submt-00001';
    const fake = new FakeInvenio()
      .on('GET', '/api/communities/soil', community)
      .on('GET', `/api/records/${id}/draft`, draft('internal', { id }))
      .on('PUT', `/api/records/${id}/draft/review`, { id: 'req-1', status: 'created' })
      .on('POST', `/api/records/${id}/draft/actions/submit-review`, () =>
        json({ id: 'req-1', status: 'submitted' }, 202),
      );
    initInvenioService(config(), fake.fetch);
    const out = await run(submitToCommunity, { id, community: 'soil', comment: 'Please review' });
    expect(out).toMatchObject({
      kind: 'review_submitted',
      request_id: 'req-1',
      request_status: 'submitted',
      visibility_level: 'internal',
    });
    expect(
      (fake.calls.find((c) => c.method === 'PUT')?.json as RawRecord | undefined)?.receiver,
    ).toEqual({
      community: 'uuid-1',
    });
  });

  it('requests inclusion of a published record, refuses a public one', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/communities/soil', community)
      .on('GET', '/api/records/inclu-00001', record('internal', { id: 'inclu-00001' }))
      .on('POST', '/api/records/inclu-00001/communities', {
        processed: [{ request_id: 'req-2' }],
        errors: [],
      })
      .on('GET', '/api/records/inclu-00002', record('public', { id: 'inclu-00002' }));
    initInvenioService(config(), fake.fetch);
    const out = await run(submitToCommunity, { id: 'inclu-00001', community: 'soil' });
    expect(out).toMatchObject({ kind: 'inclusion_requested', request_id: 'req-2' });
    await expect(
      run(submitToCommunity, { id: 'inclu-00002', community: 'soil' }),
    ).rejects.toMatchObject(reason('public_record_read_only'));
  });

  it('passes InvenioRDM refusals through as permission errors', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/communities/soil', community)
      .on('GET', '/api/records/inclu-00003', record('internal', { id: 'inclu-00003' }))
      .on('POST', '/api/records/inclu-00003/communities', () =>
        json({ message: 'Permission denied.' }, 403),
      );
    initInvenioService(config(), fake.fetch);
    await expect(
      run(submitToCommunity, { id: 'inclu-00003', community: 'soil' }),
    ).rejects.toMatchObject(reason('permission_denied'));
  });
});

describe('invenio_act_on_request', () => {
  const request = (type: string, extra: RawRecord = {}) => ({
    id: 'rq1',
    type,
    status: 'submitted',
    revision_id: 2,
    title: 'Please add',
    topic: { record: 'topic-00001' },
    ...extra,
  });

  it('never touches release requests, whatever the action', async () => {
    expect(isReleaseRequest('pnnl-public-release')).toBe(true);
    const fake = new FakeInvenio().on('GET', '/api/requests/rq1', request('pnnl-public-release'));
    initInvenioService(config(), fake.fetch);
    for (const action of ['accept', 'decline', 'cancel', 'comment']) {
      await expect(run(actOnRequest, { id: 'rq1', action, comment: 'x' })).rejects.toMatchObject(
        reason('release_request_refused'),
      );
    }
    expect(writes(fake)).toEqual([]);
  });

  it('refuses invitations', async () => {
    const fake = new FakeInvenio().on('GET', '/api/requests/rq1', request('community-invitation'));
    initInvenioService(config(), fake.fetch);
    await expect(run(actOnRequest, { id: 'rq1', action: 'accept' })).rejects.toMatchObject(
      reason('request_type_not_supported'),
    );
  });

  it('accepts a submission only after a preview, and never for a public record', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/requests/rq1', request('community-submission'))
      .on('GET', '/api/records/topic-00001/draft', draft('internal', { id: 'topic-00001' }))
      .on('POST', '/api/requests/rq1/actions/accept', { status: 'accepted' });
    initInvenioService(config(), fake.fetch);
    const preview = await run(actOnRequest, { id: 'rq1', action: 'accept' });
    expect(preview).toMatchObject({ status: 'preview', record_level: 'internal' });
    expect(writes(fake)).toEqual([]);
    const done = await run(actOnRequest, {
      id: 'rq1',
      action: 'accept',
      confirm_token: preview.confirm_token,
    });
    expect(done).toMatchObject({ status: 'done', request_status: 'accepted' });

    const pub = new FakeInvenio()
      .on('GET', '/api/requests/rq1', request('community-submission'))
      .on('GET', '/api/records/topic-00001/draft', draft('public', { id: 'topic-00001' }));
    disposeInvenioService();
    initInvenioService(config(), pub.fetch);
    await expect(run(actOnRequest, { id: 'rq1', action: 'accept' })).rejects.toMatchObject(
      reason('record_not_verifiable'),
    );
  });

  it('declines with a comment without a confirm step', async () => {
    const fake = new FakeInvenio()
      .on('GET', '/api/requests/rq1', request('community-inclusion'))
      .on('POST', '/api/requests/rq1/actions/decline', { status: 'declined' });
    initInvenioService(config(), fake.fetch);
    const out = await run(actOnRequest, { id: 'rq1', action: 'decline', comment: 'Out of scope' });
    expect(out.request_status).toBe('declined');
    expect(
      (fake.calls.find((c) => c.method === 'POST')?.json as RawRecord | undefined)?.payload.content,
    ).toBe('<p>Out of scope</p>');
  });
});
