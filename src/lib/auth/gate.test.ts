import { globSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accessWithoutSession } from './gate';

const PUBLIC_ROUTES = [
  '/api/auth/password',
  '/api/auth/session',
  '/api/browser-extension/releases',
  '/api/browser-extension/releases/x',
  '/api/opensearch',
];

describe('accessWithoutSession', () => {
  it('refuses every API route outside the allowlist', () => {
    const routes = globSync('src/app/api/**/route.ts').map((file) =>
      file
        .replace(/^src\/app/, '')
        .replace(/\/route\.ts$/, '')
        .replace(/\[+[^\]]+\]+/g, 'x'),
    );
    expect(routes.length).toBeGreaterThan(50);

    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const allowed = routes.filter(
        (path) => accessWithoutSession(method, path) !== 'refuse',
      );
      expect(allowed.sort()).toEqual(PUBLIC_ROUTES);
    }
  });

  it.each([
    ['GET', '/', 'login'],
    ['HEAD', '/c/abc', 'login'],
    ['GET', '/workspaces/1/files', 'login'],
    ['POST', '/', 'refuse'],
    ['GET', '/login', 'allow'],
    ['GET', '/login/x', 'login'],
    ['GET', '/embed/chat', 'allow'],
    ['GET', '/embed/chat/abc', 'allow'],
    ['GET', '/embed/chatter', 'login'],
    ['GET', '/embed', 'login'],
    ['GET', '/_next/static/chunks/a.js', 'allow'],
    ['GET', '/_next/static/chunks/%5Broot%5D__a.js', 'allow'],
    ['GET', '/_next/static/chunks/node_modules_%40a_b.js', 'allow'],
    ['GET', '/_next/image', 'refuse'],
    ['GET', '/_next/data/build/index.json', 'refuse'],
    ['GET', '/manifest.webmanifest', 'allow'],
    ['GET', '/favicon.ico', 'allow'],
    ['GET', '/api', 'refuse'],
    ['GET', '/api/auth', 'refuse'],
    ['GET', '/api/auth/session/x', 'refuse'],
    ['GET', '/api/opensearch/x', 'refuse'],
  ])('%s %s -> %s', (method, path, expected) =>
    expect(accessWithoutSession(method, path)).toBe(expected),
  );

  it.each([
    '/%61pi/skills',
    '//api/skills',
    '/API/skills',
    '/log%69n',
    '/_next/static/..%2f..%2fapi/skills',
    '/_next/static/..%5c..%5capi/skills',
    '/_next/static/%2e%2e/%2e%2e/api/skills',
    '/_next/static/%252e%252e/api/skills',
    '/embed/chat/..%2F..%2Fapi/skills',
    '/api/browser-extension/releases/..%2f..%2fskills',
  ])('never allows %s', (path) => {
    expect(accessWithoutSession('GET', path)).not.toBe('allow');
    expect(accessWithoutSession('POST', path)).toBe('refuse');
  });
});
