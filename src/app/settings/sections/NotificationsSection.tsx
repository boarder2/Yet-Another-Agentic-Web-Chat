'use client';

import SettingToggleRow from '@/components/ui/SettingToggleRow';
import { Bell } from 'lucide-react';
import SettingsSection from '../components/SettingsSection';

export default function NotificationsSection({
  notificationsEnabled,
  onToggle,
}: {
  notificationsEnabled: boolean;
  onToggle: (checked: boolean) => void;
}) {
  return (
    <SettingsSection title="Notifications">
      <div className="flex flex-col space-y-4">
        <SettingToggleRow
          icon={Bell}
          className="p-3 rounded-surface bg-surface transition-colors duration-150 hover:bg-surface-2"
          label="Enable notifications"
          description="Finished runs, scheduled runs, monitor updates, and pending approvals are collected in the notification center and shown as desktop notifications while the window is in the background. While off, YAAWC records nothing; enabling starts collecting from that point and asks the browser for permission."
          checked={notificationsEnabled}
          onChange={onToggle}
        />
      </div>
    </SettingsSection>
  );
}
