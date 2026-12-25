import fs from 'fs';
import path from 'path';
import { test, expect } from '../fixtures/api';

const skillBody = (name: string) =>
  JSON.stringify({ name, description: 'Origin check', content: 'Body' });

test.describe('cross-site writes', () => {
  test('refuses a form-style POST from another site and creates nothing', async ({
    request,
  }) => {
    const name = `origin-refused-${Date.now()}`;
    for (const origin of ['https://evil.example', 'null']) {
      const res = await request.post('/api/skills', {
        headers: { origin, 'content-type': 'text/plain' },
        data: skillBody(name),
      });
      expect(res.status()).toBe(403);
      expect((await res.json()).error).toContain('BASE_URL');
    }

    const list = await (await request.get('/api/skills')).text();
    expect(list).not.toContain(name);
  });

  test('refuses an encoded API path from another site', async ({ request }) => {
    const name = `origin-encoded-${Date.now()}`;
    const res = await request.post('/%61pi/skills', {
      headers: { origin: 'https://evil.example', 'content-type': 'text/plain' },
      data: skillBody(name),
    });
    expect(res.status()).toBe(403);

    const list = await (await request.get('/api/skills')).text();
    expect(list).not.toContain(name);
  });

  test('accepts same-origin, BASE_URL-origin, and Origin-less writes', async ({
    request,
    baseURL,
  }) => {
    // http://localhost:3000 is the BASE_URL playwright.config.ts sets.
    const origins = [new URL(baseURL!).origin, 'http://localhost:3000', null];
    for (const [i, origin] of origins.entries()) {
      const res = await request.post('/api/skills', {
        headers: {
          'content-type': 'application/json',
          ...(origin && { origin }),
        },
        data: skillBody(`origin-accepted-${i}-${Date.now()}`),
      });
      expect(res.status()).toBe(201);
      await request.delete(`/api/skills/${(await res.json()).id}`);
    }
  });

  test('leaves cross-site GETs alone', async ({ request }) => {
    const res = await request.get('/api/skills', {
      headers: { origin: 'https://evil.example' },
    });
    expect(res.status()).toBe(200);
  });
});

test('an upload over 10 MB reaches the route whole', async ({ request }) => {
  // Mostly spaces, which the text splitter drops, so little is left to embed.
  const buffer = Buffer.concat([
    Buffer.alloc(12 * 1024 * 1024, ' '),
    Buffer.from('last words'),
  ]);
  const res = await request.post('/api/uploads', {
    multipart: {
      files: { name: 'large.txt', mimeType: 'text/plain', buffer },
      chat_model_provider: 'test',
      chat_model: 'test-direct',
    },
  });
  expect(res.status()).toBe(200);

  const { fileId } = (await res.json()).files[0];
  const stored = fs.readFileSync(
    path.resolve('e2e/.test-data/uploads', `${fileId}.txt`),
  );
  expect(stored.equals(buffer)).toBe(true);
});
