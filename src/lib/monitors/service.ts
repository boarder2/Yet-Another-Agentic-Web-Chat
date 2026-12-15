/**
 * Every monitor write — UI edits, accepted proposals and approvals, agent
 * auto-applies, undo — goes through here, so each applied change validates,
 * bumps the revision with a snapshot, and reschedules the same way.
 * Callers own request/response shapes and map the typed errors below.
 */

import db from '@/lib/db';
import {
  chats,
  monitorChecks,
  monitorProposals,
  monitorRevisions,
  monitors,
  workspaceFiles,
  workspaces,
} from '@/lib/db/schema';
import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import { deleteChatWithOrphanCleanup } from '@/lib/retention/deleteChat';
import type { ModelRef } from '@/lib/providers/resolveModels';
import { describeCronExpression } from '@/lib/scheduledTasks/presets';
import type { FileScope } from '@/lib/workspaces/types';
import {
  effectiveChanges,
  monitorChangeError,
  type MonitorChanges,
} from './changes';
import { registerMonitor, unregisterMonitor } from './scheduler';
import { compareMonitors, isChatUnread } from './view';

export type Monitor = typeof monitors.$inferSelect;
type Revision = typeof monitorRevisions.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Read-then-write transactions take the write lock up front: once a deferred
// one has read, SQLite fails its upgrade at once with SQLITE_BUSY, without
// waiting out the busy timeout, while another connection writes.
const IMMEDIATE = { behavior: 'immediate' } as const;

export class MonitorNotFoundError extends Error {
  constructor(message = 'Monitor not found') {
    super(message);
    this.name = 'MonitorNotFoundError';
  }
}

export class MonitorValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MonitorValidationError';
  }
}

/** The monitor moved on: a stale revision or proposal, or a superseded undo. */
export class MonitorConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MonitorConflictError';
  }
}

export interface ChangeContext {
  actor: Revision['actor'];
  source: Revision['source'];
  reason: string | null;
  checkId: string | null;
  /** Refuse the change unless the monitor is still at this revision. */
  expectedRevision?: number;
}

function assertValid(changes: MonitorChanges) {
  const error = monitorChangeError(changes);
  if (error) throw new MonitorValidationError(error);
}

function insertRevision(
  tx: Tx,
  monitor: Monitor,
  ctx: Omit<ChangeContext, 'expectedRevision'>,
) {
  tx.insert(monitorRevisions)
    .values({
      monitorId: monitor.id,
      revision: monitor.revision,
      prompt: monitor.prompt,
      cronExpression: monitor.cronExpression,
      timezone: monitor.timezone,
      status: monitor.status,
      actor: ctx.actor,
      source: ctx.source,
      reason: ctx.reason,
      checkId: ctx.checkId,
    })
    .run();
}

/** Create a monitor with its main chat and first revision, and start its job. */
export function createMonitor(input: {
  title: string;
  prompt: string;
  cronExpression: string;
  timezone: string;
  chatModel: ModelRef;
  systemModel: ModelRef | null;
  workspaceId: string | null;
}): Monitor {
  const title = input.title.trim();
  if (!title) throw new MonitorValidationError('Title must not be empty.');
  assertValid(input);

  const id = crypto.randomUUID();
  const chatId = crypto.randomUUID();
  const monitor = db.transaction((tx) => {
    tx.insert(chats)
      .values({
        id: chatId,
        title,
        createdAt: Date.now(),
        focusMode: 'webSearch',
        files: [],
        workspaceId: input.workspaceId,
        monitorId: id,
        monitorRole: 'main',
        // The monitor names its chat; a first conversation must not retitle it.
        titleLocked: 1,
      })
      .run();
    const row = tx
      .insert(monitors)
      .values({ ...input, id, chatId, title })
      .returning()
      .get();
    insertRevision(tx, row, {
      actor: 'user',
      source: 'create',
      reason: null,
      checkId: null,
    });
    return row;
  });
  registerMonitor(monitor);
  return monitor;
}

