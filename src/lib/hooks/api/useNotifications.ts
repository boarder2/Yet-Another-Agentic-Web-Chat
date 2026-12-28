'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';
import type { NotificationRecord } from '@/lib/notifications/types';

export interface NotificationsData {
  /** Newest first. */
  notifications: NotificationRecord[];
  unreadCount: number;
}

export function useNotifications() {
  return useQuery({
    queryKey: qk.notifications,
    queryFn: () => apiFetch<NotificationsData>('/api/notifications'),
    refetchInterval: 30_000,
    // Keep polling while the tab is backgrounded: a finished background run
    // or monitor update should reach the bell (and the desktop) promptly.
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/** Mark notifications read; omit ids (or pass none) to mark everything read. */
export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids?: string[]) =>
      apiFetch<NotificationsData>('/api/notifications', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(ids && ids.length > 0 ? { ids } : {}),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.notifications });
    },
  });
}

export function useClearNotifications() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<{ ok: true }>('/api/notifications', { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.notifications });
    },
  });
}
