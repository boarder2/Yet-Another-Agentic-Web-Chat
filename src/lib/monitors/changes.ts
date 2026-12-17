import type { monitors } from '@/lib/db/schema';
import type { ModelRef } from '@/lib/providers/resolveModels';
import {
  isCronExpressionValid,
  isTimezoneValid,
} from '@/lib/scheduledTasks/validation';
import { isCadenceReduction } from './cadence';

export type MonitorStatus = (typeof monitors.$inferSelect)['status'];

/** The revision-tracked monitor settings. */
export interface MonitorSettings {
  prompt: string;
  cronExpression: string;
  timezone: string;
  status: MonitorStatus;
  /** The agent may schedule one-off checks beyond the cadence. */
  oneOffChecks: boolean;
}

export type MonitorChanges = Partial<MonitorSettings>;

/** What a `monitor_change` approval asks the user to accept, by `op`. */
export type MonitorChangeApprovalPayload =
  | {
      op: 'change';
      monitorId: string;
      title: string;
      reason: string;
      change: { from: MonitorChanges; to: MonitorChanges };
      /** Readable cadences, when the cron changes. */
      cadence?: { from: string; to: string };
      createdAt: number;
    }
  | {
      op: 'create';
      title: string;
      prompt: string;
      cronExpression: string;
      timezone: string;
      oneOffChecks: boolean;
      /** Readable cadence. */
      cadence: string;
      chatModel: ModelRef;
      systemModel: ModelRef | null;
      workspaceId: string | null;
      createdAt: number;
    };

/** First validation problem in `changes`, or null. */
export function monitorChangeError(changes: MonitorChanges): string | null {
  if (changes.prompt !== undefined && !changes.prompt.trim())
    return 'Prompt must not be empty.';
  if (
    changes.cronExpression !== undefined &&
    !isCronExpressionValid(changes.cronExpression)
  )
    return `Invalid cron expression: ${changes.cronExpression}`;
  if (changes.timezone !== undefined && !isTimezoneValid(changes.timezone))
    return `Invalid timezone: ${changes.timezone}`;
  return null;
}

/** `changes` without the fields that already hold their requested value. */
export function effectiveChanges(
  current: MonitorSettings,
  changes: MonitorChanges,
): MonitorChanges {
  return Object.fromEntries(
    Object.entries(changes).filter(
      ([key, value]) =>
        value !== undefined && value !== current[key as keyof MonitorSettings],
    ),
  );
}

/**
 * How an agent-requested change may apply. `reducing` (pause/complete, turning
 * one-off checks off, and/or a strictly less frequent cadence in the same
 * timezone) applies with a notice; anything else, including a mix, needs the
 * user. `unchanged` means nothing would change.
 */
export function classifyMonitorChange(
  current: MonitorSettings,
  changes: MonitorChanges,
  now: Date,
): 'unchanged' | 'reducing' | 'non_reducing' {
  const diff = effectiveChanges(current, changes);
  if (Object.keys(diff).length === 0) return 'unchanged';
  if (diff.prompt !== undefined || diff.timezone !== undefined)
    return 'non_reducing';
  if (diff.status === 'active' || diff.oneOffChecks) return 'non_reducing';
  if (
    diff.cronExpression !== undefined &&
    !isCadenceReduction(
      { cron: current.cronExpression, tz: current.timezone },
      { cron: diff.cronExpression, tz: current.timezone },
      now,
    ).ok
  )
    return 'non_reducing';
  return 'reducing';
}
