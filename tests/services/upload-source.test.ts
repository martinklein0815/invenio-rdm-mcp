import { describe, expect, it } from 'vitest';
import { checkConfirmToken, issueConfirmToken } from '@/services/invenio/confirm.js';
import { isNonPublicAddress, urlSource } from '@/services/invenio/upload-source.js';

describe('isNonPublicAddress', () => {
  it('flags loopback, private, link-local and mapped addresses', () => {
    for (const a of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      '0.0.0.0',
    ]) {
      expect(isNonPublicAddress(a), a).toBe(true);
    }
    for (const a of ['8.8.8.8', '140.82.112.3', '2606:4700::1111']) {
      expect(isNonPublicAddress(a), a).toBe(false);
    }
  });
});

describe('urlSource', () => {
  const okFetch = (async () =>
    new Response('abc', {
      status: 200,
      headers: { 'content-length': '3' },
    })) as unknown as typeof fetch;
  const publicDns = async () => ['93.184.215.14'];

  it('refuses http, IP literals, local names and hosts resolving to private addresses', async () => {
    for (const url of [
      'http://example.org/a',
      'https://127.0.0.1/a',
      'https://localhost/a',
      'https://box.local/a',
      'https://u:p@example.org/a',
    ]) {
      await expect(urlSource(url, 1000, 1000, okFetch, publicDns), url).rejects.toMatchObject({
        data: expect.objectContaining({ reason: 'url_not_allowed' }),
      });
    }
    await expect(
      urlSource('https://example.org/a', 1000, 1000, okFetch, async () => ['10.0.0.5']),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'url_not_allowed' }),
    });
  });

  it('checks every redirect hop', async () => {
    let n = 0;
    const redirecting = (async () => {
      n += 1;
      return n === 1
        ? new Response(null, { status: 302, headers: { location: 'https://inside.example/x' } })
        : new Response('abc');
    }) as unknown as typeof fetch;
    const dns = async (host: string) =>
      host === 'inside.example' ? ['192.168.0.2'] : ['93.184.215.14'];
    await expect(
      urlSource('https://example.org/a', 1000, 1000, redirecting, dns),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'url_not_allowed' }),
    });
  });

  it('enforces the size limit and names the file from the URL', async () => {
    await expect(
      urlSource('https://example.org/big.bin', 2, 1000, okFetch, publicDns),
    ).rejects.toMatchObject({
      data: expect.objectContaining({ reason: 'source_too_large' }),
    });
    const src = await urlSource(
      'https://example.org/data/table.csv',
      1000,
      1000,
      okFetch,
      publicDns,
    );
    expect(src).toMatchObject({ size: 3, suggestedKey: 'table.csv' });
  });
});

describe('confirm tokens', () => {
  it('bind action, record and revision, and expire', () => {
    const now = 1_000_000;
    const { token } = issueConfirmToken('discard', 'abcde-12345', 3, '', now);
    expect(checkConfirmToken(token, 'discard', 'abcde-12345', 3, '', now)).toBe('ok');
    expect(checkConfirmToken(token, 'discard', 'abcde-12345', 4, '', now)).toBe('invalid');
    expect(checkConfirmToken(token, 'discard', 'other-12345', 3, '', now)).toBe('invalid');
    expect(checkConfirmToken(token, 'publish', 'abcde-12345', 3, '', now)).toBe('invalid');
    expect(checkConfirmToken(token, 'discard', 'abcde-12345', 3, '', now + 11 * 60 * 1000)).toBe(
      'expired',
    );
    const other = issueConfirmToken('discard', 'abcde-12345', 3, 'alice', now).token;
    expect(checkConfirmToken(other, 'discard', 'abcde-12345', 3, 'bob', now)).toBe('invalid');
    expect(checkConfirmToken(other, 'discard', 'abcde-12345', 3, 'alice', now)).toBe('ok');
    expect(checkConfirmToken('garbage', 'discard', 'abcde-12345', 3, '', now)).toBe('invalid');
  });
});