function writeChange(
  tx: Tx,
  monitorId: string,
  changes: MonitorChanges,
  ctx: ChangeContext,
): Monitor {
  const current = tx
    .select()
    .from(monitors)
    .where(eq(monitors.id, monitorId))
    .get();
  if (!current) throw new MonitorNotFoundError();
  if (
    ctx.expectedRevision !== undefined &&
    current.revision !== ctx.expectedRevision
  ) {
    throw new MonitorConflictError('The monitor has changed since.');
  }
  assertValid(changes);
  const diff = effectiveChanges(current, changes);
  if (Object.keys(diff).length === 0)
    throw new MonitorValidationError('No changes to apply.');

  const updated = tx
    .update(monitors)
    .set({
      ...diff,
      ...(diff.status && {
        statusReason: diff.status === 'active' ? null : ctx.reason,
      }),
      revision: current.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(monitors.id, monitorId))
    .returning()
    .get();
  insertRevision(tx, updated, ctx);
  return updated;
}

/** Apply a change as one new revision and reschedule. */
export function applyMonitorChange(
  monitorId: string,
  changes: MonitorChanges,
  ctx: ChangeContext,
): Monitor {
  const updated = db.transaction(
    (tx) => writeChange(tx, monitorId, changes, ctx),
    IMMEDIATE,
  );
  registerMonitor(updated);
  return updated;
}

/** What a user may edit directly: the revision-tracked settings, plus the
 *  title and models, which update in place without a revision. */
export type MonitorEdit = MonitorChanges & {
  title?: string;
  chatModel?: ModelRef;
  systemModel?: ModelRef | null;
};

/**
 * Apply a user's direct edit. Settings that actually change become one `ui`
 * revision; a title change also renames the main chat. An edit that changes
 * nothing returns the monitor as it is.
 */
export function editMonitor(
  monitorId: string,
  edit: MonitorEdit,
  expectedRevision?: number,
): Monitor {
  const { title, chatModel, systemModel, ...changes } = edit;
  if (title !== undefined && !title.trim())
    throw new MonitorValidationError('Title must not be empty.');
  const details = Object.fromEntries(
    Object.entries({ title: title?.trim(), chatModel, systemModel }).filter(
      ([, value]) => value !== undefined,
    ),
  );
  const updated = db.transaction((tx) => {
    let row = tx
      .select()
      .from(monitors)
      .where(eq(monitors.id, monitorId))
      .get();
    if (!row) throw new MonitorNotFoundError();
    if (expectedRevision !== undefined && row.revision !== expectedRevision)
      throw new MonitorConflictError('The monitor has changed since.');
    if (Object.keys(effectiveChanges(row, changes)).length > 0) {
      row = writeChange(tx, monitorId, changes, {
        actor: 'user',
        source: 'ui',
        reason: null,
        checkId: null,
      });
    }
    if (Object.keys(details).length > 0) {
      row = tx
        .update(monitors)
        .set({ ...details, updatedAt: new Date() })
        .where(eq(monitors.id, monitorId))
        .returning()
        .get();
      if (details.title) {
        tx.update(chats)
          .set({ title: row.title, titleLocked: 1 })
          .where(eq(chats.id, row.chatId))
          .run();
      }
    }
    return row;
  }, IMMEDIATE);
  registerMonitor(updated);
  return updated;
}

/** Undo the latest revision by restoring its predecessor's settings as a new
 *  revision. Older revisions are superseded and refused. */
export function revertRevision(monitorId: string, revision: number): Monitor {
  const monitor = getMonitor(monitorId);
  if (revision !== monitor.revision) {
    throw new MonitorConflictError(
      'Only the latest change can be undone; this one has been superseded.',
    );
  }
  const previous = db
    .select()
    .from(monitorRevisions)
    .where(
      and(
        eq(monitorRevisions.monitorId, monitorId),
        lt(monitorRevisions.revision, revision),
      ),
    )
    .orderBy(desc(monitorRevisions.revision))
    .get();
  if (!previous)
    throw new MonitorConflictError('The first revision cannot be undone.');
  return applyMonitorChange(
    monitorId,
    {
      prompt: previous.prompt,
      cronExpression: previous.cronExpression,
      timezone: previous.timezone,
      status: previous.status,
    },
    {
      actor: 'user',
      source: 'undo',
      reason: `Undo revision ${revision}`,
      checkId: null,
      expectedRevision: revision,
    },
  );
}

/**
 * Accept or decline a pending proposal. Accepting one whose base revision is
 * no longer current marks it stale and throws a conflict instead.
 */
export function resolveProposal(
  monitorId: string,
  proposalId: string,
  decision: 'accept' | 'decline',
): Monitor {
  const result = db.transaction((tx) => {
    const proposal = tx
      .select()
      .from(monitorProposals)
      .where(
        and(
          eq(monitorProposals.id, proposalId),
          eq(monitorProposals.monitorId, monitorId),
        ),
      )
      .get();
    if (!proposal) throw new MonitorNotFoundError('Proposal not found');
    if (proposal.status !== 'pending') {
      throw new MonitorConflictError(`Proposal already ${proposal.status}.`);
    }
    const monitor = tx
      .select()
      .from(monitors)
      .where(eq(monitors.id, monitorId))
      .get();
    if (!monitor) throw new MonitorNotFoundError();

    const stale =
      decision === 'accept' && monitor.revision !== proposal.baseRevision;
    const status = stale
      ? 'stale'
      : decision === 'accept'
        ? 'accepted'
        : 'declined';
    tx.update(monitorProposals)
      .set({ status, resolvedAt: new Date() })
      .where(eq(monitorProposals.id, proposalId))
      .run();
    if (stale) return { stale: true as const };
    if (decision === 'decline') return { monitor };
    return {
      monitor: writeChange(tx, monitorId, proposal.changes, {
        actor: 'user',
        source: 'proposal_accept',
        reason: proposal.reason,
        checkId: proposal.checkId,
      }),
    };
  }, IMMEDIATE);
  // The stale mark must commit, so the conflict is raised after the transaction.
  if ('stale' in result) {
    throw new MonitorConflictError(
      'The monitor has changed since this was proposed.',
    );
  }
  if (decision === 'accept') registerMonitor(result.monitor);
  return result.monitor;
}

export function getMonitor(monitorId: string): Monitor {
  const monitor = db
    .select()
    .from(monitors)
    .where(eq(monitors.id, monitorId))
    .get();
  if (!monitor) throw new MonitorNotFoundError();
  return monitor;
}

/** A monitor as the Monitors list and the main chat's header show it. */
export type MonitorView = Monitor & {
  /** Readable cadence, or the raw cron when it has no plain reading. */
  cadence: string;
  /** The main chat has an update, notice, or proposal the user hasn't seen. */
  unread: boolean;
  /** A check is in flight. */
  running: boolean;
  workspace: { id: string; name: string } | null;
};

function selectMonitorViews(monitorId?: string): MonitorView[] {
  const rows = db
    .select({
      monitor: monitors,
      lastRunViewed: chats.lastRunViewed,
      lastRunStatus: chats.lastRunStatus,
      activeRunMessageId: chats.activeRunMessageId,
      workspaceName: workspaces.name,
      running: sql<number>`exists (select 1 from ${monitorChecks} where ${monitorChecks.monitorId} = ${monitors.id} and ${monitorChecks.status} = 'running')`,
    })
    .from(monitors)
    .innerJoin(chats, eq(chats.id, monitors.chatId))
    .leftJoin(workspaces, eq(workspaces.id, monitors.workspaceId))
    .where(monitorId ? eq(monitors.id, monitorId) : undefined)
    .all();
  return rows.map(({ monitor, workspaceName, running, ...chat }) => ({
    ...monitor,
    cadence: describeCronExpression(monitor.cronExpression),
    unread: isChatUnread(chat),
    running: running === 1,
    workspace:
      monitor.workspaceId && workspaceName !== null
        ? { id: monitor.workspaceId, name: workspaceName }
        : null,
  }));
}

/** Every monitor, unread first, then by latest update. */
export function listMonitors(): MonitorView[] {
  return selectMonitorViews().sort(compareMonitors);
}

export function getMonitorView(monitorId: string): MonitorView {
  const [view] = selectMonitorViews(monitorId);
  if (!view) throw new MonitorNotFoundError();
  return view;
}

/** A monitor's check log, newest first; `chatExists` is false once the
 *  transcript is purged (or for a skipped check, which has none). */
export function listChecks(monitorId: string) {
  getMonitor(monitorId);
  return db
    .select({
      check: monitorChecks,
      chatExists: sql<number>`${chats.id} is not null`,
    })
    .from(monitorChecks)
    .leftJoin(chats, eq(chats.id, monitorChecks.chatId))
    .where(eq(monitorChecks.monitorId, monitorId))
    .orderBy(desc(monitorChecks.startedAt), desc(sql`${monitorChecks}.rowid`))
    .all()
    .map(({ check, chatExists }) => ({
      ...check,
      chatExists: chatExists === 1,
    }));
}

/** A monitor's applied changes, newest first. */
export function listRevisions(monitorId: string) {
  getMonitor(monitorId);
  return db
    .select()
    .from(monitorRevisions)
    .where(eq(monitorRevisions.monitorId, monitorId))
    .orderBy(desc(monitorRevisions.revision))
    .all();
}

/**
 * A proposal with what it would change from (the settings at its base
 * revision) and the monitor's current revision: a pending proposal is stale
 * once they differ.
 */
export function getProposalView(monitorId: string, proposalId: string) {
  const proposal = db
    .select()
    .from(monitorProposals)
    .where(
      and(
        eq(monitorProposals.id, proposalId),
        eq(monitorProposals.monitorId, monitorId),
      ),
    )
    .get();
  if (!proposal) throw new MonitorNotFoundError('Proposal not found');
  const monitor = getMonitor(monitorId);
  const base = db
    .select()
    .from(monitorRevisions)
    .where(
      and(
        eq(monitorRevisions.monitorId, monitorId),
        eq(monitorRevisions.revision, proposal.baseRevision),
      ),
    )
    .get();
  const to = proposal.changes;
  const from: MonitorChanges = base
    ? Object.fromEntries(
        Object.keys(to).map((key) => [key, base[key as keyof MonitorChanges]]),
      )
    : {};
  return {
    proposal,
    change: { from, to },
    ...(to.cronExpression &&
      from.cronExpression && {
        cadence: {
          from: describeCronExpression(from.cronExpression),
          to: describeCronExpression(to.cronExpression),
        },
      }),
    currentRevision: monitor.revision,
  };
}

/** The files scope of a chat that may own files — a monitor's main chat. */
export async function chatFileScope(chatId: string): Promise<FileScope | null> {
  const chat = db
    .select({ monitorRole: chats.monitorRole })
    .from(chats)
    .where(eq(chats.id, chatId))
    .get();
  return chat?.monitorRole === 'main' ? { kind: 'chat', id: chatId } : null;
}

/** A monitor's settings and check times with its storage index, for its prompt section. */
export function getMonitorPromptState(monitorId: string) {
  const monitor = getMonitor(monitorId);
  const files = db
    .select({
      name: workspaceFiles.name,
      size: workspaceFiles.size,
      updatedAt: workspaceFiles.updatedAt,
    })
    .from(workspaceFiles)
    .where(eq(workspaceFiles.chatId, monitor.chatId))
    .orderBy(asc(workspaceFiles.name))
    .all();
  return { ...monitor, files };
}

/** Record a change a check wanted but may not apply, for the user to resolve. */
export function createProposal(
  monitor: Monitor,
  proposal: { checkId: string; changes: MonitorChanges; reason: string },
) {
  return db
    .insert(monitorProposals)
    .values({
      ...proposal,
      monitorId: monitor.id,
      baseRevision: monitor.revision,
    })
    .returning()
    .get();
}

/** Delete a monitor with everything it owns: revisions, proposals, checks,
 *  its main and check chats, and its storage files. */
export function deleteMonitor(monitorId: string): void {
  const monitor = getMonitor(monitorId);
  unregisterMonitor(monitorId);
  const owned = db
    .select({ id: chats.id })
    .from(chats)
    .where(eq(chats.monitorId, monitorId))
    .all();
  for (const chatId of new Set([monitor.chatId, ...owned.map((c) => c.id)]))
    deleteChatWithOrphanCleanup(chatId);
  db.transaction((tx) => {
    tx.delete(monitorChecks)
      .where(eq(monitorChecks.monitorId, monitorId))
      .run();
    tx.delete(monitorProposals)
      .where(eq(monitorProposals.monitorId, monitorId))
      .run();
    tx.delete(monitorRevisions)
      .where(eq(monitorRevisions.monitorId, monitorId))
      .run();
    tx.delete(monitors).where(eq(monitors.id, monitorId)).run();
  });
}

/**
 * Detach a deleted workspace's monitors, like its chats, and pause the active
 * ones: their instructions, files, and MCP scope are gone. Returns the paused
 * monitors.
 */
export function detachWorkspaceMonitors(workspaceId: string): Monitor[] {
  const owned = db
    .update(monitors)
    .set({ workspaceId: null })
    .where(eq(monitors.workspaceId, workspaceId))
    .returning()
    .all();
  return owned
    .filter((m) => m.status === 'active')
    .map((m) =>
      applyMonitorChange(
        m.id,
        { status: 'paused' },
        {
          actor: 'user',
          source: 'ui',
          reason: 'workspace deleted',
          checkId: null,
        },
      ),
    );
}
