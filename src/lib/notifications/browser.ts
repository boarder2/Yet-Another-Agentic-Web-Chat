/**
 * Client-side desktop notifications: a pure fire/no-fire decision, a thin
 * `new Notification` wrapper, and device-local dedupe of already-seen ids.
 *
 * The seen-ids key is deliberately NOT in `MIGRATED_SETTING_KEYS`: which
 * notifications this browser has already shown is device-local state (like
 * the theme), not an instance-wide setting. Writes go through
 * `writeLocalStorage` so same-tab subscribers stay consistent.
 */

import {
  readLocalStorage,
  writeLocalStorage,
} from '@/lib/hooks/useLocalStorage';
import type { NotificationRecord } from './types';

export const SEEN_NOTIFICATION_IDS_KEY = 'notificationsSeenIds';

/** Cap on the seen-ids array; far above the 50-record inbox cap. */
const MAX_SEEN_IDS = 200;

export function loadSeenNotificationIds(): string[] {
  try {
    const raw = readLocalStorage(SEEN_NOTIFICATION_IDS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return [];
  }
}

export function saveSeenNotificationIds(ids: string[]): void {
  writeLocalStorage(
    SEEN_NOTIFICATION_IDS_KEY,
    JSON.stringify(ids.slice(-MAX_SEEN_IDS)),
  );
}

/**
 * Fire only when the user enabled notifications, the browser granted
 * permission, and this window is not focused — a focused window already shows
 * the result in the app.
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
 * Show one desktop notification. `onActivate` runs when the user clicks it —
 * the caller owns focus, mark-read, and navigation. The constructor is
 * guarded: some platforms throw even when the global exists (Android Chrome),
 * and the bridge has no error boundary to absorb a throw.
 */
export function fireBrowserNotification(
  notification: Pick<NotificationRecord, 'title' | 'body'>,
  onActivate: () => void,
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  let shown: Notification;
  try {
    shown = new Notification(notification.title, {
      body: notification.body,
    });
  } catch (err) {
    console.warn('[notifications] failed to show desktop notification:', err);
    return;
  }
  shown.onclick = onActivate;
}
