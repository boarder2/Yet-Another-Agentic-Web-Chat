'use client';

import { ShieldAlert } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useState, useSyncExternalStore } from 'react';
import { useSession } from '@/lib/hooks/api/useSession';
import {
  isSettingsHydrated,
  subscribeSettingsHydrated,
} from '@/lib/settings/persist';

/**
 * App-wide gate on the session endpoint's `encryptionConfigured` flag. Wraps the
 * entire app (see `layout.tsx`) so nothing — chat, settings, sidebar — renders
 * until a `SECURITY.ENCRYPTION_PASSPHRASE` is set in config.toml or an
 * `ENCRYPTION_PASSPHRASE` env var. The passphrase itself is never sent to the
 * client; only this boolean is.
 *
 * Once the app is shown it stays mounted: a refetch must not cost the user's
 * draft, or the embed the bridge port it is only offered once.
 */
export default function EncryptionGate({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session, isLoading } = useSession();
  const [shown, setShown] = useState(false);
  const blocked = session?.encryptionConfigured === false;
  // Components read the settings cache as they mount, so load it first. Signed
  // out, that has to wait until the page is there to sign in on; the embed waits
  // on its own, since the extension's shell expects an answer sooner.
  const hydrated = useSyncExternalStore(
    subscribeSettingsHydrated,
    isSettingsHydrated,
    () => false,
  );
  const embedded = usePathname().startsWith('/embed/');
  const ready =
    !isLoading && (hydrated || embedded || session?.authenticated === false);

  if (!shown && ready && !blocked) setShown(true);
  if (shown) return <>{children}</>;

  if (blocked) {
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-bg p-6">
        <div className="w-full max-w-md space-y-4 rounded-surface border border-danger bg-surface p-6 text-center shadow-resting">
          <ShieldAlert className="mx-auto text-danger" size={32} />
          <h1 className="text-lg font-semibold text-fg">
            Encryption not configured
          </h1>
          <p className="text-sm text-fg-muted">
            YAAWC encrypts stored API keys and MCP credentials at rest and
            requires a passphrase to do so. Add one to{' '}
            <code className="font-mono">config.toml</code>, or set the{' '}
            <code className="font-mono">ENCRYPTION_PASSPHRASE</code> environment
            variable, then restart the server to continue.
          </p>
          <pre className="overflow-x-auto rounded-control bg-surface-2 p-3 text-left font-mono text-xs text-fg">
            {'[SECURITY]\nENCRYPTION_PASSPHRASE = "your-passphrase-here"'}
          </pre>
          <p className="text-xs text-fg-subtle">or</p>
          <pre className="overflow-x-auto rounded-control bg-surface-2 p-3 text-left font-mono text-xs text-fg">
            {'ENCRYPTION_PASSPHRASE=your-passphrase-here'}
          </pre>
        </div>
      </div>
    );
  }

  // Avoid flashing the block screen while the initial fetch is in flight.
  return null;
}
