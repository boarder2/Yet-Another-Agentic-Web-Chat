/** Pure presentation helpers shared by the monitor UI. */

import type { BadgeTone } from '@/components/ui/Badge';
import type { ModelRefContract } from '@/lib/providers/reasoningEffort';
import { describeCronExpression } from '@/lib/scheduledTasks/presets';
import type { ModelStats } from '@/lib/streaming/events';
import type { MonitorSettingsPatch } from '@/lib/widgets/envelope';

export const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  paused: 'Paused',
  completed: 'Completed',
};

export const STATUS_TONES: Record<string, BadgeTone> = {
  active: 'success',
  paused: 'warning',
  completed: 'default',
};

export const CHECK_STATUSES: Record<
  string,
  { label: string; tone: BadgeTone }
> = {
  running: { label: 'Running', tone: 'info' },
  silent: { label: 'Silent', tone: 'default' },
  update: { label: 'Update', tone: 'accent' },
  skipped: { label: 'Skipped', tone: 'warning' },
  error: { label: 'Error', tone: 'danger' },
};

export const CHECK_TRIGGERS: Record<string, string> = {
  cron: 'Scheduled',
  manual: 'Check now',
  create: 'First check',
  once: 'One-off',
};

export const REVISION_SOURCES: Record<string, string> = {
  create: 'Created',
  ui: 'Edited',
  chat_approval: 'Approved in chat',
  check_auto: 'Applied by a check',
  interactive_auto: 'Applied in chat',
  proposal_accept: 'Proposal accepted',
  undo: 'Undone',
};

/** A monitor's main chat, or one of its check chats, at its routed URL. */
export function monitorChatHref(chatId: string, workspaceId: string | null) {
  return workspaceId
    ? `/workspaces/${workspaceId}/c/${chatId}`
    : `/c/${chatId}`;
}

/** Changes whenever a check finishes or a change applies — something may have been posted. */
export function monitorActivityKey(monitor: {
  revision: number;
  lastCheckAt: string | null;
  lastUpdateAt: string | null;
}): string {
  return `${monitor.revision}|${monitor.lastCheckAt}|${monitor.lastUpdateAt}`;
}

/** Total tokens a check spent, or null when it recorded none. */
export function checkTokens(stats: unknown): number | null {
  const perModel =
    (stats as ModelStats | null)?.version === 2
      ? (stats as Extract<ModelStats, { version: 2 }>).perModel
      : [];
  if (perModel.length === 0) return null;
  return perModel.reduce((sum, row) => sum + row.usage.total_tokens, 0);
}

const cadenceLine = (cron: string, summary = describeCronExpression(cron)) =>
  summary === cron ? cron : `${summary} (${cron})`;

export interface ChangeRow {
  label: string;
  from?: string;
  to: string;
}

const onOff = (value: boolean | undefined) =>
  value === undefined ? undefined : value ? 'On' : 'Off';

/**
 * The cadence, timezone, status, and one-off check rows of a change; a prompt
 * change is shown as a diff instead. `cadence` holds readable cadences a caller already has.
 */
export function changeRows(
  { from, to }: { from: MonitorSettingsPatch; to: MonitorSettingsPatch },
  cadence?: { from: string; to: string },
): ChangeRow[] {
  const rows: ChangeRow[] = [];
  if (to.cronExpression !== undefined)
    rows.push({
      label: 'Cadence',
      from:
        from.cronExpression && cadenceLine(from.cronExpression, cadence?.from),
      to: cadenceLine(to.cronExpression, cadence?.to),
    });
  if (to.timezone !== undefined)
    rows.push({ label: 'Timezone', from: from.timezone, to: to.timezone });
  if (to.status !== undefined)
    rows.push({
      label: 'Status',
      from: from.status && STATUS_LABELS[from.status],
      to: STATUS_LABELS[to.status] ?? to.status,
    });
  if (to.oneOffChecks !== undefined)
    rows.push({
      label: 'One-off checks',
      from: onOff(from.oneOffChecks),
      to: onOff(to.oneOffChecks)!,
    });
  return rows;
}

