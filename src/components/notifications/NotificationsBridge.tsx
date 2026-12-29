'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLocalStorageBoolean } from '@/lib/hooks/useLocalStorage';
import {
  useMarkNotificationsRead,
  useNotifications,
} from '@/lib/hooks/api/useNotifications';
import {
  closeAbsentBrowserNotifications,
  fireBrowserNotification,
  loadNotifiedUpTo,
  notificationTargetPath,
  saveNotifiedUpTo,
  shouldFireBrowserNotification,
} from '@/lib/notifications/browser';
import { queryPresence } from '@/lib/notifications/presence';

/**
 * Headless bridge between the polled inbox and desktop notifications. Unread
 * rows newer than this device's mark fire, provided the toggle is on, the
 * browser granted permission, no YAAWC page in this browser is focused, and
 * none is showing the row's chat. The first poll after page load only advances
 * the mark, so a reload never bursts.
 */
export default function NotificationsBridge() {
  const { data } = useNotifications();
  const [enabled] = useLocalStorageBoolean('notificationsEnabled', false);
  // Null until the first poll. Also kept here because the browser may refuse
  // the stored copy (full storage), and every poll would then fire again.
  const notifiedUpTo = useRef<number | null>(null);
  const unreadIds = useRef<ReadonlySet<string>>(new Set());
  const router = useRouter();
  // `mutate` is a stable useCallback (react-query keeps it bound to one
  // observer), so the fire effect's dependency set stays stable.
  const { mutate: markNotificationsRead } = useMarkNotificationsRead();

  useEffect(() => {
    if (!data) return;
    const unread = data.notifications.filter((n) => !n.read);
    unreadIds.current = new Set(unread.map((n) => n.id));
    closeAbsentBrowserNotifications(unreadIds.current);

    const newest = data.notifications[0]?.createdAt ?? 0;
    const mark = Math.max(notifiedUpTo.current ?? newest, loadNotifiedUpTo());
    const fresh = unread.filter((n) => n.createdAt > mark);
    // Advanced before the wait below, so another tab polling meanwhile does not
    // fire the same rows.
    notifiedUpTo.current = Math.max(mark, newest);
    saveNotifiedUpTo(notifiedUpTo.current);

    const canFire = (focused: boolean) =>
      shouldFireBrowserNotification({
        enabled,
        permission:
          typeof Notification !== 'undefined'
            ? Notification.permission
            : 'denied',
        focused,
      });
    if (fresh.length === 0 || !canFire(document.hasFocus())) return;

    void queryPresence().then((pages) => {
      if (!canFire(pages.some((p) => p.focused))) return;
      // Oldest first, so a chat's newest notification is the one left showing.
      for (const notification of fresh.reverse()) {
        if (!unreadIds.current.has(notification.id)) continue;
        if (pages.some((p) => p.visibleChatId === notification.chatId))
          continue;
        // Parity with an in-app row click: focus, mark read, navigate. The
        // Notification outlives this component; the router and the mutation
        // stay functional after unmount (both are app-level).
        fireBrowserNotification(notification, () => {
          window.focus();
          markNotificationsRead([notification.id]);
          router.push(notificationTargetPath(notification));
        });
      }
    });
  }, [data, enabled, router, markNotificationsRead]);

  return null;
}
