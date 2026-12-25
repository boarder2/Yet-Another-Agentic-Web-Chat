import { describe, expect, it, vi } from 'vitest';
import { isRequestOriginAllowed } from './requestOrigin';

const check = (
  headers: Record<string, string>,
  { method = 'POST', baseUrl }: { method?: string; baseUrl?: string } = {},
) =>
  isRequestOriginAllowed(
    { method, headers: new Headers(headers) },
    async () => baseUrl,
  );

const host = 'yaawc.lan:3000';
const evil = 'https://evil.example';

describe('isRequestOriginAllowed', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('ignores the Origin on %s', (method) =>
    expect(check({ host, origin: evil }, { method })).resolves.toBe(true),
  );

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'refuses a cross-site %s',
    (method) =>
      expect(check({ host, origin: evil }, { method })).resolves.toBe(false),
  );

  it.each<[string, Record<string, string>, string?]>([
    ['no Origin', { host }],
    ['Origin equal to Host', { host, origin: 'http://yaawc.lan:3000' }],
    ['TLS ended upstream', { host, origin: 'https://yaawc.lan:3000' }],
    ['default port in Host', { host: 'a.test:443', origin: 'https://a.test' }],
    ['IPv6 host', { host: '[::1]:3000', origin: 'http://[::1]:3000' }],
    [
      'X-Forwarded-Host',
      { host, 'x-forwarded-host': 'a.test', origin: 'https://a.test' },
    ],
    [
      'first X-Forwarded-Host of a list',
      { host, 'x-forwarded-host': 'a.test, b.test', origin: 'https://a.test' },
    ],
    ['BASE_URL', { host, origin: 'https://a.test' }, 'https://a.test/'],
    [
      'default port in BASE_URL',
      { host, origin: 'https://a.test' },
      'https://a.test:443',
    ],
    [
      'Host when BASE_URL differs',
      { host, origin: 'http://yaawc.lan:3000' },
      'https://a.test',
    ],
  ])('allows %s', (_name, headers, baseUrl) =>
    expect(check(headers, { baseUrl })).resolves.toBe(true),
  );

  it.each<[string, Record<string, string>, string?]>([
    ['a null Origin', { host, origin: 'null' }],
    ['an empty Origin', { host, origin: '' }],
    ['an unparsable Origin', { host, origin: 'yaawc.lan' }],
    ['a non-HTTP Origin', { host, origin: `moz-extension://${host}` }],
    ['another port', { host, origin: 'http://yaawc.lan:4000' }],
    [
      'a later X-Forwarded-Host entry',
      { host, 'x-forwarded-host': 'a.test, b.test', origin: 'https://b.test' },
    ],
    ['an Origin unlike BASE_URL', { host, origin: evil }, 'https://a.test'],
    ['an unparsable BASE_URL', { host, origin: evil }, 'evil.example'],
  ])('refuses %s', (_name, headers, baseUrl) =>
    expect(check(headers, { baseUrl })).resolves.toBe(false),
  );

  it('reads BASE_URL only when the headers do not match', async () => {
    const readBaseUrl = vi.fn(async () => undefined);
    const request = (origin: string) => ({
      method: 'POST',
      headers: new Headers({ host, origin }),
    });
    await isRequestOriginAllowed(request(`http://${host}`), readBaseUrl);
    expect(readBaseUrl).not.toHaveBeenCalled();
    await isRequestOriginAllowed(request(evil), readBaseUrl);
    expect(readBaseUrl).toHaveBeenCalledOnce();
  });

  it('refuses when the config cannot be read', () =>
    expect(
      isRequestOriginAllowed(
        { method: 'POST', headers: new Headers({ host, origin: evil }) },
        () => Promise.reject(new Error('unreadable config')),
      ),
    ).resolves.toBe(false));
});
