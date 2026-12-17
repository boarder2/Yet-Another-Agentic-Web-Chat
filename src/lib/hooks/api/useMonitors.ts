'use client';

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';
import { monitorActivityKey } from '@/lib/monitors/display';
import type { ModelRef } from '@/lib/providers/resolveModels';

export type MonitorStatus = 'active' | 'paused' | 'completed';
export type CheckStatus = 'running' | 'silent' | 'update' | 'skipped' | 'error';

/** The revision-tracked settings. */
export interface MonitorSettings {
  prompt: string;
  cronExpression: string;
  timezone: string;
  status: MonitorStatus;
  /** The agent may schedule one-off checks beyond the cadence. */
  oneOffChecks: boolean;
}

export interface Monitor extends MonitorSettings {
  id: string;
  /** The main chat. */
  chatId: string;
  title: string;
  chatModel: ModelRef;
  systemModel: ModelRef | null;
  workspaceId: string | null;
  statusReason: string | null;
  revision: number;
  /** The pending one-off check, if any. */
  nextCheckAt: string | null;
  nextCheckReason: string | null;
  lastCheckAt: string | null;
  lastCheckStatus: Exclude<CheckStatus, 'running'> | null;
  lastCheckError: string | null;
  lastUpdateAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Readable cadence, or the raw cron when it has no plain reading. */
  cadence: string;
  /** The main chat has something the user hasn't seen. */
  unread: boolean;
  /** A check is in flight. */
  running: boolean;
  workspace: { id: string; name: string } | null;
}

export interface MonitorCheck {
  id: string;
  monitorId: string;
  /** The check chat; null for a skipped check. */
  chatId: string | null;
  /** False once the transcript has been purged (and for skipped checks). */
  chatExists: boolean;
  trigger: 'cron' | 'manual' | 'create' | 'once';
  status: CheckStatus;
  skipReason: string | null;
  error: string | null;
  outcomeReason: string | null;
  /** The agent never set an outcome, so the check defaulted to silent. */
  noOutcome: boolean;
  modelStats: Record<string, unknown> | null;
  filesChanged: string[] | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface MonitorRevision extends MonitorSettings {
  id: string;
  monitorId: string;
  revision: number;
  actor: 'user' | 'agent';
  source:
    | 'create'
    | 'ui'
    | 'chat_approval'
    | 'check_auto'
    | 'interactive_auto'
    | 'proposal_accept'
    | 'undo';
  reason: string | null;
  checkId: string | null;
  createdAt: string;
}

export interface MonitorProposalView {
  proposal: {
    id: string;
    monitorId: string;
    checkId: string;
    changes: Partial<MonitorSettings>;
    reason: string;
    baseRevision: number;
    status: 'pending' | 'accepted' | 'declined' | 'stale';
    createdAt: string;
    resolvedAt: string | null;
  };
  /** The changed fields as they were at the proposal's base revision, and as proposed. */
  change: { from: Partial<MonitorSettings>; to: Partial<MonitorSettings> };
  /** Readable cadences, when the cron changes. */
  cadence?: { from: string; to: string };
  /** A pending proposal is stale once this differs from its `baseRevision`. */
  currentRevision: number;
}

/** Title, models, and settings; `cron` is the cron expression. */
export interface MonitorEditInput {
  title?: string;
  prompt?: string;
  cron?: string;
  timezone?: string;
  status?: MonitorStatus;
  oneOffChecks?: boolean;
  chatModel?: ModelRef;
  systemModel?: ModelRef | null;
}

export interface CreateMonitorInput extends MonitorEditInput {
  title: string;
  prompt: string;
  cron: string;
  chatModel: ModelRef;
  workspaceId?: string | null;
  /** Run a first check right away (default true). */
  runFirstCheck?: boolean;
}

export interface StartedCheck {
  checkId: string;
  status: 'running' | 'skipped';
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

// Poll faster while a check runs, so its outcome shows up promptly.
const pollWhile = (running: boolean) => (running ? 3000 : 30000);

/**
 * Fetch monitors, refreshing the nav's unread count when one's activity moved
 * on: a finished check or an applied change may have posted to its main chat.
 */
function useFetchMonitors<T>(key: QueryKey, pick: (data: T) => Monitor[]) {
  const qc = useQueryClient();
  const activity = (data: T) => pick(data).map(monitorActivityKey).join();
  return async (url: string) => {
    const before = qc.getQueryData<T>(key);
    const data = await apiFetch<T>(url);
    if (before && activity(before) !== activity(data))
      qc.invalidateQueries({ queryKey: qk.activeRuns });
    return data;
  };
}

export function useMonitors() {
  const fetchMonitors = useFetchMonitors<{ monitors: Monitor[] }>(
    qk.monitors,
    (d) => d.monitors,
  );
  return useQuery({
    queryKey: qk.monitors,
    queryFn: () => fetchMonitors('/api/monitors'),
    select: (d) => d.monitors,
    refetchInterval: (q) =>
      pollWhile((q.state.data?.monitors ?? []).some((m) => m.running)),
    refetchOnWindowFocus: true,
  });
}

export function useMonitor(id: string | undefined) {
  const fetchMonitor = useFetchMonitors<{ monitor: Monitor }>(
    qk.monitor(id ?? ''),
    (d) => [d.monitor],
  );
  return useQuery({
    queryKey: qk.monitor(id ?? ''),
    queryFn: () => fetchMonitor(`/api/monitors/${id}`),
    select: (d) => d.monitor,
    enabled: !!id,
    refetchInterval: (q) => pollWhile(!!q.state.data?.monitor.running),
  });
}

export function useMonitorChecks(id: string | undefined) {
  return useQuery({
    queryKey: qk.monitorChecks(id ?? ''),
    queryFn: () =>
      apiFetch<{ checks: MonitorCheck[] }>(`/api/monitors/${id}/checks`),
    select: (d) => d.checks,
    enabled: !!id,
    refetchInterval: (q) =>
      pollWhile(
        (q.state.data?.checks ?? []).some((c) => c.status === 'running'),
      ),
  });
}

export function useMonitorRevisions(id: string | undefined) {
  return useQuery({
    queryKey: qk.monitorRevisions(id ?? ''),
    queryFn: () =>
      apiFetch<{ revisions: MonitorRevision[] }>(
        `/api/monitors/${id}/revisions`,
      ),
    select: (d) => d.revisions,
    enabled: !!id,
  });
}

export function useMonitorProposal(monitorId: string, proposalId: string) {
  return useQuery({
    queryKey: qk.monitorProposal(monitorId, proposalId),
    queryFn: () =>
      apiFetch<MonitorProposalView>(
        `/api/monitors/${monitorId}/proposals/${proposalId}`,
      ),
  });
}

/** Refresh one monitor (its detail, checks, revisions, proposals) and the list. */
function useInvalidateMonitor() {
  const qc = useQueryClient();
  return (id: string) => {
    qc.invalidateQueries({ queryKey: qk.monitor(id) });
    qc.invalidateQueries({ queryKey: qk.monitors });
  };
}

export function useCreateMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMonitorInput) =>
      apiFetch<{ monitor: Monitor; check: StartedCheck | null }>(
        '/api/monitors',
        json('POST', input),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.monitors });
      // The new main chat is listed in History.
      qc.invalidateQueries({ queryKey: qk.chatsRoot });
    },
  });
}