/** One line for a change the agent applied on its own, e.g. "Monitor paused". */
export function noticeHeadline({
  from,
  to,
}: {
  from: MonitorSettingsPatch;
  to: MonitorSettingsPatch;
}): string {
  const parts: string[] = [];
  if (to.cronExpression)
    parts.push(
      `slowed from ${describeCronExpression(from.cronExpression ?? '')} to ${describeCronExpression(to.cronExpression)}`,
    );
  if (to.status) parts.push(to.status === 'active' ? 'resumed' : to.status);
  if (to.oneOffChecks !== undefined)
    parts.push(
      `one-off checks turned ${onOff(to.oneOffChecks)!.toLowerCase()}`,
    );
  return `Monitor ${parts.join(' and ') || 'changed'}`;
}

/** Fields a revision changed from the one before it, as readable lines. */
export function revisionChanges(
  revision: MonitorSettingsPatch,
  previous: MonitorSettingsPatch | undefined,
): string[] {
  if (!previous) return [];
  return [
    ...changeRows({ from: previous, to: diff(previous, revision) }).map(
      (row) => `${row.label}: ${row.from} → ${row.to}`,
    ),
    ...(revision.prompt !== previous.prompt ? ['Prompt edited'] : []),
  ];
}

const diff = (
  a: MonitorSettingsPatch,
  b: MonitorSettingsPatch,
): MonitorSettingsPatch => ({
  ...(a.cronExpression !== b.cronExpression && {
    cronExpression: b.cronExpression,
  }),
  ...(a.timezone !== b.timezone && { timezone: b.timezone }),
  ...(a.status !== b.status && { status: b.status }),
  ...(a.oneOffChecks !== b.oneOffChecks && { oneOffChecks: b.oneOffChecks }),
});

/**
 * Whether a notice's change can still be undone: only the latest revision
 * reverts, and a revision right after it from `undo` means it already was.
 */
export function noticeState(
  revision: number,
  currentRevision: number,
  nextSource: string | undefined,
): 'latest' | 'undone' | 'superseded' {
  if (revision === currentRevision) return 'latest';
  return nextSource === 'undo' ? 'undone' : 'superseded';
}

type Ref = ModelRefContract | null;

/** The editable fields of a monitor, as its create and edit forms hold them. */
export interface MonitorDraft {
  title: string;
  prompt: string;
  cron: string;
  timezone: string;
  oneOffChecks: boolean;
  chatModel: Ref;
  systemModel: Ref;
}

const sameRef = (a: Ref, b: Ref) => JSON.stringify(a) === JSON.stringify(b);

/** Only the fields `draft` changes from `saved`, as a PATCH body. */
export function draftChanges(
  saved: MonitorDraft,
  draft: MonitorDraft,
): Partial<MonitorDraft> {
  return {
    ...(draft.title.trim() !== saved.title && { title: draft.title.trim() }),
    ...(draft.prompt !== saved.prompt && { prompt: draft.prompt }),
    ...(draft.cron.trim() !== saved.cron && { cron: draft.cron.trim() }),
    ...(draft.timezone.trim() !== saved.timezone && {
      timezone: draft.timezone.trim(),
    }),
    ...(draft.oneOffChecks !== saved.oneOffChecks && {
      oneOffChecks: draft.oneOffChecks,
    }),
    ...(!sameRef(draft.chatModel, saved.chatModel) && {
      chatModel: draft.chatModel,
    }),
    ...(!sameRef(draft.systemModel, saved.systemModel) && {
      systemModel: draft.systemModel,
    }),
  };
}

/** What deleting a monitor (or its main chat) takes with it. */
export const MONITOR_DELETION_NOTE =
  'This deletes the monitor with its main chat, every check transcript, and its storage.';
