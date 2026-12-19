import path from 'node:path';
import Database from 'better-sqlite3';
import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures/api';
import { uid } from '../utils/helpers';
import {
  collectSseEvents,
  extractSources,
  joinResponseText,
} from '../utils/sse';

const PAGE_URL = 'https://example.com/docs/guide';
const ARTICLE_HTML = `<html><head><title>Guide</title></head><body>
<nav><a href="/">Home</a></nav>
<main><h1>Guide</h1><p>Install with <a href="install">the installer</a>.</p></main>
<script>steal()</script></body></html>`;

async function postCapture(
  request: APIRequestContext,
  body: Record<string, unknown>,
) {
  return request.post('/api/page-captures', {
    data: { url: PAGE_URL, title: 'Guide', capturedAt: Date.now(), ...body },
  });
}

function chatBody(
  extra: Record<string, unknown>,
  model = 'test-direct',
  content = 'Summarize this page',
) {
  return {
    message: { messageId: uid(), chatId: uid(), content },
    focusMode: 'chat',
    files: [],
    chatModel: { provider: 'test', name: model },
    systemModel: { provider: 'test', name: model },
    selectedSystemPromptIds: [],
    ...extra,
  };
}

function systemRows(chatId: string) {
  const db = new Database(path.resolve('e2e/.test-data/db.sqlite'), {
    readonly: true,
  });
  try {
    return db
      .prepare(
        "SELECT content, metadata FROM messages WHERE chatId = ? AND type = 'system'",
      )
      .all(chatId) as Array<{ content: string; metadata: string }>;
  } finally {
    db.close();
  }
}

test.describe('POST /api/page-captures', () => {
  test('extracts rendered html to markdown with absolute links', async ({
    request,
  }) => {
    const res = await postCapture(request, { html: ARTICLE_HTML });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      url: PAGE_URL,
      title: 'Guide',
      truncated: false,
    });
    expect(body.id).toEqual(expect.any(String));
    expect(body.chars).toBeGreaterThan(0);
  });

  test('keeps a selection verbatim', async ({ request }) => {
    const res = await postCapture(request, { selection: 'Just this part' });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({
      chars: 'Just this part'.length,
      truncated: false,
    });
  });

  test('rejects non-http URLs and malformed payloads with 400', async ({
    request,
  }) => {
    for (const url of ['about:blank', 'file:///etc/hosts']) {
      const res = await postCapture(request, { url, html: '<p>x</p>' });
      expect(res.status()).toBe(400);
    }
    expect((await postCapture(request, {})).status()).toBe(400);
    expect(
      (await postCapture(request, { html: '<p/>', selection: 'x' })).status(),
    ).toBe(400);
  });

  test('rejects a capture over 10 MiB with 413', async ({ request }) => {
    const res = await postCapture(request, {
      html: 'x'.repeat(10 * 1024 * 1024 + 1),
    });
    expect(res.status()).toBe(413);
    expect((await res.json()).error).toContain('too large');
  });
});

test.describe('POST /api/chat with a page capture', () => {
  test('attaches the page: user metadata, context row, and citable source', async ({
    request,
  }) => {
    const capture = await (
      await postCapture(request, { html: ARTICLE_HTML })
    ).json();
    const body = chatBody({ pageCaptureId: capture.id });
    const res = await request.post('/api/chat', { data: body });
    expect(res.status()).toBe(200);
    const events = await collectSseEvents(res);

    const source = extractSources(events).find(
      (s) => (s.metadata as Record<string, unknown>)?.url === PAGE_URL,
    );
    expect(source).toBeTruthy();

    const chat = await (
      await request.get(`/api/chats/${body.message.chatId}`)
    ).json();
    const user = (
      chat.messages as Array<{ role: string; metadata: string }>
    ).find((m) => m.role === 'user')!;
    expect(JSON.parse(user.metadata).pageCapture).toEqual({
      url: PAGE_URL,
      title: 'Guide',
      truncated: false,
    });

    const rows = systemRows(body.message.chatId);
    expect(rows).toHaveLength(1);
    // The json column holds the JSON string persistToolContextRow writes.
    expect(JSON.parse(JSON.parse(rows[0].metadata))).toMatchObject({
      kind: 'page_capture',
      invoker: 'user',
      parentMessageId: body.message.messageId,
    });
    expect(rows[0].content).toContain(
      '[the installer](https://example.com/docs/install)',
    );
    expect(rows[0].content).not.toContain('steal()');
  });

  test('an unknown or expired capture id is 410 and persists nothing', async ({
    request,
  }) => {
    const body = chatBody({ pageCaptureId: 'no-such-capture' });
    const res = await request.post('/api/chat', { data: body });
    expect(res.status()).toBe(410);
    const chat = await request.get(`/api/chats/${body.message.chatId}`);
    expect(chat.status()).toBe(404);
  });

  test('browserTab adds the Browser Tab prompt section; a malformed one is 400', async ({
    request,
  }) => {
    const browserTab = { url: PAGE_URL, title: 'Guide' };
    const res = await request.post('/api/chat', {
      data: chatBody({ browserTab }, 'test-prompt-echo'),
    });
    expect(res.status()).toBe(200);
    const prompt = joinResponseText(await collectSseEvents(res));
    expect(prompt).toContain('## Browser Tab');
    expect(prompt).toContain(PAGE_URL);

    const bad = await request.post('/api/chat', {
      data: chatBody({ browserTab: { url: 'not a url', title: 'x' } }),
    });
    expect(bad.status()).toBe(400);
  });
});
