'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLocalStorageBoolean } from '@/lib/hooks/useLocalStorage';
import {
  useMarkNotificationsRead,
  useNotifications,
} from '@/lib/hooks/api/useNotifications';
import {
  fireBrowserNotification,
  loadSeenNotificationIds,
  notificationTargetPath,
  saveSeenNotificationIds,
  shouldFireBrowserNotification,
} from '@/lib/notifications/browser';

/**
 * Headless bridge between the polled inbox and desktop notifications. Every
 * polled id is marked seen on this device; only ids this device has not seen
 * fire a desktop notification, and only when the toggle is on, the browser
 * granted permission, and this window is unfocused. The first poll after page
 * load adopts the existing inbox without firing, so a reload never bursts.
 */
export default function NotificationsBridge() {
  const { data } = useNotifications();
  const [enabled] = useLocalStorageBoolean('notificationsEnabled', false);
  const adoptedInbox = useRef(false);
  const router = useRouter();
  // `mutate` is a stable useCallback (react-query keeps it bound to one
  // observer), so the fire effect's dependency set stays stable.
  const { mutate: markNotificationsRead } = useMarkNotificationsRead();

  useEffect(() => {
    if (!data) return;
    const seen = new Set(loadSeenNotificationIds());
    const fresh = data.notifications.filter((n) => !seen.has(n.id));

    if (!adoptedInbox.current) {
      adoptedInbox.current = true;
      saveSeenNotificationIds(data.notifications.map((n) => n.id));
      return;
    }

    if (
      fresh.length > 0 &&
      shouldFireBrowserNotification({
        enabled,
        permission:
          typeof Notification !== 'undefined'
            ? Notification.permission
            : 'denied',
        focused: document.hasFocus(),
      })
    ) {
      for (const notification of fresh) {
        // Parity with an in-app row click: focus, mark read, navigate. The
        // Notification outlives this component; the router and the mutation
        // stay functional after unmount (both are app-level).
        fireBrowserNotification(notification, () => {
          window.focus();
          if (!notification.read) markNotificationsRead([notification.id]);
          router.push(notificationTargetPath(notification));
        });
      }
    }
    saveSeenNotificationIds(data.notifications.map((n) => n.id));
  }, [data, enabled, router, markNotificationsRead]);

  return null;
}
