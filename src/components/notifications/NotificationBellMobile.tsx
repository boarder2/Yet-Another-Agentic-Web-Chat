'use client';

import { Popover, PopoverButton } from '@headlessui/react';
import { Bell } from 'lucide-react';
import PopoverPanel from '@/components/ui/PopoverPanel';
import SplitPill from '@/components/ui/SplitPill';
import NotificationCenterPanel, {
  useNotificationCenter,
} from './NotificationCenterPanel';

/**
 * The mobile bottom bar's bell: the same notification center as the desktop
 * sidebar's, triggered from a bar item (a button, not a destination link).
 * The panel anchors `top end` so a right-most trigger still keeps the 320px
 * panel on-screen; headless UI's shift/padding clamp it further on narrow
 * viewports.
 */
export default function NotificationBellMobile() {
  const center = useNotificationCenter();
  const { unreadCount } = center;

  return (
    <Popover className="relative flex-1 border border-transparent">
      <PopoverButton
        aria-label="Notifs notification center"
        className="flex w-full flex-col items-center space-y-1 border border-transparent text-center text-fg-muted focus-border-neutral"
      >
        <span className="relative">
          <Bell />
          {unreadCount > 0 && (
            // The bell is the bar's last item, so its badge overhangs the icon
            // by 4px instead of History's 10px: the pill's right edge stays
            // inside the item's own right edge and never widens the bar past
            // a ~375px viewport.
            <span className="absolute -top-1.5 -right-1">
              <SplitPill unread={unreadCount} size={16} />
            </span>
          )}
        </span>
        {/* The bar's columns are equal-width at phone widths, so the full
            "Notifications" label would overflow its column; the visible
            label is trimmed. The accessible name leads with it ("Notifs
            notification center") so voice-control users can activate by the
            visible label. */}
        <p className="text-xs">Notifs</p>
      </PopoverButton>
      <PopoverPanel
        anchor={{ to: 'top end', gap: 8, padding: 16 }}
        className="z-50 w-80 overflow-hidden rounded-floating border border-surface-2 bg-surface shadow-floating"
      >
        <NotificationCenterPanel center={center} />
      </PopoverPanel>
    </Popover>
  );
}
