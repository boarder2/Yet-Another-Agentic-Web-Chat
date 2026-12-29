/**
 * Client-side desktop notifications: a pure fire/no-fire decision, a thin
 * `new Notification` wrapper, and the device-local mark of what was handled.
 *
 * The mark's key is deliberately NOT in `MIGRATED_SETTING_KEYS`: what this
 * browser has already shown is device-local state (like the theme), not an
 * instance-wide setting.
 */

import {
  readLocalStorage,
  writeLocalStorage,
} from '@/lib/hooks/useLocalStorage';
import type { NotificationRecord } from './types';

export const NOTIFIED_UP_TO_KEY = 'notificationsNotifiedUpTo';

/**
 * The `createdAt` of the newest notification this browser has handled; only
 * newer ones may fire. A mark, not a list of ids: older rows can enter the
 * capped inbox for the first time when newer ones are deleted.
 */
export function loadNotifiedUpTo(): number {
  return Number(readLocalStorage(NOTIFIED_UP_TO_KEY)) || 0;
}

export function saveNotifiedUpTo(createdAt: number): void {
  writeLocalStorage(NOTIFIED_UP_TO_KEY, String(createdAt));
}

/**
 * Fire only when the user enabled notifications, the browser granted
 * permission, and no YAAWC page in this browser is focused — a focused page
 * already shows the result or its bell.
 */
export function shouldFireBrowserNotification(input: {
  enabled: boolean;
  permission: NotificationPermission;
  focused: boolean;
}): boolean {
  return input.enabled && input.permission === 'granted' && !input.focused;
}

/** Where a notification row (or its desktop click) takes the user. */
export function notificationTargetPath(
  notification: Pick<NotificationRecord, 'chatId'>,
): string {
  return notification.chatId ? `/c/${notification.chatId}` : '/automations';
}

/**
 * OS handles this page fired, keyed by tag: a newer popup replaces the older
 * one's entry, so closing the older row can never close its replacement.
 */
const firedHandles = new Map<string, { id: string; shown: Notification }>();

/**
 * Show one desktop notification. `onActivate` runs when the user clicks it —
 * the caller owns focus, mark-read, and navigation. The tag groups by chat so
 * a newer one replaces the stale OS notification instead of stacking; without
 * a chat, notifications are unrelated and each stands alone. The constructor
 * is guarded: some platforms throw even when the global exists (Android
 * Chrome), and the bridge has no error boundary to absorb a throw.
 */
export function fireBrowserNotification(
  notification: Pick<NotificationRecord, 'id' | 'title' | 'body' | 'chatId'>,
  onActivate: () => void,
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  const tag = notification.chatId ?? notification.id;
  let shown: Notification;
  try {
    shown = new Notification(notification.title, {
      body: notification.body,
      tag,
    });
  } catch (err) {
    console.warn('[notifications] failed to show desktop notification:', err);
    return;
  }
  shown.onclick = onActivate;
  firedHandles.set(tag, { id: notification.id, shown });
}

/**
 * Close OS notifications whose inbox rows are read or gone (cleared, or
 * cascaded away with the chat) and drop them from the registry so they are not
 * closed again on a later poll.
 */
export function closeAbsentBrowserNotifications(
  unreadIds: ReadonlySet<string>,
): void {
  for (const [tag, { id, shown }] of firedHandles) {
    if (unreadIds.has(id)) continue;
    shown.close();
    firedHandles.delete(tag);
  }
}
