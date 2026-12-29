'use client';

import { usePathname, useRouter } from 'next/navigation';
import { type UseMutationResult } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import {
  CircleCheck,
  Radar,
  ShieldAlert,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import {
  type NotificationsData,
  useClearNotifications,
  useMarkNotificationsRead,
  useNotifications,
} from '@/lib/hooks/api/useNotifications';
import { notificationTargetPath } from '@/lib/notifications/browser';
import type {
  NotificationKind,
  NotificationRecord,
} from '@/lib/notifications/types';
import { cn, formatTimeDifference } from '@/lib/utils';
import { openChatId } from '@/lib/utils/openChatId';

const KIND_ICONS: Record<NotificationKind, LucideIcon> = {
  run_finished: CircleCheck,
  approval_needed: ShieldAlert,
  monitor_update: Radar,
};

/**
 * The polled inbox, less the open chat's rows, plus its mutations — the
 * notification center's shared state. The mutations act on the whole inbox.
 */
export interface NotificationCenter {
  /** Newest first. */
  notifications: NotificationRecord[];
  unreadCount: number;
  markRead: UseMutationResult<
    NotificationsData,
    Error,
    string[] | undefined,
    unknown
  >;
  clear: UseMutationResult<{ ok: true }, Error, void, unknown>;
  openNotification: (notification: NotificationRecord) => void;
}

export function useNotificationCenter(): NotificationCenter {
  const router = useRouter();
  const { data } = useNotifications();
  const markRead = useMarkNotificationsRead();
  const clear = useClearNotifications();

  const currentChatId = openChatId(usePathname());
  const notifications = (data?.notifications ?? []).filter(
    (n) => n.chatId !== currentChatId,
  );
  const unreadCount = notifications.filter((n) => !n.read).length;

  const openNotification = (notification: NotificationRecord) => {
    if (!notification.read) markRead.mutate([notification.id]);
    router.push(notificationTargetPath(notification));
  };

  return { notifications, unreadCount, markRead, clear, openNotification };
}

/**
 * The notification-center panel body, shared by the desktop sidebar bell and
 * the mobile bottom-bar bell. Renders the rows (or the empty state) and the
 * Mark-all-read/Clear footer; the popover chrome lives with each trigger.
 */
export default function NotificationCenterPanel({
  center,
}: {
  center: NotificationCenter;
}) {
  const { notifications, unreadCount, markRead, clear, openNotification } =
    center;

  return (
    <>
      {notifications.length === 0 ? (
        <p className="px-4 py-6 text-center text-xs text-fg-muted">
          No notifications
        </p>
      ) : (
        <div className="max-h-96 overflow-y-auto p-1.5">
          {notifications.map((notification) => {
            const Icon = KIND_ICONS[notification.kind];
            return (
              <button
                key={notification.id}
                type="button"
                onClick={() => openNotification(notification)}
                className="flex w-full items-start gap-2.5 rounded-surface border border-transparent px-2.5 py-2 text-left transition-colors duration-150 hover:bg-surface-2 focus-border-neutral"
              >
                <Icon
                  size={15}
                  className={cn(
                    'mt-0.5 shrink-0',
                    notification.read ? 'text-fg-subtle' : 'text-accent',
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-fg">
                      {notification.title}
                    </span>
                    {!notification.read && (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-pill bg-accent" />
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-fg-muted">
                    {notification.body}
                  </span>
                  <span className="mt-0.5 block text-2xs text-fg-subtle">
                    {formatTimeDifference(
                      new Date(),
                      new Date(notification.createdAt),
                    )}{' '}
                    ago
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {notifications.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-t border-surface-2 px-2.5 py-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={unreadCount === 0 || markRead.isPending}
            onClick={() => markRead.mutate()}
          >
            Mark all read
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={Trash2}
            disabled={clear.isPending}
            onClick={() => clear.mutate()}
          >
            Clear
          </Button>
        </div>
      )}
    </>
  );
}
