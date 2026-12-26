import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { ChatPage } from '../pages/ChatPage';
import { setPassword, signIn } from '../utils/auth';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

test.beforeEach(async ({ request, page }) => {
  await setPassword(request);
  await page.goto('/login');
  await signIn(page);
  await expect(page.locator('#message-input')).toBeVisible();
});

test('a session lost mid-use is regained in place, draft and send included', async ({
  page,
  context,
}) => {
  const input = page.locator('#message-input');
  const prompt = page.getByText('Sign in to continue');
  await input.fill('A draft that must survive');

  await context.clearCookies();
  // What returning to the tab does.
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  );
  await expect(prompt).toBeVisible();
  await signIn(page);
  await expect(prompt).toHaveCount(0);
  await expect(input).toHaveValue('A draft that must survive');

  await context.clearCookies();
  await new ChatPage(page).submit.click();
  await expect(prompt).toBeVisible();
  await signIn(page);
  await expect(prompt).toHaveCount(0);
  await expect(
    page.getByText('This is a deterministic test answer.'),
  ).toBeVisible();
  await expect(
    page.getByText('A draft that must survive').first(),
  ).toBeVisible();
});

test('uploaded images show in the composer and in the message', async ({
  page,
  request,
}) => {
  await request.patch('/api/settings', { data: { imageCapable: 'true' } });
  try {
    await page.goto('/');
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('imageCapable')))
      .toBe('true');
    await page.reload();
    await new ChatPage(page).attachInput.setInputFiles({
      name: 'dot.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expectLoadedImage(page);

    await page.locator('#message-input').fill('What is this?');
    await new ChatPage(page).submit.click();
    await expect(
      page.getByText('This is a deterministic test answer.'),
    ).toBeVisible();
    await page.reload();
    await expectLoadedImage(page);
  } finally {
    await request.patch('/api/settings', { data: { imageCapable: null } });
  }
});

const expectLoadedImage = (page: Page) =>
  expect
    .poll(() =>
      page
        .getByRole('img', { name: 'dot.png' })
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBe(1);
