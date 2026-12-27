import { test, expect } from '../fixtures';
import { uniq } from '../utils/helpers';
import { composerPopover } from '../utils/composerPopover';
import {
  oneOffCheckTime,
  postMonitor,
  readMonitor,
  waitForMonitorCheck,
} from '../utils/seed';
import type { APIRequestContext } from '@playwright/test';

const UPDATE_TEXT = 'Deterministic monitor update: something new happened.';

/** A monitor whose first check has finished. */
async function checkedMonitor(
  request: APIRequestContext,
  chatModel: string,
  prompt?: string,
  oneOffChecks?: boolean,
) {
  const created = await postMonitor(request, {
    chatModel,
    prompt,
    oneOffChecks,
    runFirstCheck: true,
  });
  await waitForMonitorCheck(
    request,
    created.monitor.id,
    created.check!.checkId,
  );
  return created.monitor;
}

test.describe('monitors', () => {
  test('the automations tab bar reaches the Monitors page', async ({
    page,
  }) => {
    await page.goto('/automations');
    const tablist = page.getByRole('tablist');
    const monitorsTab = tablist.getByRole('tab', { name: 'Monitors' });
    await monitorsTab.click();
    await expect(page).toHaveURL('/automations/monitors');
    await expect(
      page.getByRole('heading', { name: 'Monitors', exact: true }),
    ).toBeVisible();
  });

  test('a monitor created in the UI posts its first check and badges Automations', async ({
    page,
  }) => {
    const title = uniq('Launch watch');
    await page.goto('/automations/monitors');
    await page.getByRole('button', { name: 'New monitor' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Title').fill(title);
    await dialog.getByLabel('Prompt').fill('Tell me when the launch moves.');
    // The composer's test-direct makes Test the active, expanded provider.
    const chatModel = dialog.locator('button:has(svg.lucide-cpu)').first();
    await chatModel.click();
    const picker = composerPopover(page, 'Select Chat Model');
    await picker
      .locator('span.font-medium', { hasText: 'Test (monitor update)' })
      .click();
    await expect(picker).toBeHidden();
    await expect(chatModel).toContainText('Test (monitor update)');
    await expect(dialog.getByText('Run the first check now')).toBeVisible();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toBeHidden();

    const row = page.locator('[data-monitor-id]', { hasText: title });
    await expect(row.getByText(/posted an update/)).toBeVisible({
      timeout: 20_000,
    });
    await expect(row.getByLabel('Unread')).toBeVisible();
    // The nav badge polls; a reload reads the fresh count. The badge lives
    // on the Automations sidebar entry.
    await page.reload();
    await expect(page.locator('a[href="/automations"]').first()).toHaveText(
      /\d+/,
    );
    // The Monitors tab in the automations tab bar carries the same count.
    await expect(page.getByRole('tab', { name: /^Monitors/ })).toContainText(
      /\d+/,
    );

    await row.getByText(title).click();
    await expect(page.getByText(UPDATE_TEXT)).toBeVisible();
    await expect(page.locator('[data-monitor-bar]')).toContainText('Active');

    await page.goto('/automations/monitors');
    await row.getByRole('button', { name: 'Delete monitor' }).click();
    await expect(page.getByRole('dialog')).toContainText(
      'every check transcript, and its storage',
    );
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(row).toHaveCount(0);
  });

  test('a proposed change is accepted from the main chat', async ({
    page,
    request,
  }) => {
    // Re-timing a never-firing cadence is not a reduction, so it is proposed.
    const monitor = await checkedMonitor(
      request,
      'test-monitor-change',
      'Watch the launch.\nSCRIPT:0 4 29 2 *|||',
    );
    await page.goto(`/c/${monitor.chatId}`);
    const card = page.locator('[data-monitor-proposal]');
    await expect(card).toContainText('Proposed monitor change');
    await expect(card).toContainText('0 4 29 2 *');

    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(card.getByText('Accepted')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Accept' })).toHaveCount(0);
    expect(readMonitor(monitor.id)).toMatchObject({
      cronExpression: '0 4 29 2 *',
    });
  });

  test('an automatic change is undone from its notice', async ({
    page,
    request,
  }) => {
    // Pausing only slows a monitor down, so a check applies it on its own.
    const monitor = await checkedMonitor(
      request,
      'test-monitor-change',
      'Watch the launch.\nSCRIPT:||paused|',
    );
    await page.goto(`/c/${monitor.chatId}`);
    const bar = page.locator('[data-monitor-bar]');
    const notice = page.locator('[data-monitor-notice]');
    await expect(notice).toContainText('Monitor paused');
    await expect(bar).toContainText('Paused');
    await expect(bar.getByRole('button', { name: 'Check now' })).toBeDisabled();

    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(notice.getByText('Undone')).toBeVisible();
    await expect(bar).toContainText('Active');
    await expect(bar.getByRole('button', { name: 'Check now' })).toBeEnabled();
    expect(readMonitor(monitor.id).status).toBe('active');
  });

  test('a scheduled one-off check shows in the bar until cancelled', async ({
    page,
    request,
  }) => {
    const monitor = await checkedMonitor(
      request,
      'test-monitor-schedule',
      `Report each final score.\nSCHEDULE:${oneOffCheckTime()}`,
      true,
    );
    await page.goto(`/c/${monitor.chatId}`);
    const next = page.locator('[data-monitor-next-check]');
    await expect(next).toContainText(
      /One-off check in (1 hour|\d+ minutes|2 hours): Scripted schedule\./,
    );

    await next.getByRole('button', { name: 'Cancel one-off check' }).click();
    await expect(next).toHaveCount(0);

    await page
      .locator('[data-monitor-bar]')
      .getByRole('button', { name: 'Edit' })
      .click();
    const dialog = page.getByRole('dialog');
    const toggle = dialog.getByRole('switch', {
      name: 'Agent-scheduled one-off checks',
    });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await page
      .locator('[data-monitor-bar]')
      .getByRole('button', { name: 'Edit' })
      .click();
    await expect(dialog.getByText('One-off checks: On → Off')).toBeVisible();
  });

  test('the check log opens a read-only check transcript', async ({
    page,
    request,
  }) => {
    const monitor = await checkedMonitor(request, 'test-monitor-update');
    await page.goto(`/c/${monitor.chatId}`);
    await page.getByRole('link', { name: 'Check log' }).click();
    await expect(page).toHaveURL(`/automations/monitors/${monitor.id}/checks`);

    const row = page.locator('[data-check-id]');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Update');
    await expect(row).toContainText('First check');
    await row.click();

    const banner = page.locator('[data-check-transcript-banner]');
    await expect(banner).toContainText('read-only');
    await expect(page.locator('#message-input')).toHaveCount(0);
    await expect(page.getByText(UPDATE_TEXT)).toBeVisible();

    await banner.getByRole('link', { name: 'Open monitor chat' }).click();
    await expect(page).toHaveURL(`/c/${monitor.chatId}`);
    await expect(page.locator('#message-input')).toBeVisible();
  });

  test('the main chat edits monitor storage', async ({ page, request }) => {
    const { monitor } = await postMonitor(request);
    await page.goto(`/c/${monitor.chatId}`);
    await expect(page.getByText('No updates yet')).toBeVisible();
    await page
      .locator('[data-monitor-bar]')
      .getByRole('button', { name: 'Files' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Monitor storage' });
    await dialog.getByRole('button', { name: 'New file' }).click();
    await dialog.getByRole('textbox', { name: 'Note name' }).fill('state.md');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await dialog.getByText('state.md').click();
    await dialog.getByRole('button', { name: 'Edit' }).click();
    await dialog.locator('.cm-content').click();
    await page.keyboard.type('Last seen: T-minus 3 days');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByRole('button', { name: 'Edit' })).toBeVisible();

    const files = `/api/chats/${monitor.chatId}/files`;
    const [file] = (await (await request.get(files)).json()).files;
    const read = await request.get(`${files}/${file.id}`);
    expect((await read.json()).content).toBe('Last seen: T-minus 3 days');
  });
});
