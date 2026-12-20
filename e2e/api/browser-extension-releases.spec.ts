import { test, expect } from '../fixtures/api';
import { EXTENSION_RELEASE, seedExtensionReleases } from '../utils/seed';

test.beforeAll(seedExtensionReleases);

const route = (file: string) => `/api/browser-extension/releases/${file}`;

test('names the newest signed version', async ({ request }) => {
  const res = await request.get('/api/browser-extension/releases');
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ version: EXTENSION_RELEASE.version });
});

test('serves the update manifest uncached', async ({ request }) => {
  const res = await request.get(route('updates.json'));
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/json');
  expect(res.headers()['cache-control']).toBe('no-cache');
  expect(await res.text()).toBe(EXTENSION_RELEASE.updates);
});

test('serves a versioned xpi as an installable add-on', async ({ request }) => {
  const res = await request.get(
    route(`yaawc-${EXTENSION_RELEASE.version}.xpi`),
  );
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/x-xpinstall');
  expect(res.headers()['cache-control']).toBe(
    'public, max-age=31536000, immutable',
  );
  expect(await res.text()).toBe(EXTENSION_RELEASE.xpi);
});

test('404s for missing releases and any other file', async ({ request }) => {
  for (const file of [
    'yaawc-9.9.9.xpi',
    'notes.txt',
    'yaawc-1.2.3.xpi.bak',
    '..%2Fdb.sqlite',
  ]) {
    expect((await request.get(route(file))).status(), file).toBe(404);
  }
});
