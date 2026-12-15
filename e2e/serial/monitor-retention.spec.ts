import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { SettingsPage } from '../pages/SettingsPage';

// An instance-wide, DB-synced setting: serial project, restored after each test.
const KEY = 'retentionMonitorChecksDays';

async function openDaysField(page: Page) {
  const settings = new SettingsPage(page);
  await settings.goto();
  await settings.openSection('Retention');
  return page.getByLabel('Monitor Check Transcripts (days)', { exact: true });
}

async function storedDays(page: Page) {
  const res = await page.request.get('/api/settings');
  return ((await res.json()) as Record<string, string>)[KEY];
}

test.describe('monitor check retention setting', () => {
  test.afterEach(async ({ page }) => {
    const res = await page.request.patch('/api/settings', {
      data: { [KEY]: null },
    });
    expect(res.status()).toBe(204);
  });

  test('defaults to 7 days and persists a new value', async ({ page }) => {
    const days = await openDaysField(page);
    await expect(days).toHaveValue('7');

    await days.fill('3');
    await days.blur();
    await expect.poll(() => storedDays(page)).toBe('3');
  });

  test('saves at least one day', async ({ page }) => {
    const days = await openDaysField(page);

    await days.fill('-2');
    await days.blur();
    await expect(days).toHaveValue('1');
    await expect.poll(() => storedDays(page)).toBe('1');
  });
});