export function useUpdateMonitor() {
  const qc = useQueryClient();
  const invalidate = useInvalidateMonitor();
  return useMutation({
    mutationFn: ({
      id,
      expectedRevision,
      ...edit
    }: MonitorEditInput & { id: string; expectedRevision?: number }) =>
      apiFetch<{ monitor: Monitor }>(
        `/api/monitors/${id}`,
        json('PATCH', { ...edit, expectedRevision }),
      ),
    onSuccess: ({ monitor }, vars) => {
      invalidate(monitor.id);
      // A new title renames the main chat.
      if (vars.title !== undefined)
        qc.invalidateQueries({ queryKey: qk.chatsRoot });
    },
  });
}

export function useDeleteMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ ok: true }>(`/api/monitors/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      qc.removeQueries({ queryKey: qk.monitor(id) });
      qc.invalidateQueries({ queryKey: qk.monitors });
      qc.invalidateQueries({ queryKey: qk.chatsRoot });
      qc.invalidateQueries({ queryKey: qk.activeRuns });
    },
  });
}

/** Check now. A 409 means a check is running or the monitor is not active. */
export function useCheckMonitorNow() {
  const invalidate = useInvalidateMonitor();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<StartedCheck>(`/api/monitors/${id}/check`, { method: 'POST' }),
    // A 409 means the cached state is behind, so refresh either way.
    onSettled: (_data, _error, id) => invalidate(id),
  });
}

/** Cancel the pending one-off check. */
export function useClearNextCheck() {
  const invalidate = useInvalidateMonitor();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ monitor: Monitor }>(`/api/monitors/${id}/next-check`, {
        method: 'DELETE',
      }),
    onSettled: (_data, _error, id) => invalidate(id),
  });
}

/** Undo the latest revision. A 409 means it has been superseded. */
export function useRevertMonitorRevision() {
  const invalidate = useInvalidateMonitor();
  return useMutation({
    mutationFn: ({ id, revision }: { id: string; revision: number }) =>
      apiFetch<{ monitor: Monitor }>(
        `/api/monitors/${id}/revisions/${revision}/revert`,
        { method: 'POST' },
      ),
    onSettled: (_data, _error, { id }) => invalidate(id),
  });
}

/** Accept or decline a proposal. A 409 means it is stale or already resolved. */
export function useResolveMonitorProposal() {
  const invalidate = useInvalidateMonitor();
  return useMutation({
    mutationFn: ({
      id,
      proposalId,
      decision,
    }: {
      id: string;
      proposalId: string;
      decision: 'accept' | 'decline';
    }) =>
      apiFetch<MonitorProposalView>(
        `/api/monitors/${id}/proposals/${proposalId}`,
        json('POST', { decision }),
      ),
    // A 409 marks the proposal stale too, so refresh either way.
    onSettled: (_data, _error, { id }) => invalidate(id),
  });
}
