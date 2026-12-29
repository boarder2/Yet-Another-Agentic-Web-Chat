'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';

export interface ActiveRun {
  chatId: string;
  messageId: string;
  startedAt: number;
  status: 'running' | 'awaiting_user';
  chatTitle?: string;
}

export interface ActiveRunsData {
  active: ActiveRun[];
  /** Legacy response field; durable chat markers leave this empty. */
  stale: string[];
  unreadCount: number;
  /** Unread monitor main chats (not counted in `unreadCount`). */
  monitorUnreadCount: number;
  awaitingAttentionCount: number;
}

export function useActiveRuns() {
  return useQuery({
    queryKey: qk.activeRuns,
    queryFn: () => apiFetch<ActiveRunsData>('/api/chat/runs/active'),
    refetchInterval: (q) =>
      (q.state.data?.active?.length ?? 0) > 0 ? 5000 : 30000,
    // Keep polling while the tab is backgrounded so the unread/attention title
    // badge stays current — that's the one moment it matters most.
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    // Always treat as stale so navigating into a view that observes this query
    // (e.g. mounting ChatBrowser when opening history) refetches immediately
    // rather than serving the global 30s-cached snapshot. In-progress and
    // unread state must reflect runs started since the last poll.
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

export function useCancelRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) =>
      apiFetch<{ success: boolean }>('/api/chat/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageId }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.activeRuns });
      qc.invalidateQueries({ queryKey: qk.chatsInfiniteRoot });
      qc.invalidateQueries({ queryKey: qk.notifications });
    },
  });
}

/** Answer a paused run's approval, which also settles its notification. */
export function useResumeRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { approvalId: string; response: unknown }) =>
      apiFetch<{ ok: true }>('/api/chat/runs/resume', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(vars),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.activeRuns });
      qc.invalidateQueries({ queryKey: qk.notifications });
    },
  });
}

// Steer state reaches the client over the run's stream, so these mutations
// have no query keys to invalidate.
export function useSteerRun() {
  return useMutation({
    mutationFn: (vars: { messageId: string; content: string }) =>
      apiFetch<{ steerId: string }>('/api/chat/steer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(vars),
      }),
  });
}

export function useRemoveSteer() {
  return useMutation({
    mutationFn: (vars: { messageId: string; steerId: string }) =>
      apiFetch<void>('/api/chat/steer', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(vars),
      }),
  });
}

export function useMarkChatSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (chatId: string) =>
      apiFetch<{ historyCount: number }>(`/api/chats/${chatId}/seen`, {
        method: 'POST',
      }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: qk.activeRuns });
      qc.invalidateQueries({ queryKey: qk.chatsInfiniteRoot });
      qc.invalidateQueries({ queryKey: qk.notifications });
      window.dispatchEvent(
        new CustomEvent('history-runs-unread-changed', {
          detail: { count: data.historyCount },
        }),
      );
    },
  });
}
