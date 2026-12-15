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
} from '@/lib/db/schema';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { deleteChatWithOrphanCleanup } from '@/lib/retention/deleteChat';
import type { ModelRef } from '@/lib/providers/resolveModels';
import {
  effectiveChanges,
  monitorChangeError,
  type MonitorChanges,
} from './changes';
import { registerMonitor, unregisterMonitor } from './scheduler';

export type Monitor = typeof monitors.$inferSelect;
type Revision = typeof monitorRevisions.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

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
  const updated = db.transaction((tx) =>
    writeChange(tx, monitorId, changes, ctx),
  );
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
  });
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
