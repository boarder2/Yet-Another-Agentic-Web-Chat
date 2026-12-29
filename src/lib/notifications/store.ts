/**
 * Server-side notification inbox: the `notifications` table (see
 * `src/lib/db/schema.ts`), one row per notification, newest-first display
 * capped at 50. Chat deletions cascade through the chatId FK; `approval_needed`
 * records whose approval is resolved or gone are deleted at query time, so the
 * cap counts only live rows.
 *
 * Event hooks record best-effort (never throw into run finalization); the API
 * route's read/clear operations are strict and surface failures as 500s.
 * Recording is gated by the synced `notificationsEnabled` setting: while off
 * the server records nothing.
 */

import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import db from '@/lib/db';
import { approvalRequests, chats, notifications } from '@/lib/db/schema';
import { getNotificationsEnabled } from '@/lib/settings/server';
import type { ToolKind } from '@/lib/streaming/events';
import type { NotificationInput, NotificationRecord } from './types';

const MAX_TITLE_CHARS = 120;
const MAX_BODY_CHARS = 200;

/** Newest-first display cap for the inbox. */
const INBOX_LIMIT = 50;

/** Read notifications older than this are pruned as new ones are recorded. */
const READ_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Human names for approval kinds, for the notification title. */
const TOOL_KIND_LABELS: Record<ToolKind, string> = {
  ask_user: 'a question',
  code_execution: 'code execution',
  workspace_edit: 'a workspace edit',
  workspace_create: 'a workspace file creation',
  skill_edit: 'a skill edit',
  schedule_change: 'a schedule change',
  monitor_change: 'a monitor change',
  mcp_tool: 'an MCP tool call',
  page_read: 'a page read',
};

// ── Pure helpers ────────────────────────────────────────────────────────────

function trimTo(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** Assign id/timestamps and trim text; the only path that mints a record. */
export function normalizeNotification(
  input: NotificationInput,
): NotificationRecord {
  return {
    id: crypto.randomUUID(),
    kind: input.kind,
    title: trimTo(input.title, MAX_TITLE_CHARS),
    body: trimTo(input.body, MAX_BODY_CHARS),
    chatId: input.chatId ?? null,
    monitorId: input.monitorId ?? null,
    refId: input.refId ?? null,
    createdAt: Date.now(),
    read: false,
  };
}

export function mapRunFinished(input: {
  chatTitle?: string | null;
  status: 'completed' | 'errored';
  chatId: string;
}): NotificationInput {
  return {
    kind: 'run_finished',
    title: input.chatTitle?.trim() || 'Chat',
    body: input.status === 'errored' ? 'Run failed' : 'Run finished',
    chatId: input.chatId,
  };
}

export function mapScheduledRunFinished(input: {
  scheduleLabel: string;
  status: 'success' | 'error';
  /** Null when the run failed before its chat row existed. */
  chatId: string | null;
}): NotificationInput {
  return {
    kind: 'run_finished',
    title: input.scheduleLabel,
    body:
      input.status === 'error'
        ? 'Scheduled run failed'
        : 'Scheduled run finished',
    chatId: input.chatId,
  };
}

export function mapApprovalNeeded(input: {
  approvalId: string;
  toolKind: ToolKind;
  chatId: string;
}): NotificationInput {
  return {
    kind: 'approval_needed',
    title: `Approval needed: ${TOOL_KIND_LABELS[input.toolKind] ?? 'an approval'}`,
    body: 'A run is waiting for your answer.',
    chatId: input.chatId,
    refId: input.approvalId,
  };
}

export function mapMonitorUpdate(input: {
  monitorId: string;
  monitorTitle: string;
  chatId: string;
}): NotificationInput {
  return {
    kind: 'monitor_update',
    title: `${input.monitorTitle} posted an update`,
    body: 'Open the monitor chat to read it.',
    chatId: input.chatId,
    monitorId: input.monitorId,
  };
}

// ── Strict operations (API route) ───────────────────────────────────────────

/**
 * Delete `approval_needed` rows whose approval is resolved or gone. Settled
 * approvals (answered, cancelled, interrupted, truncated away, or
 * cascade-deleted with their chat) must never keep offering themselves — and
 * since they can never be clicked, the dead rows are removed outright so they
 * cannot eat inbox slots or accumulate unprunable.
 */
function deleteDeadApprovalNotifications(): void {
  const rows = db
    .select({ id: notifications.id, refId: notifications.refId })
    .from(notifications)
    .where(eq(notifications.kind, 'approval_needed'))
    .all();
  const refIds: string[] = [];
  for (const row of rows) {
    if (row.refId !== null) refIds.push(row.refId);
  }
  const openIds = new Set<string>();
  if (refIds.length > 0) {
    const open = db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          inArray(approvalRequests.id, refIds),
          isNull(approvalRequests.resolvedAt),
        ),
      )
      .all();
    for (const a of open) openIds.add(a.id);
  }
  const deadIds = rows
    .filter((row) => row.refId === null || !openIds.has(row.refId))
    .map((row) => row.id);
  if (deadIds.length > 0) {
    db.delete(notifications).where(inArray(notifications.id, deadIds)).run();
  }
}

