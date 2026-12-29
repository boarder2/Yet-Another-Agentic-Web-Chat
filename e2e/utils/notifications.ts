import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from '@playwright/test';

export interface InboxNotification {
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

export interface Inbox {
  notifications: InboxNotification[];
  unreadCount: number;
}

export async function getInbox(request: APIRequestContext): Promise<Inbox> {
  const res = await request.get('/api/notifications');
  expect(res.status()).toBe(200);
  return (await res.json()) as Inbox;
}

/** Back to defaults: the toggle row gone (off) and an empty inbox. */
export async function restoreNotificationDefaults(
  request: APIRequestContext,
): Promise<void> {
  await request.delete('/api/notifications');
  await request.patch('/api/settings', {
    data: { notificationsEnabled: null },
  });
}

export const bellOf = (page: Page): Locator =>
  page.getByRole('button', { name: 'Notification center' });

/** The desktop bell's unread badge; absent at zero unread. */
export const badgeOf = (page: Page): Locator =>
  bellOf(page).locator('xpath=following-sibling::span');

/**
 * Open the bell's popover and wait for `content` inside it. A click that
 * lands before React hydrates does nothing, so retry the click until the panel
 * shows, and skip the click when the panel is already open (a second click
 * would toggle it closed).
 */
export async function openBell(page: Page, content: Locator): Promise<void> {
  await expect(async () => {
    if (!(await content.isVisible())) await bellOf(page).click();
    await expect(content).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

/**
 * Make this page poll the inbox now instead of at its 30s interval, the way
 * returning to the tab does, and wait for a response that satisfies `ready`.
 * The event goes to `window` only, where TanStack Query listens; ChatWindow's
 * own `document` listener does not hear it. Repeated because a poll already in
 * flight absorbs the request.
 */
export async function pollNow(
  page: Page,
  ready: (inbox: Inbox) => boolean,
): Promise<void> {
  await expect(async () => {
    const polled = page.waitForResponse(
      async (r) =>
        r.url().endsWith('/api/notifications') &&
        r.request().method() === 'GET' &&
        ready((await r.json()) as Inbox),
      { timeout: 2_000 },
    );
    await page.evaluate(() =>
      window.dispatchEvent(new Event('visibilitychange')),
    );
    await polled;
  }).toPass({ timeout: 15_000 });
}
