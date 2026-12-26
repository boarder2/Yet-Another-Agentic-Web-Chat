import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { audit, auditBlocked } from './audit';

const log = vi.spyOn(console, 'log');
const warn = vi.spyOn(console, 'warn');

beforeEach(() => {
  log.mockReset();
  warn.mockReset();
  vi.useFakeTimers({ now: new Date('2026-12-26T19:21:40.107Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

const request = (ip?: string, path = '/') =>
  new NextRequest(`http://yaawc.test${path}`, {
    headers: ip === undefined ? {} : { 'x-forwarded-for': ip },
  });

it('writes one line, successes to stdout and the rest to stderr', () => {
  audit(request('203.0.113.9'), 'sign-in', 'ok', { sidebar: false });
  expect(log.mock.calls).toEqual([
    [
      '[auth] 2026-12-26T19:21:40.107Z sign-in ok sidebar=false ip="203.0.113.9"',
    ],
  ]);
  audit(request(), 'sign-in', 'failed', { reason: 'wrong-password' });
  expect(warn.mock.calls).toEqual([
    [
      '[auth] 2026-12-26T19:21:40.107Z sign-in failed reason=wrong-password ip="unknown"',
    ],
  ]);
});

it('escapes everything but printable ASCII', () => {
  // Headers and URLs reject most of these, so hand them over directly.
  const hostile = '"\\\n\r\x1b\x7f\x9b\u2028\u2029\u202e';
  auditBlocked({
    method: 'GET',
    headers: { get: () => hostile },
    nextUrl: { pathname: hostile },
  } as unknown as NextRequest);
  const escaped = String.raw`"\"\\\n\r\u001b\u007f\u009b\u2028\u2029\u202e"`;
  expect(warn.mock.calls).toEqual([
    [
      `[auth] 2026-12-26T19:21:40.107Z blocked refused method="GET" path=${escaped} ip=${escaped}`,
    ],
  ]);
});

it('caps values, keeping the address the nearest proxy appended', () => {
  auditBlocked(
    request(`${'1'.repeat(500)}, 203.0.113.9`, `/${'a'.repeat(500)}`),
  );
  const [line] = warn.mock.calls[0];
  expect(line).toContain(` path="/${'a'.repeat(199)}" `);
  expect(line).toMatch(/ ip="1{51}, 203\.0\.113\.9"$/);
});

it('never throws', () => {
  warn.mockImplementation(() => {
    throw new Error('stderr is gone');
  });
  expect(() => auditBlocked(request())).not.toThrow();
});
