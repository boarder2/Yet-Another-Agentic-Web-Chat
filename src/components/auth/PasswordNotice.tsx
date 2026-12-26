'use client';

import { X } from 'lucide-react';
import { useSettingsModal } from '@/components/settings/SettingsModalProvider';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { useSession } from '@/lib/hooks/api/useSession';
import { useLocalStorageBoolean } from '@/lib/hooks/useLocalStorage';

/** Tells the operator that the instance is open, until they act or dismiss it. */
export default function PasswordNotice() {
  const { data: session } = useSession();
  const { openSettings } = useSettingsModal();
  const [dismissed, setDismissed] = useLocalStorageBoolean(
    'passwordNoticeDismissed',
    false,
  );

  if (dismissed || session?.passwordSet !== false) return null;

  return (
    <div className="flex items-center gap-2 rounded-control border border-surface-2 bg-surface py-1 pl-3 pr-1 text-xs text-fg-muted">
      <span>Anyone who can reach this server can use it.</span>
      <Button size="sm" onClick={() => openSettings('security')}>
        Set a password
      </Button>
      <IconButton icon={X} label="Dismiss" onClick={() => setDismissed(true)} />
    </div>
  );
}
