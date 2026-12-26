import { test, expect } from '../fixtures';
import { SettingsPage } from '../pages/SettingsPage';
import {
  PASSPHRASE,
  PASSWORD,
  isSignedIn,
  readSettings,
  removePassword,
  setPassword,
  signIn,
} from '../utils/auth';
import { seedWorkspace } from '../utils/seed';

test.describe('without a password', () => {
  test.beforeEach(({ request }) => removePassword(request));

  test('Settings → Security sets one, for whoever knows the passphrase', async ({
    page,
    request,
  }) => {
    const settings = new SettingsPage(page);
    await settings.goto();
    await settings.openSection('Security');
    const passphrase = page.getByLabel('Encryption passphrase');
    await passphrase.fill('not the passphrase');
    await page.getByLabel('New password').fill(PASSWORD);
    const submit = page.getByRole('button', { name: 'Set password' });
    await submit.click();
    await expect(page.getByText('Wrong passphrase')).toBeVisible();
    expect(await isSignedIn(request)).toBe(true); // Still open to anyone.

    await passphrase.fill(PASSPHRASE);
    await submit.click();
    await expect(page.getByLabel('Current password')).toBeVisible();
    expect(await isSignedIn(page.request)).toBe(true);
    expect(await isSignedIn(request)).toBe(false);
  });

  test('the home page says so until dismissed, on every device', async ({
    page,
    request,
    browser,
  }) => {
    const notice = page.getByText(
      'Anyone who can reach this server can use it.',
    );
    const workspaceId = await seedWorkspace(request);
    for (const path of [`/workspaces/${workspaceId}/c/new`, '/embed/chat']) {
      await page.goto(path, { waitUntil: 'networkidle' });
      await expect(page.locator('#message-input')).toBeVisible();
      await expect(notice).toHaveCount(0);
    }

    await page.goto('/');
    await expect(notice).toBeVisible();
    await page.getByRole('button', { name: 'Set a password' }).click();
    await expect(page.getByLabel('Encryption passphrase')).toBeVisible();
    await new SettingsPage(page).close();

    try {
      await page.getByRole('button', { name: 'Dismiss' }).click();
      await expect(notice).toHaveCount(0);
      await expect
        .poll(async () => (await readSettings(request)).passwordNoticeDismissed)
        .toBe('true');

      const otherDevice = await browser.newPage();
      await otherDevice.goto('/', { waitUntil: 'networkidle' });
      await expect(otherDevice.locator('#message-input')).toBeVisible();
      await expect(
        otherDevice.getByText('Anyone who can reach this server can use it.'),
      ).toHaveCount(0);
      await otherDevice.close();
    } finally {
      await request.patch('/api/settings', {
        data: { passwordNoticeDismissed: null },
      });
    }
  });
});

test.describe('with a password', () => {
  test.beforeEach(async ({ request, page }) => {
    await setPassword(request);
    await page.goto('/login');
    await signIn(page);
    await expect(page.locator('#message-input')).toBeVisible();
  });

  test('changing it ends other sessions; turning it off opens the app', async ({
    page,
    request,
    playwright,
    baseURL,
  }) => {
    const settings = new SettingsPage(page);
    await settings.goto();
    await settings.openSection('Security');
    const current = page.getByLabel('Current password');
    const change = page.getByRole('button', { name: 'Change password' });
    await current.fill('not the password');
    await page.getByLabel('New password').fill('another password');
    await change.click();
    await expect(page.getByText('Wrong password')).toBeVisible();
    expect(await isSignedIn(request)).toBe(true);

    await current.fill(PASSWORD);
    await change.click();
    await expect(
      page.getByText('Password changed. Other devices are signed out.'),
    ).toBeVisible();
    expect(await isSignedIn(request)).toBe(false);
    expect(await isSignedIn(page.request)).toBe(true);

    await page.getByRole('button', { name: 'Turn off password' }).click();
    const dialog = page.getByRole('dialog', { name: 'Turn off password' });
    await dialog.getByLabel('Current password').fill('another password');
    await dialog.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect(page.getByLabel('Encryption passphrase')).toBeVisible();
    const anonymous = await playwright.request.newContext({ baseURL });
    expect(await isSignedIn(anonymous)).toBe(true);
    await anonymous.dispose();
  });

  test('signing out clears this browser, not the instance settings', async ({
    page,
    request,
    context,
  }) => {
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('chatModel')))
      .toBe('test-direct');
    await request.patch('/api/settings', {
      data: { 'personalization.about': 'I keep bees.' },
    });
    const otherTab = await context.newPage();
    await otherTab.goto('/');
    await expect
      .poll(() =>
        otherTab.evaluate(() => localStorage.getItem('personalization.about')),
      )
      .toBe('I keep bees.');

    const settings = new SettingsPage(page);
    await settings.goto();
    await settings.openSection('Security');
    const before = await readSettings(request);
    expect(before.autoSuggestions).not.toBe('false');
    try {
      await page.evaluate(() => {
        localStorage.setItem('appTheme', 'nord');
        localStorage.setItem('leftBehind', 'yes');
        // A settings write still waiting for its debounced save.
        localStorage.setItem('autoSuggestions', 'false');
      });
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL('**/login');
      await expect(page.getByLabel('Password', { exact: true })).toBeVisible();

      const saved = { ...before, autoSuggestions: 'false' };
      expect(await readSettings(request)).toEqual(saved);
      expect(await isSignedIn(page.request)).toBe(false);
      expect(
        await page.evaluate(() => ({
          theme: localStorage.getItem('appTheme'),
          about: localStorage.getItem('personalization.about'),
          leftBehind: localStorage.getItem('leftBehind'),
        })),
      ).toEqual({ theme: 'nord', about: null, leftBehind: null });

      // The other tab lost its cache too, and must not save that loss.
      await expect(otherTab.getByText('Sign in to continue')).toBeVisible();
      await signIn(otherTab);
      await expect
        .poll(() =>
          otherTab.evaluate(() =>
            localStorage.getItem('personalization.about'),
          ),
        )
        .toBe('I keep bees.');
      await otherTab.close({ runBeforeUnload: true });
      expect(await readSettings(request)).toMatchObject(saved);
    } finally {
      await request.patch('/api/settings', {
        data: {
          'personalization.about': null,
          autoSuggestions: before.autoSuggestions ?? null,
        },
      });
    }
  });
});
