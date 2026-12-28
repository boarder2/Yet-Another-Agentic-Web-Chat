import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures';
import { SettingsPage } from '../pages/SettingsPage';
import {
  cancelAwaitingRun,
  deleteApprovalRequests,
  postMonitor,
  seedApprovalRequest,
  seedAwaitingApproval,
  seedChat,
  seedNotifications,
  waitForMonitorCheck,
} from '../utils/seed';
import { uniq } from '../utils/helpers';

/**
 * The notifications pipeline through the real server: the master-switch gate,
 * finished runs, pending approvals (and their removal when settled or
 * cancelled), and monitor updates — plus the /api/notifications route
 * contract. Everything here mutates instance-wide state (the DB-synced
 * `notificationsEnabled` setting and the shared inbox), so it lives in the
 * serial project and restores both to their defaults afterwards.
 */

interface InboxNotification {
  id: string;
  kind: 'run_finished' | 'approval_needed' | 'monitor_update';
  title: string;
  body: string;
  chatId?: string;
  monitorId?: string;
  refId?: string;
  createdAt: number;
  read: boolean;
}

interface Inbox {
  notifications: InboxNotification[];
  unreadCount: number;
}

async function getInbox(request: APIRequestContext): Promise<Inbox> {
  const res = await request.get('/api/notifications');
  expect(res.status()).toBe(200);
  return (await res.json()) as Inbox;
}

/** Poll the inbox until `check` holds (recordings land just after a run ends). */
async function pollInbox(
  request: APIRequestContext,
  check: (notifications: InboxNotification[]) => boolean,
): Promise<void> {
  await expect
    .poll(async () => check((await getInbox(request)).notifications), {
      timeout: 15_000,
    })
    .toBe(true);
}

/** Back to defaults: the toggle row gone (off) and an empty inbox. */
async function restoreDefaults(request: APIRequestContext): Promise<void> {
  await request.delete('/api/notifications');
  await request.patch('/api/settings', {
    data: { notificationsEnabled: null },
  });
}

