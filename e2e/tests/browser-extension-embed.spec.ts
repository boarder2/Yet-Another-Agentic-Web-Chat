import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { seedWorkspace } from '../utils/seed';

// Stands in for the extension's sidebar shell: frames the embed on the app's
// own origin (allowed only in test mode) and drives the bridge from the page.
const PARENT = '/__e2e/embed-parent';

const parentHtml = (
  src: string,
) => `<!doctype html><html><body style="margin:0">
<iframe id="embed" src="${src}" style="width:440px;height:860px;border:0"></iframe>
<script>
  const received = [];
  let port = null;
  window.__bridge = { received, send: (m) => port.postMessage(m) };
  const frame = document.getElementById('embed');
  // The embed may not listen yet when the frame loads: retry the handshake.
  const timer = setInterval(() => {
    if (port) return clearInterval(timer);
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => {
      port = port || channel.port1;
      if (port === channel.port1) received.push(e.data);
    };
    frame.contentWindow.postMessage({ v: 1, type: 'hello', private: false }, '*', [channel.port2]);
  }, 200);
</script></body></html>`;

type Msg = { type: string; [key: string]: unknown };

async function openEmbed(page: Page, src = '/embed/chat') {
  await page.route(`**${PARENT}`, (route) =>
    route.fulfill({ contentType: 'text/html', body: parentHtml(src) }),
  );
  await page.goto(PARENT);
  await waitForMessage(page, 'ready');
  return page.frameLocator('#embed');
}

const received = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __bridge: { received: Msg[] } }).__bridge
        .received,
  );

async function waitForMessage(page: Page, type: string): Promise<Msg> {
  await expect
    .poll(async () => (await received(page)).some((m) => m.type === type), {
      timeout: 15_000,
    })
    .toBe(true);
  return (await received(page)).find((m) => m.type === type)!;
}

const send = (page: Page, message: Record<string, unknown>) =>
  page.evaluate(
    (m) =>
      (
        window as unknown as { __bridge: { send(m: unknown): void } }
      ).__bridge.send(m),
    { v: 1, ...message },
  );

const TAB = { url: 'https://example.com/guide', title: 'Install guide' };

