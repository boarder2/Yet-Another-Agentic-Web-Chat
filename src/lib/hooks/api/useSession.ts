'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, SIGNED_IN_EVENT, SIGNED_OUT_EVENT } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';
import type { SessionStatus } from '@/lib/auth/shared';
import { readLocalStorage } from '@/lib/hooks/useLocalStorage';
import { flushSettings, rehydrateSettings } from '@/lib/settings/persist';
import {
  applyTheme,
  CUSTOM_THEME_KEY,
  readActiveTheme,
  THEME_ID_KEY,
} from '@/lib/theme/apply';

async function fetchSession(): Promise<SessionStatus> {
  const session = await apiFetch<SessionStatus>('/api/auth/session');
  // Releases requests held by `clientFetch`, however the session came back:
  // signed in here, in another tab, or never lost at all.
  if (session.authenticated) window.dispatchEvent(new Event(SIGNED_IN_EVENT));
  return session;
}

export function useSession() {
  return useQuery({
    queryKey: qk.session,
    queryFn: fetchSession,
    refetchOnWindowFocus: 'always',
  });
}

/** Framed by the extension's sidebar, where only a partitioned cookie works. */
const isEmbedded = () => window.parent !== window;

const send = (url: string, method: string, body: object) =>
  apiFetch<void>(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

function useAuthMutation<T>(request: (vars: T) => Promise<void>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: T) => {
      await request(vars);
      await qc.cancelQueries({ queryKey: qk.session });
      const session = await fetchSession();
      if (!session.authenticated) {
        throw new Error(
          isEmbedded() && window.location.protocol === 'http:'
            ? 'The password is right, but the browser dropped the sign-in. The sidebar needs YAAWC over HTTPS.'
            : 'The password is right, but the browser dropped the sign-in. Allow cookies for YAAWC and try again.',
        );
      }
      qc.setQueryData(qk.session, session);
    },
  });
}

export const useSignIn = () =>
  useAuthMutation((vars: { password: string }) =>
    send('/api/auth/session', 'POST', { ...vars, embedded: isEmbedded() }),
  );

/** First-time setup and the forgotten-password reset. */
export const useSetPassword = () =>
  useAuthMutation((vars: { passphrase: string; password: string }) =>
    send('/api/auth/password', 'POST', { ...vars, embedded: isEmbedded() }),
  );

export const useChangePassword = () =>
  useAuthMutation((vars: { currentPassword: string; password: string }) =>
    send('/api/auth/password', 'PATCH', { ...vars, embedded: isEmbedded() }),
  );

export const useRemovePassword = () =>
  useAuthMutation((vars: { currentPassword: string }) =>
    send('/api/auth/password', 'DELETE', vars),
  );

/** Ends the session and leaves nothing of the instance but the device theme. */
export function useSignOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      // Best-effort: a save the server keeps refusing must not block this.
      await flushSettings().catch(() => {});
      await apiFetch<void>('/api/auth/session', { method: 'DELETE' });
      const theme = [THEME_ID_KEY, CUSTOM_THEME_KEY].map(
        (key) => [key, readLocalStorage(key)] as const,
      );
      // Not removeItem: that is a settings write, and would delete the
      // instance's settings.
      localStorage.clear();
      for (const [key, value] of theme) {
        if (value !== null) localStorage.setItem(key, value);
      }
      applyTheme(readActiveTheme());
      if (!isEmbedded()) {
        window.location.replace('/login');
        return;
      }
      // The shell offers its bridge port once per frame, so stay on the page.
      await qc.cancelQueries({ queryKey: qk.session });
      qc.setQueryData<SessionStatus>(
        qk.session,
        (session) => session && { ...session, authenticated: false },
      );
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
      void rehydrateSettings();
    },
  });
}
