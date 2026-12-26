import { expect, type Page } from '@playwright/test';

// Stands in for the extension's sidebar shell: frames the embed on the app's
// own origin (allowed only in test mode) and drives the bridge from the page.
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

export async function openEmbed(page: Page, src = '/embed/chat', origin = '') {
  // A page the server really sent: browsers do not let one from anywhere else,
  // such as a mocked route, frame a loopback address over plain HTTP.
  await page.goto(`${origin}/api/auth/session`);
  await page.setContent(parentHtml(src));
  await waitForMessage(page, 'ready');
  return page.frameLocator('#embed');
}

export const received = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __bridge: { received: Msg[] } }).__bridge
        .received,
  );

export async function waitForMessage(page: Page, type: string): Promise<Msg> {
  await expect
    .poll(async () => (await received(page)).some((m) => m.type === type), {
      timeout: 15_000,
    })
    .toBe(true);
  return (await received(page)).find((m) => m.type === type)!;
}

export const send = (page: Page, message: Record<string, unknown>) =>
  page.evaluate(
    (m) =>
      (
        window as unknown as { __bridge: { send(m: unknown): void } }
      ).__bridge.send(m),
    { v: 1, ...message },
  );
