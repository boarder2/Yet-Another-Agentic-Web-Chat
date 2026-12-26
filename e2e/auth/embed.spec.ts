import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  INSECURE_HOST,
  PASSWORD,
  isSignedIn,
  setPassword,
  signIn,
} from '../utils/auth';
import {
  openEmbed,
  received,
  send,
  waitForMessage,
} from '../utils/embedParent';
import { seedWorkspace } from '../utils/seed';

// The real shell is another site, where a SameSite=Lax cookie is not sent.
// localhost and 127.0.0.1 are two sites to a browser, on the same server.
const openCrossSite = async (
  page: Page,
  baseURL: string,
  path = '/embed/chat',
) => {
  // `frame-ancestors` admits only the app and the extension.
  await page.route('**/embed/chat*', async (route) => {
    const response = await route.fetch();
    const headers = response.headers();
    delete headers['content-security-policy'];
    await route.fulfill({ response, headers });
  });
  return openEmbed(
    page,
    `${baseURL}${path}`,
    baseURL.replace('localhost', '127.0.0.1'),
  );
};

const START = {
  type: 'start',
  capture: {
    url: 'https://example.com/guide',
    title: 'Install guide',
    capturedAt: Date.now(),
    html: '<html><body><p>Run the installer.</p></body></html>',
  },
};

/** The shell offers its port once, so an answer to it proves it survived. */
async function expectWorkingBridge(page: Page) {
  const frame = page.frameLocator('#embed');
  await send(page, { ...START, autoSend: false });
  await expect(
    frame.locator('form').getByTestId('page-capture-chip'),
  ).toContainText('Install guide');
  expect((await received(page)).filter((m) => m.type === 'ready')).toHaveLength(
    1,
  );
}

async function openSecurity(page: Page) {
  const frame = page.frameLocator('#embed');
  await frame.getByTitle('Select Prompts').click();
  await frame.getByTitle('Manage persona prompts').click();
  await frame.getByRole('tab', { name: 'Security' }).click();
}

test.beforeEach(({ request }) => setPassword(request));

test('answers the shell before sign-in, then delivers the start it held', async ({
  page,
  baseURL,
}) => {
  const chatRequest = page.waitForRequest(
    (r) => r.url().endsWith('/api/chat') && r.method() === 'POST',
  );

  const frame = await openCrossSite(page, baseURL!); // Waits for `ready`.
  await expect(frame.getByText('Sign in to continue')).toBeVisible();
  await send(page, { ...START, prompt: 'Summarize this page', autoSend: true });
  await signIn(frame);

  const body = (await chatRequest).postDataJSON();
  expect(body.message.content).toBe('Summarize this page');
  expect(body.pageCaptureId).toEqual(expect.any(String));
  await expect(frame.getByTestId('page-capture-chip').first()).toContainText(
    'Install guide',
  );
  await expect(frame.getByText('Sign in to continue')).toHaveCount(0);
  expect((await received(page)).filter((m) => m.type === 'ready')).toHaveLength(
    1,
  );
});

test('a page read answered after the session was lost still reaches the agent', async ({
  page,
  baseURL,
  request,
  context,
}) => {
  const workspaceId = await seedWorkspace(request, {
    modelOverride: {
      chatProvider: 'test',
      chatModel: 'test-read-page',
      systemProvider: 'test',
      systemModel: 'test-direct',
    },
  });
  const frame = await openCrossSite(
    page,
    baseURL!,
    `/embed/chat?workspace=${workspaceId}`,
  );
  await signIn(frame);
  const { url, title } = START.capture;
  await send(page, { type: 'tabContext', url, title, readable: true });
  await frame.locator('#message-input').fill('What does this page say?');
  await frame.locator('button[type="submit"]').click();
  const { approvalId } = await waitForMessage(page, 'requestPageRead');

  await context.clearCookies();
  await send(page, {
    type: 'pageRead',
    approvalId,
    result: { capture: START.capture },
  });
  await expect(frame.getByText('Sign in to continue')).toBeVisible();
  await signIn(frame);
  await expect(frame.getByText('Run the installer.').first()).toBeVisible({
    timeout: 15_000,
  });
});

test('changing the password in the sidebar keeps it signed in', async ({
  page,
  baseURL,
  request,
}) => {
  const frame = await openCrossSite(page, baseURL!);
  await signIn(frame);
  await openSecurity(page);
  await frame.getByLabel('Current password').fill(PASSWORD);
  await frame.getByLabel('New password').fill('another password');
  await frame.getByRole('button', { name: 'Change password' }).click();

  await expect(
    frame.getByText('Password changed. Other devices are signed out.'),
  ).toBeVisible();
  expect(await isSignedIn(request)).toBe(false);
  await frame.getByLabel('Close').click();
  await expectWorkingBridge(page);
});

test('signing out in the sidebar asks for the password again in place', async ({
  page,
  baseURL,
}) => {
  const frame = await openCrossSite(page, baseURL!);
  await signIn(frame);
  await openSecurity(page);
  await frame.getByRole('button', { name: 'Sign out' }).click();

  await expect(frame.getByText('Sign in to continue')).toBeVisible();
  const embed = page.frame({ url: '**/embed/chat' });
  expect(embed?.url()).toBe(`${baseURL}/embed/chat`);
  expect(
    await embed!.evaluate(async () => (await fetch('/api/settings')).status),
  ).toBe(401);

  await signIn(frame);
  await expect(frame.getByText('Sign in to continue')).toHaveCount(0);
  await expectWorkingBridge(page);
});

test('over plain HTTP the sidebar says it needs HTTPS', async ({
  page,
  baseURL,
}) => {
  const insecure = baseURL!.replace('localhost', INSECURE_HOST);
  const frame = await openEmbed(page, '/embed/chat', insecure);
  await signIn(frame);
  await expect(
    frame.getByText('The sidebar needs YAAWC over HTTPS.'),
  ).toBeVisible();
});