test.describe('browser extension embed', () => {
  test('embed responses may only be framed by the app or the extension', async ({
    request,
  }) => {
    const res = await request.get('/embed/chat');
    expect(res.headers()['content-security-policy']).toBe(
      "frame-ancestors 'self' moz-extension:",
    );
  });

  test('handshake, then a start with a capture auto-sends with tab context', async ({
    page,
  }) => {
    const frame = await openEmbed(page);
    expect(await waitForMessage(page, 'ready')).toMatchObject({ chatId: null });
    // No app chrome inside the embed.
    await expect(frame.getByRole('link', { name: 'History' })).toHaveCount(0);

    await send(page, { type: 'tabContext', ...TAB, readable: true });
    const chatRequest = page.waitForRequest(
      (r) => r.url().endsWith('/api/chat') && r.method() === 'POST',
    );
    await send(page, {
      type: 'start',
      prompt: 'Summarize this page',
      capture: {
        ...TAB,
        capturedAt: Date.now(),
        html: '<html><body><h1>Install guide</h1><p>Run the installer.</p></body></html>',
      },
      autoSend: true,
    });

    const body = (await chatRequest).postDataJSON();
    expect(body.browserTab).toEqual(TAB);
    expect(body.pageCaptureId).toEqual(expect.any(String));
    expect(body.message.content).toBe('Summarize this page');

    const chip = frame.getByTestId('page-capture-chip');
    await expect(chip).toContainText('Install guide');
    await expect(chip).toContainText('example.com');

    const changed = await waitForMessage(page, 'chatChanged');
    expect(changed.chatId).toBe(body.message.chatId);
    await expect(frame.locator('#message-input')).toBeVisible();
    await expect
      .poll(async () =>
        (await received(page)).filter((m) => m.type === 'runState').at(-1),
      )
      .toMatchObject({ live: false });
  });

  test('a start without autoSend attaches the capture to the composer', async ({
    page,
  }) => {
    const frame = await openEmbed(page);
    await send(page, {
      type: 'start',
      capture: {
        ...TAB,
        capturedAt: Date.now(),
        selection: 'Run the installer.',
      },
      autoSend: false,
    });
    const chip = frame.locator('form').getByTestId('page-capture-chip');
    await expect(chip).toContainText('Install guide');
    await chip.getByRole('button', { name: 'Remove attached page' }).click();
    await expect(chip).toHaveCount(0);
  });

  test('an auto-send start while a run is live sends with its capture once the run ends', async ({
    page,
    request,
  }) => {
    const workspaceId = await seedWorkspace(request, {
      modelOverride: {
        chatProvider: 'test',
        chatModel: 'test-slow',
        systemProvider: 'test',
        systemModel: 'test-direct',
      },
    });
    const frame = await openEmbed(page, `/embed/chat?workspace=${workspaceId}`);
    const chatBodies: {
      message: { content: string };
      pageCaptureId?: string;
    }[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/chat') && r.method() === 'POST') {
        chatBodies.push(r.postDataJSON());
      }
    });
    await frame.locator('#message-input').fill('Answer slowly');
    await frame.locator('button[type="submit"]').click();
    await expect
      .poll(async () =>
        (await received(page)).filter((m) => m.type === 'runState').at(-1),
      )
      .toMatchObject({ live: true });

    await send(page, {
      type: 'start',
      prompt: 'Summarize this page',
      capture: {
        ...TAB,
        capturedAt: Date.now(),
        html: '<html><body><p>Run the installer.</p></body></html>',
      },
      autoSend: true,
    });
    await expect(frame.getByText('Still answering.')).toBeVisible();
    expect(chatBodies).toHaveLength(1);

    await expect.poll(() => chatBodies.length, { timeout: 30_000 }).toBe(2);
    expect(chatBodies[1].message.content).toBe('Summarize this page');
    expect(chatBodies[1].pageCaptureId).toEqual(expect.any(String));
    // The shell never sees the run end between the two turns, so a hidden
    // tab's frame survives until the held start has sent.
    await expect
      .poll(async () =>
        (await received(page))
          .filter((m) => m.type === 'runState')
          .map((m) => m.live)
          .filter((live, i, all) => live !== all[i - 1]),
      )
      .toEqual([true, false]);
  });

  test('an agent page read is requested from the shell and its answer completes the run', async ({
    page,
    request,
  }) => {
    const workspaceId = await seedWorkspace(request, {
      modelOverride: {
        chatProvider: 'test',
        chatModel: 'test-read-page',
        systemProvider: 'test',
        systemModel: 'test-direct',
      },
    });
    const frame = await openEmbed(page, `/embed/chat?workspace=${workspaceId}`);
    await send(page, { type: 'tabContext', ...TAB, readable: true });

    await frame.locator('#message-input').fill('What does this page say?');
    await frame.locator('button[type="submit"]').click();

    const requested = await waitForMessage(page, 'requestPageRead');
    expect(requested.reason).toBe('To answer about the page.');
    await expect(
      frame.getByText('Waiting for permission in the browser sidebar'),
    ).toBeVisible();

    await send(page, {
      type: 'pageRead',
      approvalId: requested.approvalId,
      result: {
        capture: {
          ...TAB,
          capturedAt: Date.now(),
          selection: 'Run the installer twice.',
        },
      },
    });

    await expect(
      frame.getByText('Run the installer twice.').first(),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(frame.getByText('Read the browser page:')).toBeVisible();
    // Requested once, even though the run re-attached after the resume.
    expect(
      (await received(page)).filter((m) => m.type === 'requestPageRead'),
    ).toHaveLength(1);
  });

  test('an agent screenshot is requested with its mode and completes the run', async ({
    page,
    request,
  }) => {
    const workspaceId = await seedWorkspace(request, {
      modelOverride: {
        chatProvider: 'test',
        chatModel: 'test-screenshot-page',
        systemProvider: 'test',
        systemModel: 'test-direct',
        imageCapable: true,
      },
    });
    const frame = await openEmbed(page, `/embed/chat?workspace=${workspaceId}`);
    await send(page, { type: 'tabContext', ...TAB, readable: true });

    await frame.locator('#message-input').fill('How does this page look?');
    await frame.locator('button[type="submit"]').click();

    const requested = await waitForMessage(page, 'requestPageRead');
    expect(requested).toMatchObject({
      reason: 'To see the page.',
      mode: 'viewport',
    });

    await send(page, {
      type: 'pageRead',
      approvalId: requested.approvalId,
      result: {
        capture: {
          ...TAB,
          capturedAt: Date.now(),
          screenshot:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
          cropped: false,
        },
      },
    });

    await expect(frame.getByText('Image received: yes')).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      frame.getByText('Took a screenshot of the browser page:'),
    ).toBeVisible();
  });
});
