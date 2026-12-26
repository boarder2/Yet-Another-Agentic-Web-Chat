import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';
import { AUTH_REQUIRED_HEADER, type SessionStatus } from './shared';
import { authThrottles } from './throttle';

const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
vi.doMock('@/lib/db', () => ({ default: testDb }));

const PASSPHRASE = 'unit-test-passphrase-not-a-secret';
const PASSWORD = 'first password';

let session: typeof import('@/app/api/auth/session/route');
let password: typeof import('@/app/api/auth/password/route');
let proxy: typeof import('@/proxy').proxy;

const request = (method: string, body?: unknown, cookie = '', path = '/') =>
  new NextRequest(`http://yaawc.test${path}`, {
    method,
    headers: { cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const cookieOf = (response: Response) =>
  response.headers.getSetCookie().at(-1)?.split(';')[0] ?? '';

const status = async (cookie = ''): Promise<SessionStatus> =>
  (await session.GET(request('GET', undefined, cookie))).json();

const setPassword = (value = PASSWORD, passphrase = PASSPHRASE) =>
  password.POST(request('POST', { passphrase, password: value }));

const login = (value = PASSWORD) =>
  session.POST(request('POST', { password: value }));

/** Audit lines, without their time. */
const logged: string[] = [];

const storedValue = () => testDb.select().from(schema.credentials).get()?.value;

beforeAll(async () => {
  migrate(testDb, { migrationsFolder: 'drizzle' });
  session = await import('@/app/api/auth/session/route');
  password = await import('@/app/api/auth/password/route');
  proxy = (await import('@/proxy')).proxy;
});

afterAll(() => {
  sqlite.close();
  vi.doUnmock('@/lib/db');
});

beforeEach(() => {
  testDb.delete(schema.credentials).run();
  globalThis.__authThrottles = undefined;
  vi.stubEnv('ENCRYPTION_PASSPHRASE', PASSPHRASE);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  logged.length = 0;
  for (const method of ['log', 'warn'] as const) {
    vi.spyOn(console, method).mockImplementation((line: string) => {
      logged.push(`${method}: ${line.replace(/ \S+Z /, ' ')}`);
    });
  }
});

it('is open, and has nothing to change, without a password', async () => {
  expect(await status()).toEqual({
    passwordSet: false,
    authenticated: true,
    encryptionConfigured: true,
  });
  expect((await login()).status).toBe(409);
  expect(
    (await password.DELETE(request('DELETE', { currentPassword: 'x' }))).status,
  ).toBe(409);
  expect(
    (await proxy(request('GET', undefined, '', '/api/skills'))).status,
  ).toBe(200);
});

it('sets a password only with the passphrase, and signs that browser in', async () => {
  expect((await setPassword(PASSWORD, 'wrong')).status).toBe(403);
  expect((await setPassword('short')).status).toBe(400);
  expect((await setPassword('x'.repeat(1025))).status).toBe(400);
  expect(storedValue()).toBeUndefined();

  vi.stubEnv('ENCRYPTION_PASSPHRASE', '');
  expect((await setPassword()).status).toBe(503);
  expect(storedValue()).toBeUndefined();
  vi.stubEnv('ENCRYPTION_PASSPHRASE', PASSPHRASE);

  const response = await setPassword();
  expect(response.status).toBe(204);
  expect(await status(cookieOf(response))).toMatchObject({
    passwordSet: true,
    authenticated: true,
  });
  expect(await status()).toMatchObject({ authenticated: false });
});

it('signs in with the right password only', async () => {
  await setPassword();
  const wrong = await login('wrong password');
  expect(wrong.status).toBe(401);
  expect(wrong.headers.get(AUTH_REQUIRED_HEADER)).toBeNull();
  expect(wrong.headers.getSetCookie()).toEqual([]);

  const cookie = cookieOf(await login());
  expect(await status(cookie)).toMatchObject({ authenticated: true });
  expect(
    (await proxy(request('GET', undefined, cookie, '/api/skills'))).status,
  ).toBe(200);
});

it('ends every other session on a change or a reset', async () => {
  const first = cookieOf(await setPassword());
  const change = { currentPassword: PASSWORD, password: 'second password' };

  const signedOut = await password.PATCH(request('PATCH', change));
  expect(signedOut.status).toBe(401);
  expect(signedOut.headers.get(AUTH_REQUIRED_HEADER)).toBe('required');
  expect(
    (
      await password.PATCH(
        request('PATCH', { ...change, currentPassword: 'nope' }, first),
      )
    ).status,
  ).toBe(403);
  expect(await status(first)).toMatchObject({ authenticated: true });

  const changed = await password.PATCH(request('PATCH', change, first));
  expect(changed.status).toBe(204);
  const second = cookieOf(changed);
  expect(await status(first)).toMatchObject({ authenticated: false });
  expect(await status(second)).toMatchObject({ authenticated: true });

  expect((await setPassword('third password')).status).toBe(204);
  expect(await status(second)).toMatchObject({ authenticated: false });
  expect((await login('second password')).status).toBe(401);
  expect((await login('third password')).status).toBe(204);
});

it.each([
  [
    'the sidebar a cookie it can keep',
    { embedded: true },
    'SameSite=None; Secure; Partitioned',
  ],
  ['a tab a first-party cookie', {}, 'SameSite=Lax'],
])('gives %s, on every route that signs in', async (_name, extra, expected) => {
  const current = cookieOf(await setPassword());
  const signIns = [
    () => session.POST(request('POST', { password: PASSWORD, ...extra })),
    () =>
      password.PATCH(
        request(
          'PATCH',
          { currentPassword: PASSWORD, password: PASSWORD, ...extra },
          current,
        ),
      ),
    () =>
      password.POST(
        request('POST', {
          passphrase: PASSPHRASE,
          password: PASSWORD,
          ...extra,
        }),
      ),
  ];
  const stored = storedValue()!;
  for (const signIn of signIns) {
    testDb.update(schema.credentials).set({ value: stored }).run();
    const response = await signIn();
    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie().at(-1)).toMatch(
      new RegExp(`HttpOnly; ${expected}$`),
    );
    expect(await status(cookieOf(response))).toMatchObject({
      authenticated: true,
    });
  }
});

it('turns off only with a session and the current password', async () => {
  const cookie = cookieOf(await setPassword());
  const remove = (currentPassword: string, as = cookie) =>
    password.DELETE(request('DELETE', { currentPassword }, as));
  expect((await remove(PASSWORD, '')).status).toBe(401);
  expect((await remove('wrong password')).status).toBe(403);
  expect(await status()).toMatchObject({ passwordSet: true });
  expect((await remove(PASSWORD)).status).toBe(204);
  expect(await status()).toMatchObject({
    passwordSet: false,
    authenticated: true,
  });
});

it('does not let a slow change overwrite a reset', async () => {
  const cookie = cookieOf(await setPassword());
  // Reserved after the stored value is read and before it is verified.
  const reserve = vi.spyOn(authThrottles().password, 'reserve');
  const changing = password.PATCH(
    request(
      'PATCH',
      { currentPassword: PASSWORD, password: 'changed password' },
      cookie,
    ),
  );
  await vi.waitFor(() => expect(reserve).toHaveBeenCalled(), { interval: 1 });
  testDb.update(schema.credentials).set({ value: 'reset meanwhile' }).run();
  expect((await changing).status).toBe(409);
  expect(logged).toEqual(['log: [auth] password-set ok ip="unknown"']);
  expect(storedValue()).toBe('reset meanwhile');
});

it('throttles parallel guesses, without affecting sessions or the passphrase', async () => {
  const cookie = cookieOf(await setPassword());
  const responses = await Promise.all(
    Array.from({ length: 8 }, () => login('wrong password')),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([
    401, 401, 401, 401, 401, 429, 429, 429,
  ]);
  const refused = await login();
  expect(refused.status).toBe(429);
  expect(logged.filter((line) => line.includes('too-many-attempts'))).toEqual([
    'warn: [auth] sign-in refused reason=too-many-attempts ip="unknown"',
  ]);
  expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
  expect(await status(cookie)).toMatchObject({ authenticated: true });
  expect((await setPassword()).status).toBe(204);
});

it('ends sessions, not the password, when the passphrase changes', async () => {
  const cookie = cookieOf(await setPassword());
  vi.stubEnv('ENCRYPTION_PASSPHRASE', 'another passphrase');
  expect(await status(cookie)).toMatchObject({ authenticated: false });
  expect((await login()).status).toBe(204);
});

it.each(['', 'garbage', 'scrypt$32768$8$3$$'])(
  'stays locked when the stored value is %j, until it is reset',
  async (value) => {
    const cookie = cookieOf(await setPassword());
    testDb.update(schema.credentials).set({ value }).run();
    expect(await status(cookie)).toMatchObject({
      passwordSet: true,
      authenticated: false,
    });
    expect((await login('')).status).toBe(500);
    expect(
      (await proxy(request('GET', undefined, cookie, '/api/skills'))).status,
    ).toBe(401);
    expect((await setPassword()).status).toBe(204);
  },
);

it('stays locked without a passphrase or a readable database', async () => {
  const cookie = cookieOf(await setPassword());
  const api = () => proxy(request('GET', undefined, cookie, '/api/skills'));

  vi.stubEnv('ENCRYPTION_PASSPHRASE', '');
  expect((await api()).status).toBe(401);
  expect((await login()).status).toBe(503);
  expect(await status(cookie)).toEqual({
    passwordSet: true,
    authenticated: false,
    encryptionConfigured: false,
  });
  vi.stubEnv('ENCRYPTION_PASSPHRASE', PASSPHRASE);

  const select = vi.spyOn(testDb, 'select').mockImplementation(() => {
    throw new Error('database is locked');
  });
  expect((await api()).status).toBe(401);
  select.mockRestore();
  expect((await api()).status).toBe(200);
});

it('redirects pages with their query and marks API refusals', async () => {
  await setPassword();
  const page = await proxy(request('GET', undefined, '', '/?q=a%20b&x=1'));
  expect(page.status).toBe(307);
  const location = new URL(page.headers.get('location')!);
  expect(location.pathname).toBe('/login');
  expect(location.searchParams.get('next')).toBe('/?q=a%20b&x=1');

  const api = await proxy(request('GET', undefined, '', '/api/skills'));
  expect(api.status).toBe(401);
  expect(api.headers.get(AUTH_REQUIRED_HEADER)).toBe('required');
  expect(await api.json()).toEqual({ error: expect.any(String) });
});

it('logs each event once, after it happened, and no secret', async () => {
  const change = { currentPassword: PASSWORD, password: 'second password' };

  await setPassword(PASSWORD, 'wrong passphrase');
  const first = await setPassword();
  await setPassword(PASSWORD, 'wrong passphrase');
  const cookie = cookieOf(await setPassword());
  const hashes = [storedValue()!];
  await login('wrong password');
  await login();
  await session.POST(request('POST', { password: PASSWORD, embedded: true }));
  await session.DELETE(request('DELETE', undefined, cookie));
  await session.DELETE(request('DELETE'));
  await password.PATCH(
    request('PATCH', { ...change, currentPassword: 'wrong password' }, cookie),
  );
  const changed = cookieOf(
    await password.PATCH(request('PATCH', change, cookie)),
  );
  hashes.push(storedValue()!);
  await password.DELETE(
    request('DELETE', { currentPassword: 'wrong password' }, changed),
  );
  await password.DELETE(
    request('DELETE', { currentPassword: change.password }, changed),
  );
  const all = logged.join('\n');
  expect(logged).toEqual(
    [
      'warn: [auth] password-set failed reason=wrong-passphrase',
      'log: [auth] password-set ok',
      'warn: [auth] password-reset failed reason=wrong-passphrase',
      'log: [auth] password-reset ok',
      'warn: [auth] sign-in failed reason=wrong-password',
      'log: [auth] sign-in ok sidebar=false',
      'log: [auth] sign-in ok sidebar=true',
      'log: [auth] sign-out ok',
      'warn: [auth] password-change failed reason=wrong-password',
      'log: [auth] password-change ok',
      'warn: [auth] password-off failed reason=wrong-password',
      'log: [auth] password-off ok',
    ].map((line) => `${line} ip="unknown"`),
  );
  for (const secret of [
    PASSWORD,
    PASSPHRASE,
    change.password,
    'wrong password',
    'wrong passphrase',
    ...hashes,
    ...[cookieOf(first), cookie, changed].map((c) => c.split('=')[1]),
  ]) {
    expect(all).not.toContain(secret);
  }
});

it('logs requests blocked without a session, never their query', async () => {
  const cookie = cookieOf(await setPassword());
  logged.length = 0;

  await proxy(request('GET', undefined, '', '/?q=private+search'));
  await proxy(request('POST', {}, '', '/api/chat?q=private'));
  await password.DELETE(
    request('DELETE', { currentPassword: PASSWORD }, '', '/api/auth/password'),
  );
  expect(logged).toEqual([
    'warn: [auth] blocked refused method="GET" path="/" ip="unknown"',
    'warn: [auth] blocked refused method="POST" path="/api/chat" ip="unknown"',
    'warn: [auth] blocked refused method="DELETE" path="/api/auth/password" ip="unknown"',
  ]);

  logged.length = 0;
  await proxy(request('GET', undefined, '', '/login?next=%2F'));
  await proxy(request('POST', {}, '', '/api/auth/session'));
  await proxy(request('GET', undefined, cookie, '/api/skills'));
  testDb.delete(schema.credentials).run();
  await proxy(request('GET', undefined, '', '/api/skills'));
  expect(logged).toEqual([]);
});
