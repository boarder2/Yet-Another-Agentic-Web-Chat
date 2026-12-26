import { globSync } from 'node:fs';
import http from 'node:http';
import { test, expect } from '../fixtures/api';
import { PASSWORD, isSignedIn, setPassword } from '../utils/auth';
import { seedSkill } from '../utils/seed';
import { uniq } from '../utils/helpers';

const PUBLIC_ROUTES = new Set([
  '/api/auth/password',
  '/api/auth/session',
  '/api/browser-extension/releases',
  '/api/browser-extension/releases/x',
  '/api/opensearch',
]);

type RawResponse = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
};

/** Sends `path` byte for byte; URL-based clients resolve dot segments first. */
const rawRequest = (baseURL: string, path: string, method = 'GET') =>
  new Promise<RawResponse>((resolve, reject) => {
    const { hostname, port } = new URL(baseURL);
    http
      .request({ hostname, port, path, method }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode!, headers: res.headers, body }),
        );
      })
      .on('error', reject)
      .end();
  });

test.beforeEach(({ request }) => setPassword(request));

test('every API route outside the allowlist refuses a request without a session', async ({
  baseURL,
}) => {
  const routes = globSync('src/app/api/**/route.ts')
    .map((file) =>
      file
        .replace(/^src\/app/, '')
        .replace(/\/route\.ts$/, '')
        .replace(/\[+[^\]]+\]+/g, 'x'),
    )
    .filter((path) => !PUBLIC_ROUTES.has(path));
  expect(routes.length).toBeGreaterThan(50);

  const letThrough: string[] = [];
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    await Promise.all(
      routes.map(async (path) => {
        const res = await rawRequest(baseURL!, path, method);
        if (res.status !== 401 || res.headers['x-yaawc-auth'] !== 'required')
          letThrough.push(`${method} ${path} -> ${res.status}`);
      }),
    );
  }
  expect(letThrough).toEqual([]);
});

test('no spelling of an API path gets around the gate', async ({
  baseURL,
  request,
}) => {
  const secret = uniq('secret-skill');
  await seedSkill(request, { name: secret });
  expect(await (await request.get('/api/skills')).text()).toContain(secret);

  for (const start of [
    '/%61pi/skills',
    '/api%2fskills',
    '/API/skills',
    '//api/skills',
    '/\\api/skills',
    '/api//skills',
    '/api/skills/',
    '/api/./skills',
    '/login/../api/skills',
    '/login/%2e%2e/api/skills',
    '/embed/chat/..%2F..%2Fapi/skills',
    '/_next/static/../../api/skills',
    '/_next/static/..%2f..%2fapi/skills',
    '/_next/static/..%5c..%5capi/skills',
    '/_next/static/%252e%252e/%252e%252e/api/skills',
    '/api/browser-extension/releases/../../skills',
    '/api/browser-extension/releases/..%2f..%2fskills',
  ]) {
    await test.step(start, async () => {
      let path = start;
      let res = await rawRequest(baseURL!, path);
      // Next answers some spellings with a redirect to the canonical path.
      for (let hop = 0; hop < 3 && res.status === 308; hop++) {
        const { pathname, search } = new URL(res.headers.location!, baseURL);
        path = pathname + search;
        res = await rawRequest(baseURL!, path);
      }
      expect(res.body).not.toContain(secret);
      if (res.status === 307) {
        expect(new URL(res.headers.location!, baseURL).pathname).toBe('/login');
      } else {
        expect(res.status).toBe(401);
      }
    });
  }
});

test('the image optimizer refuses even what it has already cached', async ({
  baseURL,
  request,
}) => {
  const url = '/_next/image?url=%2Ficon.png&w=96&q=75';
  expect((await request.get(url)).status()).toBe(200);
  expect((await rawRequest(baseURL!, url)).status).toBe(401);
});

test('the web app manifest and everything it names load without a session', async ({
  playwright,
  baseURL,
}) => {
  const anonymous = await playwright.request.newContext({ baseURL });
  const res = await anonymous.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  const { icons, screenshots } = await res.json();
  for (const { src } of [...icons, ...screenshots]) {
    const asset = await anonymous.get(src, { maxRedirects: 0 });
    expect(asset.status(), src).toBe(200);
    expect(asset.headers()['content-type'], src).toBe('image/png');
  }
  await anonymous.dispose();
});

test('no response carries the stored hash', async ({ request }) => {
  for (const path of ['/api/settings', '/api/config', '/api/auth/session']) {
    const res = await request.get(path);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body, path).not.toContain('scrypt$');
    expect(body, path).not.toContain('auth.password');
  }
});

test('guesses at every password check share one limit, and sessions outlive it', async ({
  playwright,
  baseURL,
  request,
}) => {
  const anonymous = await playwright.request.newContext({ baseURL });
  const guesses = await Promise.all(
    Array.from({ length: 5 }, () =>
      anonymous.post('/api/auth/session', { data: { password: 'a guess' } }),
    ),
  );
  expect(guesses.map((res) => res.status())).toEqual(Array(5).fill(401));

  // Another route bundle, so this also proves they share the counter.
  const change = await request.patch('/api/auth/password', {
    data: { currentPassword: PASSWORD, password: 'another password' },
  });
  expect(change.status()).toBe(429);
  expect(Number(change.headers()['retry-after'])).toBeGreaterThan(0);
  expect(await isSignedIn(request)).toBe(true);
  await anonymous.dispose();
});
