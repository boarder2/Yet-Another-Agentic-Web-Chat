import { test, expect } from '../fixtures';
import {
  deleteApprovalRequests,
  seedApprovalRequest,
  seedChat,
  seedNotifications,
} from '../utils/seed';
import { badgeOf, getInbox, openBell } from '../utils/notifications';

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
test('badge counts unread; rows carry content, relative time, and unread dots; a row click opens the chat and clears its rows; its approval returns on leaving; mark-all and clear work', async ({
  page,
  request,
}) => {
  // A real chat so the row-click navigation lands somewhere renderable.
  const chatId = await seedChat(request, {
    content: 'notification row navigation target',
  });
  const otherChatId = await seedChat(request, {
    content: 'notification from another chat',
  });

  const now = Date.now();
  // The server keeps `approval_needed` rows only while their approval is
  // unresolved, so seed the real row (option a) — the approval-row rendering
  // (icon, body, relative time) stays covered end-to-end. The seed connection
  // enforces FKs, so every seeded chatId is a real chat above.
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
    {
      id: 'ui-other-unread',
      kind: 'run_finished',
      title: 'Another chat entirely',
      body: 'Run finished',
      chatId: otherChatId,
      createdAt: now - 4 * 24 * 60 * 60 * 1000,
      read: false,
    },
  ]);

  try {
    await page.goto('/');
    // Three unread of the four seeded — the badge shows the count.
    const badge = badgeOf(page);
    await expect(badge).toHaveText('3');

    const runRow = page.getByRole('button', {
      name: /Quantum computing basics/,
    });
    const monitorRow = page.getByRole('button', {
      name: /AI regulation monitor posted an update/,
    });
    const approvalRow = page.getByRole('button', {
      name: /Approval needed: a workspace edit/,
    });
    const otherRow = page.getByRole('button', {
      name: /Another chat entirely/,
    });
    await openBell(page, runRow);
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

    // Clicking a row opens its chat. The bell leaves out the open chat at
    // once, its unanswered approval included; other chats' rows stay.
    await runRow.click();
    await expect(page).toHaveURL(new RegExp(`/c/${chatId}$`));
    await expect(badge).toHaveText('1');
    await openBell(page, otherRow);
    await expect(runRow).toHaveCount(0);
    await expect(monitorRow).toHaveCount(0);
    await expect(approvalRow).toHaveCount(0);

    // Opening cleared the chat's finished-run and monitor rows from the inbox
    // itself; the approval still waits there.
    await expect
      .poll(async () =>
        (await getInbox(request)).notifications.map((n) => n.id),
      )
      .toEqual(['ui-approval-read', 'ui-other-unread']);

    // Leaving the chat brings the approval back, and only that.
    await page.goto('/');
    await openBell(page, approvalRow);
    await expect(otherRow).toBeVisible();
    await expect(runRow).toHaveCount(0);
    await expect(monitorRow).toHaveCount(0);

    // Mark all read clears the badge and the dots; Clear empties the inbox to
    // the empty state.
    const markAll = page.getByRole('button', { name: 'Mark all read' });
    await expect(badge).toHaveText('1');
    await markAll.click();
    await expect(badge).toHaveCount(0);
    await expect(otherRow.locator('span.bg-accent')).toHaveCount(0);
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