export function listNotifications(): NotificationRecord[] {
  deleteDeadApprovalNotifications();
  return db
    .select()
    .from(notifications)
    .orderBy(desc(notifications.createdAt))
    .limit(INBOX_LIMIT)
    .all();
}

/**
 * Delete a chat's `run_finished` and `monitor_update` rows — called when the
 * chat is opened, which is itself the act of reading them.
 */
export function clearChatNotifications(chatId: string): void {
  db.delete(notifications)
    .where(
      and(
        eq(notifications.chatId, chatId),
        inArray(notifications.kind, ['run_finished', 'monitor_update']),
      ),
    )
    .run();
}

export function markNotificationsRead(ids?: string[]): NotificationRecord[] {
  if (ids === undefined || ids.length === 0) {
    db.update(notifications).set({ read: true }).run();
  } else {
    db.update(notifications)
      .set({ read: true })
      .where(inArray(notifications.id, ids))
      .run();
  }
  return listNotifications();
}

export function clearNotifications(): void {
  db.delete(notifications).run();
}

// ── Best-effort operations (event hooks) ────────────────────────────────────

/**
 * Delete read notifications older than the retention window. Unread rows are
 * never pruned, whatever their age. Best-effort: never throws into the caller.
 */
export function pruneOldReadNotifications(): void {
  try {
    db.delete(notifications)
      .where(
        and(
          eq(notifications.read, true),
          lt(notifications.createdAt, Date.now() - READ_RETENTION_MS),
        ),
      )
      .run();
  } catch (err) {
    console.warn(
      '[notifications] failed to prune old read notifications:',
      err,
    );
  }
}

/**
 * Record a notification — but only while the `notificationsEnabled` setting
 * is on; while off nothing is recorded (the read fails closed inside the same
 * guard). Never throws: a failed record is warned about and dropped, because
 * recording rides on run finalization, resume, and cancel paths that must not
 * fail because of the inbox. Each successful record also prunes read
 * notifications past the retention window, keeping the table bounded.
 */
export function recordNotification(input: NotificationInput): void {
  try {
    if (!getNotificationsEnabled()) return;
    db.insert(notifications).values(normalizeNotification(input)).run();
    pruneOldReadNotifications();
  } catch (err) {
    console.warn('[notifications] failed to record notification:', err);
  }
}

/**
 * Record a finished live run. Looks up the chat title (a completed run may
 * have just earned its auto-title) and falls back to a generic title. Private
 * chats get the generic title instead of their user-authored one, so no
 * private-chat text persists in the cross-device inbox. Never throws.
 */
export function notifyRunFinished(
  chatId: string,
  status: 'completed' | 'errored',
): void {
  try {
    const chat = db
      .select({ title: chats.title, isPrivate: chats.isPrivate })
      .from(chats)
      .where(eq(chats.id, chatId))
      .get();
    recordNotification(
      mapRunFinished({
        chatTitle:
          chat !== undefined && chat.isPrivate !== 1 ? chat.title : null,
        status,
        chatId,
      }),
    );
  } catch (err) {
    console.warn('[notifications] failed to record run notification:', err);
  }
}
