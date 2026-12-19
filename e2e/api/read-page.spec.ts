import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures/api';
import { uid, baseURL } from '../utils/helpers';
import {
  collectSseEvents,
  joinResponseText,
  streamChatUntil,
} from '../utils/sse';

const TAB = { url: 'https://intranet.example.com/report', title: 'Q3 report' };

/** Start a page-tool turn and stop once it pauses at `page_read`. */
async function awaitPageRead(
  model = 'test-read-page',
  extra: Record<string, unknown> = {},
) {
  const chatId = uid();
  const messageId = uid();
  const events = await streamChatUntil(
    baseURL(),
    {
      message: { messageId, chatId, content: 'What does this page say?' },
      focusMode: 'chat',
      files: [],
      chatModel: { provider: 'test', name: model },
      systemModel: { provider: 'test', name: model },
      selectedSystemPromptIds: [],
      browserTab: TAB,
      ...extra,
    },
    (evts) => evts.some((e) => e.type === 'page_read_pending'),
  );
  const pending = events.find((e) => e.type === 'page_read_pending');
  expect(pending).toBeTruthy();
  return {
    chatId,
    messageId,
    data: pending!.data as Record<string, unknown>,
  };
}

async function resumeAndFinish(
  request: APIRequestContext,
  run: { chatId: string; messageId: string; data: Record<string, unknown> },
  response: Record<string, unknown>,
) {
  const res = await request.post('/api/chat/runs/resume', {
    data: { approvalId: run.data.approvalId, response },
  });
  expect(res.status()).toBe(200);
  const events = await collectSseEvents(
    await request.get(`/api/chat/runs/${run.messageId}/stream`),
  );
  const chat = await (await request.get(`/api/chats/${run.chatId}`)).json();
  return { text: joinResponseText(events), chat };
}

test.describe('read_page approval round trip', () => {
  test('pauses at page_read with the bound tab and reason', async ({
    request,
  }) => {
    const run = await awaitPageRead();
    expect(run.data).toMatchObject({
      url: TAB.url,
      title: TAB.title,
      reason: 'To answer about the page.',
    });

    const pending = (
      await (
        await request.get(`/api/approvals/pending?chatId=${run.chatId}`)
      ).json()
    ).pending;
    expect(pending).toEqual([
      expect.objectContaining({
        approvalId: run.data.approvalId,
        toolKind: 'page_read',
      }),
    ]);

    await resumeAndFinish(request, run, { denied: 'cleanup' });
  });

  test('a capture resumes the run into an answer with the page as a source', async ({
    request,
  }) => {
    const run = await awaitPageRead();
    const capture = await (
      await request.post('/api/page-captures', {
        data: {
          ...TAB,
          capturedAt: Date.now(),
          selection: 'Revenue grew 12% quarter over quarter.',
        },
      })
    ).json();

    const { text, chat } = await resumeAndFinish(request, run, {
      pageCaptureId: capture.id,
    });
    expect(text).toContain('Revenue grew 12% quarter over quarter.');
    expect(chat.chat.lastRunStatus).toBe('completed');

    const assistant = (
      chat.messages as Array<{ role: string; metadata: string }>
    ).find((m) => m.role === 'assistant')!;
    const sources = JSON.parse(assistant.metadata).sources as Array<{
      metadata: { url: string };
    }>;
    expect(sources.map((s) => s.metadata.url)).toContain(TAB.url);
  });

  test('a refusal is a normal tool result, not an error', async ({
    request,
  }) => {
    const run = await awaitPageRead();
    const { text, chat } = await resumeAndFinish(request, run, {
      denied: 'This site is on your denylist.',
    });
    expect(text).toContain(
      "The user's browser declined to share the page: This site is on your denylist.",
    );
    expect(chat.chat.lastRunStatus).toBe('completed');
    const pending = (
      await (
        await request.get(`/api/approvals/pending?chatId=${run.chatId}`)
      ).json()
    ).pending;
    expect(pending).toEqual([]);
  });
});

// The smallest valid PNG: a 1×1 transparent pixel.
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const uploadScreenshot = async (request: APIRequestContext) =>
  (
    await request.post('/api/page-captures', {
      data: {
        ...TAB,
        capturedAt: Date.now(),
        screenshot: PIXEL,
        cropped: false,
      },
    })
  ).json();

test.describe('screenshot_page approval round trip', () => {
  test('a screenshot resumes the run and reaches the model as an image', async ({
    request,
  }) => {
    const run = await awaitPageRead('test-screenshot-page', {
      imageCapable: true,
    });
    expect(run.data).toMatchObject({
      url: TAB.url,
      title: TAB.title,
      reason: 'To see the page.',
      mode: 'viewport',
    });

    const capture = await uploadScreenshot(request);
    const { text, chat } = await resumeAndFinish(request, run, {
      pageCaptureId: capture.id,
    });
    expect(text).toContain(`Screenshot of ${TAB.title} (${TAB.url})`);
    expect(text).toContain('Image received: yes');
    expect(chat.chat.lastRunStatus).toBe('completed');
  });

  test('a screenshot cannot be attached to a message', async ({ request }) => {
    const capture = await uploadScreenshot(request);
    const res = await request.post('/api/chat', {
      data: {
        message: { messageId: uid(), chatId: uid(), content: 'Look' },
        focusMode: 'chat',
        files: [],
        chatModel: { provider: 'test', name: 'test-direct' },
        selectedSystemPromptIds: [],
        pageCaptureId: capture.id,
      },
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toBe(
      'A screenshot cannot be attached to a message.',
    );
  });
});
