'use client';

import { Popover, PopoverButton } from '@headlessui/react';
import { Bell } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import PopoverPanel from '@/components/ui/PopoverPanel';
import SplitPill from '@/components/ui/SplitPill';
import NotificationCenterPanel, {
  useNotificationCenter,
} from './NotificationCenterPanel';

/**
 * The desktop sidebar bell: the notification-center popover over the polled
 * inbox. Always present; the unread badge and the rows appear only when there
 * is something to show. The mobile bottom bar carries the same center via
 * NotificationBellMobile.
 */
export default function NotificationBell() {
  const center = useNotificationCenter();
  const { unreadCount } = center;

  return (
    <Popover className="relative w-full">
      <div className="relative w-full">
        <PopoverButton
          as={IconButton}
          icon={Bell}
          iconSize={24}
          label="Notification center"
          className="w-full rounded-surface py-2"
        />
        {unreadCount > 0 && (
          <span className="pointer-events-none absolute right-0.5 top-0.5">
            <SplitPill unread={unreadCount} />
          </span>
        )}
      </div>
      {/* Anchored (fixed) so the sidebar's overflow container never clips it. */}
      <PopoverPanel
        anchor={{ to: 'top start', gap: 8, padding: 16 }}
        className="z-50 w-80 overflow-hidden rounded-floating border border-surface-2 bg-surface shadow-floating"
      >
        <NotificationCenterPanel center={center} />
      </PopoverPanel>
    </Popover>
  );
}