test.describe('notifications pipeline', () => {
  test('gate, runs, approvals, and monitor updates reach the inbox', async ({
    page,
    request,
  }) => {
    await restoreDefaults(request);

    // ── Gate: while the setting is off, a finished run records nothing. ──
    const gatedChatId = await seedChat(request, {
      content: 'notifications gate check',
    });
    // seedChat consumed the whole SSE stream, so the run has terminated;
    // confirm the terminal state persisted, then the inbox must stay clean.
    await expect
      .poll(async () => {
        const res = await request.get(`/api/chats/${gatedChatId}`);
        return (await res.json()).chat.lastRunStatus;
      })
      .toBe('completed');
    expect(
      (await getInbox(request)).notifications.some(
        (n) => n.chatId === gatedChatId,
      ),
    ).toBe(false);

    // ── Enable the toggle through the Settings UI; the sync layer persists it. ──
    const settings = new SettingsPage(page);
    await settings.goto();
    await settings.openSection('Notifications');
    const dialog = page.locator('[role="dialog"]:visible').last();
    await dialog.getByRole('switch').check();
    await expect(dialog.getByRole('switch')).toBeChecked();
    await expect
      .poll(
        async () => {
          const res = await request.get('/api/settings');
          return (await res.json()).notificationsEnabled;
        },
        { timeout: 15_000 },
      )
      .toBe('true');

    try {
      // ── A finished run lands in the inbox. ──
      const chatId = await seedChat(request, {
        content: 'notifications run finished',
      });
      await pollInbox(request, (list) =>
        list.some(
          (n) =>
            n.kind === 'run_finished' &&
            n.chatId === chatId &&
            n.body === 'Run finished' &&
            n.title.length > 0,
        ),
      );

      // ── A paused approval notifies; answering it removes the notification. ──
      const paused = await seedAwaitingApproval({
        content: 'notifications approval',
      });
      await pollInbox(request, (list) =>
        list.some(
          (n) =>
            n.kind === 'approval_needed' &&
            n.refId === paused.approvalId &&
            n.title === 'Approval needed: a question' &&
            n.chatId === paused.chatId,
        ),
      );
      const resumeRes = await request.post('/api/chat/runs/resume', {
        data: {
          approvalId: paused.approvalId,
          response: { selectedOptions: ['Red'] },
        },
      });
      expect(resumeRes.status()).toBe(200);
      await pollInbox(
        request,
        (list) => !list.some((n) => n.refId === paused.approvalId),
      );

      // ── Cancelling removes the approval notification and notifies nothing
      //    for the cancelled run (the user stopped it themselves). ──
      const cancelled = await seedAwaitingApproval({
        content: 'notifications cancel',
      });
      await pollInbox(request, (list) =>
        list.some(
          (n) =>
            n.kind === 'approval_needed' && n.refId === cancelled.approvalId,
        ),
      );
      await cancelAwaitingRun(request, {
        messageId: cancelled.messageId,
        chatId: cancelled.chatId,
      });
      // cancelAwaitingRun waits for the terminal state, so the cancel-path
      // cleanup (which runs before it) has completed.
      const afterCancel = await getInbox(request);
      expect(
        afterCancel.notifications.some((n) => n.refId === cancelled.approvalId),
      ).toBe(false);
      expect(
        afterCancel.notifications.some(
          (n) => n.chatId === cancelled.chatId && n.kind === 'run_finished',
        ),
      ).toBe(false);

      // ── A monitor check with an `update` outcome notifies, pointing at the
      //    monitor's main chat. ──
      const monitorTitle = uniq('notif-monitor');
      const { monitor } = await postMonitor(request, {
        title: monitorTitle,
        chatModel: 'test-monitor-update',
      });
      try {
        const checkRes = await request.post(
          `/api/monitors/${monitor.id}/check`,
        );
        expect(checkRes.status()).toBe(200);
        const { checkId } = (await checkRes.json()) as { checkId: string };
        const row = await waitForMonitorCheck(request, monitor.id, checkId);
        expect(row.status).toBe('update');
        await pollInbox(request, (list) =>
          list.some(
            (n) =>
              n.kind === 'monitor_update' &&
              n.monitorId === monitor.id &&
              n.chatId === monitor.chatId &&
              n.title === `${monitorTitle} posted an update`,
          ),
        );
      } finally {
        await request.delete(`/api/monitors/${monitor.id}`);
      }
    } finally {
      await restoreDefaults(request);
    }
  });

  test('the /api/notifications route contract', async ({ request }) => {
    // route-b is an approval notification: the A2 query-time filter keeps it
    // listed only while its `approval_requests` row exists and is unresolved,
    // so seed that row for real (option a) instead of fabricating the ref —
    // the real-run approval flow itself is covered by the pipeline test above.
    // The seed connection enforces FKs, so every seeded chatId needs a real
    // chat (created in the test body below).
    const seed = (chatId: string) =>
      seedNotifications([
        {
          id: 'route-a',
          kind: 'run_finished',
          title: 'A',
          body: 'Run finished',
          chatId,
        },
        {
          id: 'route-b',
          kind: 'approval_needed',
          title: 'B',
          body: 'A run is waiting for your answer.',
          refId: 'route-approval',
        },
        {
          id: 'route-c',
          kind: 'monitor_update',
          title: 'C',
          body: 'Open the monitor chat to read it.',
          read: true,
        },
      ]);

    // Re-seeding between phases needs clean primary keys: clear the inbox
    // through the public DELETE first.
    const reseed = async (chatId: string) => {
      await request.delete('/api/notifications');
      seed(chatId);
    };

    try {
      await restoreDefaults(request);
      const chatId = await seedChat(request, {
        content: 'notifications route contract chat',
      });
      seedApprovalRequest({ id: 'route-approval', chatId });
      seed(chatId);

      // GET: the inbox newest-first with the unread count.
      let body = await getInbox(request);
      expect(body.notifications.map((n) => n.id)).toEqual([
        'route-a',
        'route-b',
        'route-c',
      ]);
      expect(body.unreadCount).toBe(2);

      // POST without ids marks everything read.
      body = (await (
        await request.post('/api/notifications', { data: {} })
      ).json()) as Inbox;
      expect(body.unreadCount).toBe(0);
      expect(body.notifications.every((n) => n.read)).toBe(true);

      // POST with ids marks only those.
      await reseed(chatId);
      body = (await (
        await request.post('/api/notifications', {
          data: { ids: ['route-a'] },
        })
      ).json()) as Inbox;
      expect(body.notifications.find((n) => n.id === 'route-a')?.read).toBe(
        true,
      );
      expect(body.notifications.find((n) => n.id === 'route-b')?.read).toBe(
        false,
      );
      // route-a just got marked read; route-c was seeded read — only route-b
      // is unread.
      expect(body.unreadCount).toBe(1);

      // Non-string ids are filtered out; only the string id is marked.
      await reseed(chatId);
      body = (await (
        await request.post('/api/notifications', {
          data: { ids: [7, 'route-b', null] },
        })
      ).json()) as Inbox;
      expect(body.notifications.find((n) => n.id === 'route-b')?.read).toBe(
        true,
      );
      expect(body.notifications.find((n) => n.id === 'route-a')?.read).toBe(
        false,
      );

      // A malformed (non-array) ids value marks everything.
      await reseed(chatId);
      body = (await (
        await request.post('/api/notifications', { data: { ids: 'nope' } })
      ).json()) as Inbox;
      expect(body.unreadCount).toBe(0);

      // DELETE empties the inbox.
      const del = await request.delete('/api/notifications');
      expect(del.status()).toBe(200);
      expect((await del.json()).ok).toBe(true);
      expect((await getInbox(request)).notifications).toEqual([]);
    } finally {
      deleteApprovalRequests(['route-approval']);
      await restoreDefaults(request);
    }
  });
});
