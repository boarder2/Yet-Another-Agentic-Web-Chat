'use client';
import { useEffect } from 'react';
import { applyTheme, readActiveTheme } from '@/lib/theme/apply';
import { applyMotion, readMotionEnabled } from '@/lib/motion';
import { subscribeLocalStorage } from '@/lib/hooks/useLocalStorage';
import { ANIMATIONS_SETTING_KEY } from '@/lib/settings/keys';

/**
 * Keeps `:root` in sync with the stored theme and motion preference.
 *
 * The render-blocking boot script in `layout.tsx` has already applied the
 * cached theme before first paint, so this only has to re-apply after
 * hydration (covering a first-ever load, a cleared cache, or a change made in
 * another tab) — it never withholds rendering.
 */
export default function ThemeController({
  children,
}: {
  children: React.ReactNode;
}) {
  useEffect(() => {
    applyTheme(readActiveTheme());

    const onStorage = () => applyTheme(readActiveTheme());
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Animations is a synced setting, so a re-sync from another device lands here.
  useEffect(() => {
    const sync = () => applyMotion(readMotionEnabled());
    sync();
    return subscribeLocalStorage(ANIMATIONS_SETTING_KEY, sync);
  }, []);

  return <>{children}</>;
}
