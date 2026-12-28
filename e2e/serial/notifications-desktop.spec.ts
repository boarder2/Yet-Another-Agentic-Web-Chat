import type { Locator } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  deleteApprovalRequests,
  seedApprovalRequest,
  seedChat,
  seedNotifications,
} from '../utils/seed';

/**
 * Open the bell's popover and wait for `content` inside it. A click that
 * lands before React hydrates does nothing — the repo has hit this on the
 * sidebar buttons before (see `e2e/evidence/notifications.spec.ts`) — so
 * retry the click until the panel shows, and skip the click when the panel
 * is already open (a second click would toggle it closed).
 */
async function openBell(bell: Locator, content: Locator): Promise<void> {
  await expect(async () => {
    if (!(await content.isVisible())) {
      await bell.click();
    }
    await expect(content).toBeVisible();
  }).toPass({ timeout: 15_000 });
}

/**
 * The sidebar bell and its notification-center popover, over an inbox seeded
 * directly in the DB (there is no create API). Lives in the serial project
 * (single worker): the inbox is a single global key shared with
 * `notifications-mobile.spec.ts` and the pipeline spec, so mutual exclusion
 * is structural here. The server-side pipeline — finished runs, approvals,
 * and monitor updates landing in this inbox — and the /api/notifications
 * route contract are covered in `notifications.spec.ts` in this same
 * project. The seeded rows are shared-DB state: cleaned up through the public
 * DELETE (plus the seeded approval row) even when the assertions fail.
 */
test('badge counts unread; rows carry content, relative time, and unread dots; a row click navigates; mark-all and clear work', async ({
  page,
  request,
}) => {
  // A real chat so the row-click navigation lands somewhere renderable.
  const chatId = await seedChat(request, {
    content: 'notification row navigation target',
  });

  const now = Date.now();
  // The A2 filter keeps `approval_needed` rows only while their approval is
  // unresolved, so seed the real row (option a) — the approval-row rendering
  // (icon, body, relative time) stays covered end-to-end. The seed connection
  // enforces FKs, so every seeded chatId is the real chat above.
  seedApprovalRequest({
    id: 'ui-approval-ref',
    chatId,
    toolKind: 'workspace_edit',
  });
  seedNotifications([
    {
      id: 'ui-run-unread',
      kind: 'run_finished',
      title: 'Quantum computing basics',
      body: 'Run finished',
      chatId,
      createdAt: now - 65 * 60 * 1000,
      read: false,
    },
    {
      id: 'ui-monitor-unread',
      kind: 'monitor_update',
      title: 'AI regulation monitor posted an update',
      body: 'Open the monitor chat to read it.',
      monitorId: 'ui-monitor',
      chatId,
      createdAt: now - 20 * 60 * 1000,
      read: false,
    },
    {
      id: 'ui-approval-read',
      kind: 'approval_needed',
      title: 'Approval needed: a workspace edit',
      body: 'A run is waiting for your answer.',
      chatId,
      refId: 'ui-approval-ref',
      createdAt: now - 3 * 24 * 60 * 60 * 1000,
      read: true,
    },
  ]);

  try {
    await page.goto('/');
    const bell = page.getByRole('button', { name: 'Notification center' });
    await expect(bell).toBeVisible();

    // Two unread of the three seeded — the badge shows the count.
    const badge = bell.locator('xpath=following-sibling::span');
    await expect(badge).toContainText('2');

    const runRow = page.getByRole('button', {
      name: /Quantum computing basics/,
    });
    const monitorRow = page.getByRole('button', {
      name: /AI regulation monitor posted an update/,
    });
    const approvalRow = page.getByRole('button', {
      name: /Approval needed: a workspace edit/,
    });
    await openBell(bell, runRow);
    await expect(monitorRow).toBeVisible();
    await expect(approvalRow).toBeVisible();

    // Each row: its body and a relative timestamp ending in "ago".
    await expect(runRow).toContainText('Run finished');
    await expect(runRow).toContainText('1 hour ago');
    await expect(monitorRow).toContainText('Open the monitor chat to read it.');
    await expect(monitorRow).toContainText(/minutes? ago/);
    await expect(approvalRow).toContainText(
      'A run is waiting for your answer.',
    );
    await expect(approvalRow).toContainText(/days? ago/);

    // Only the unread rows carry the accent dot.
    await expect(runRow.locator('span.bg-accent')).toHaveCount(1);
    await expect(monitorRow.locator('span.bg-accent')).toHaveCount(1);
    await expect(approvalRow.locator('span.bg-accent')).toHaveCount(0);

    // Clicking an unread row marks it read and opens its chat.
    await runRow.click();
    await expect(page).toHaveURL(new RegExp(`/c/${chatId}$`));
    await expect(
      page
        .getByRole('button', { name: 'Notification center' })
        .locator('xpath=following-sibling::span'),
    ).toContainText('1');

    // Back home: mark all read clears the badge and the dots; Clear empties
    // the inbox to the empty state.
    await page.goto('/');
    const homeBell = page.getByRole('button', { name: 'Notification center' });
    const markAll = page.getByRole('button', { name: 'Mark all read' });
    await openBell(homeBell, markAll);
    await markAll.click();
    await expect(homeBell.locator('xpath=following-sibling::span')).toHaveCount(
      0,
    );
    await expect(
      page
        .getByRole('button', { name: /AI regulation monitor posted an update/ })
        .locator('span.bg-accent'),
    ).toHaveCount(0);
    await expect(markAll).toBeDisabled();

    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(page.getByText('No notifications')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Clear', exact: true }),
    ).toHaveCount(0);
  } finally {
    deleteApprovalRequests(['ui-approval-ref']);
    const res = await request.delete('/api/notifications');
    expect(res.ok()).toBe(true);
  }
});
