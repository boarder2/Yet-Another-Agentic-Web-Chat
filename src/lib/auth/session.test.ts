import { describe, expect, it } from 'vitest';
import {
  clearedSessionCookies,
  createSessionToken,
  isHttps,
  isSessionTokenValid,
  SESSION_SECONDS,
  sessionCookie,
  sessionCookieNames,
} from './session';

const key = Buffer.alloc(32, 1);
const otherKey = Buffer.alloc(32, 2);
const now = Date.UTC(2026, 0, 1);

describe('session token', () => {
  const token = createSessionToken(key, now);

  it('lasts exactly its fixed lifetime', () => {
    const end = now + SESSION_SECONDS * 1000;
    expect(isSessionTokenValid(token, key, end - 1)).toBe(true);
    expect(isSessionTokenValid(token, key, end)).toBe(false);
  });

  it('rejects another key, a moved expiry and a damaged value', () => {
    const [expiry, signature] = token.split('.');
    expect(isSessionTokenValid(token, otherKey, now)).toBe(false);
    for (const bad of [
      undefined,
      '',
      '.',
      expiry,
      `${Number(expiry) + 1}.${signature}`,
      `${expiry}.`,
      `${expiry}.${signature.slice(0, -1)}`,
      `${token}.x`,
    ]) {
      expect(isSessionTokenValid(bad, key, now)).toBe(false);
    }
  });
});

describe('session cookie', () => {
  const attributes = (cookie: string) => cookie.split('; ').slice(1);
  const base = ['Path=/', `Max-Age=${SESSION_SECONDS}`, 'HttpOnly'];

  it('is named after the key', () => {
    const { plain } = sessionCookieNames(key);
    expect(plain).toMatch(/^yaawc_session_[0-9a-f]{8}$/);
    expect(plain).not.toBe(sessionCookieNames(otherKey).plain);
  });

  it('is Secure only over HTTPS, and cross-site only for the embed', () => {
    expect(attributes(sessionCookie(key, { https: false }))).toEqual([
      ...base,
      'SameSite=Lax',
    ]);
    expect(attributes(sessionCookie(key, { https: true }))).toEqual([
      ...base,
      'SameSite=Lax',
      'Secure',
    ]);
    expect(
      attributes(sessionCookie(key, { https: false, embedded: true })),
    ).toEqual([...base, 'SameSite=None', 'Secure', 'Partitioned']);
  });

  // A browser refuses a plain cookie while it holds a Secure one of that name.
  it('names Secure cookies apart from plain ones', () => {
    const { plain, secure } = sessionCookieNames(key);
    const nameOf = (context: Parameters<typeof sessionCookie>[1]) =>
      sessionCookie(key, context).split('=')[0];
    expect(secure).not.toBe(plain);
    expect(nameOf({ https: false })).toBe(plain);
    expect(nameOf({ https: true })).toBe(secure);
    expect(nameOf({ https: false, embedded: true })).toBe(secure);
  });

  it('clears every copy', () => {
    const { plain, secure } = sessionCookieNames(key);
    expect(clearedSessionCookies(key)).toEqual([
      `${plain}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`,
      `${secure}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`,
      `${secure}=; Path=/; Max-Age=0; HttpOnly; SameSite=None; Secure; Partitioned`,
    ]);
  });

  it.each([
    ['http://a.test/', undefined, false],
    ['https://a.test/', undefined, true],
    ['http://a.test/', 'https', true],
    ['http://a.test/', 'https, http', true],
    ['https://a.test/', 'http, https', false],
  ])('reads the scheme of %s forwarded as %s', (url, forwarded, expected) =>
    expect(
      isHttps({
        url,
        headers: new Headers(
          forwarded ? { 'x-forwarded-proto': forwarded } : {},
        ),
      }),
    ).toBe(expected),
  );
});
