import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import * as schema from '@/lib/db/schema';

const dataDir = mkdtempSync(join(tmpdir(), 'yaawc-monitors-'));
// A file, so another process can contend for its write lock.
const dbPath = join(dataDir, 'db.sqlite');
const sqlite = new Database(dbPath);
const testDb = drizzle(sqlite, { schema });
const cronJobs = {
  registerCronJob: vi.fn(),
  unregisterCronJob: vi.fn(),
};

let service: typeof import('./service');
let scheduler: typeof import('./scheduler');
let files: typeof import('@/lib/workspaces/files');
let paths: typeof import('@/lib/workspaces/paths');

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dataDir);
  vi.doMock('@/lib/db', () => ({ default: testDb, sqlite }));
  vi.doMock('@/lib/scheduledTasks/cronJobs', () => cronJobs);
  vi.doMock('@/lib/monitors/runner', () => ({ runMonitorCheck: vi.fn() }));
  vi.doMock('@/lib/runs/runHub', () => ({
    getRunByChatId: () => undefined,
    evictByChatId: () => {},
  }));
  vi.doMock('@/lib/runs/checkpointer', () => ({
    deleteCheckpoint: async () => {},
  }));
  vi.doMock('@/lib/history/service', () => ({
    deleteForChat: () => {},
    deleteForWorkspace: () => {},
  }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  service = await import('./service');
  scheduler = await import('./scheduler');
  files = await import('@/lib/workspaces/files');
  paths = await import('@/lib/workspaces/paths');
});

afterAll(() => {
  sqlite.close();
  rmSync(dataDir, { recursive: true, force: true });
  vi.doUnmock('@/lib/db');
  vi.doUnmock('@/lib/scheduledTasks/cronJobs');
  vi.doUnmock('@/lib/monitors/runner');
  vi.doUnmock('@/lib/runs/runHub');
  vi.doUnmock('@/lib/runs/checkpointer');
  vi.doUnmock('@/lib/history/service');
  vi.unstubAllEnvs();
});

beforeEach(() => {
  for (const table of [
    schema.monitors,
    schema.monitorRevisions,
    schema.monitorChecks,
    schema.monitorProposals,
    schema.chats,
    schema.messages,
    schema.workspaceFiles,
    schema.workspaces,
  ])
    testDb.delete(table).run();
  vi.clearAllMocks();
});

const create = (workspaceId: string | null = null) =>
  service.createMonitor({
    title: 'Launch watch',
    prompt: 'Watch the launch',
    cronExpression: '0 * * * *',
    timezone: 'UTC',
    chatModel: { provider: 'test', name: 'test-model' },
    systemModel: null,
    workspaceId,
  });

const revisions = (monitorId: string) =>
  testDb
    .select()
    .from(schema.monitorRevisions)
    .where(eq(schema.monitorRevisions.monitorId, monitorId))
    .orderBy(schema.monitorRevisions.revision)
    .all();

const userEdit = {
  actor: 'user',
  source: 'ui',
  reason: null,
  checkId: null,
} as const;

const proposal = (monitorId: string, baseRevision: number) =>
  testDb
    .insert(schema.monitorProposals)
    .values({
      monitorId,
      checkId: 'check-1',
      changes: { cronExpression: '*/30 * * * *' },
      reason: 'Launch is imminent',
      baseRevision,
    })
    .returning()
    .get();

describe('createMonitor', () => {
  it('creates the main chat, revision 1, and the cron job', () => {
    const monitor = create();

    const chat = testDb
      .select()
      .from(schema.chats)
      .where(eq(schema.chats.id, monitor.chatId))
      .get();
    expect(chat).toMatchObject({ monitorId: monitor.id, monitorRole: 'main' });
    expect(monitor).toMatchObject({ status: 'active', revision: 1 });
    expect(revisions(monitor.id)).toEqual([
      expect.objectContaining({ revision: 1, source: 'create', actor: 'user' }),
    ]);
    expect(cronJobs.registerCronJob).toHaveBeenCalledWith(
      `monitor:${monitor.id}`,
      '0 * * * *',
      'UTC',
      'monitors',
      expect.any(Function),
    );
  });

  it('rejects an invalid cadence', () => {
    expect(() =>
      service.createMonitor({
        title: 'x',
        prompt: 'y',
        cronExpression: 'nope',
        timezone: 'UTC',
        chatModel: { provider: 'test', name: 'm' },
        systemModel: null,
        workspaceId: null,
      }),
    ).toThrow(service.MonitorValidationError);
  });
});

describe('applyMonitorChange', () => {
  it('bumps the revision and snapshots the new settings', () => {
    const monitor = create();
    const updated = service.applyMonitorChange(
      monitor.id,
      { cronExpression: '0 9 * * *', status: 'paused' },
      {
        actor: 'agent',
        source: 'check_auto',
        reason: 'Nothing happens overnight',
        checkId: 'check-1',
      },
    );

    expect(updated).toMatchObject({
      revision: 2,
      cronExpression: '0 9 * * *',
      status: 'paused',
      statusReason: 'Nothing happens overnight',
    });
    expect(revisions(monitor.id)[1]).toMatchObject({
      revision: 2,
      prompt: 'Watch the launch',
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
      status: 'paused',
      actor: 'agent',
      source: 'check_auto',
      reason: 'Nothing happens overnight',
      checkId: 'check-1',
    });
    expect(cronJobs.unregisterCronJob).toHaveBeenCalledWith(
      `monitor:${monitor.id}`,
    );
  });

  it('refuses invalid, empty, and stale changes without writing', () => {
    const monitor = create();
    expect(() =>
      service.applyMonitorChange(
        monitor.id,
        { timezone: 'Mars/Base' },
        userEdit,
      ),
    ).toThrow(service.MonitorValidationError);
    expect(() =>
      service.applyMonitorChange(monitor.id, { status: 'active' }, userEdit),
    ).toThrow(service.MonitorValidationError);
    expect(() =>
      service.applyMonitorChange(
        monitor.id,
        { prompt: 'New' },
        { ...userEdit, expectedRevision: 7 },
      ),
    ).toThrow(service.MonitorConflictError);
    expect(revisions(monitor.id)).toHaveLength(1);
  });

  it('throws not found for a missing monitor', () => {
    expect(() =>
      service.applyMonitorChange('missing', { prompt: 'x' }, userEdit),
    ).toThrow(service.MonitorNotFoundError);
  });

  it('waits out another connection holding the write lock', async () => {
    const monitor = create();
    const writer = spawn(
      process.execPath,
      [
        '-e',
        `const db = new (require('better-sqlite3'))(process.argv[1]);
         db.exec('BEGIN IMMEDIATE');
         console.log('locked');
         Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
         db.exec('COMMIT');`,
        dbPath,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    await once(writer.stdout, 'data');

    expect(
      service.applyMonitorChange(monitor.id, { prompt: 'New' }, userEdit),
    ).toMatchObject({ revision: 2, prompt: 'New' });
    await once(writer, 'exit');
  });
});

describe('revertRevision', () => {
  it('restores the previous settings as a new undo revision', () => {
    const monitor = create();
    service.applyMonitorChange(monitor.id, { prompt: 'Second' }, userEdit);
    service.applyMonitorChange(
      monitor.id,
      { cronExpression: '0 9 * * *' },
      userEdit,
    );

    const reverted = service.revertRevision(monitor.id, 3);

    expect(reverted).toMatchObject({
      revision: 4,
      prompt: 'Second',
      cronExpression: '0 * * * *',
    });
    expect(revisions(monitor.id)[3]).toMatchObject({
      source: 'undo',
      actor: 'user',
    });
  });

  it('refuses a superseded revision and the creation revision', () => {
    const monitor = create();
    expect(() => service.revertRevision(monitor.id, 1)).toThrow(
      service.MonitorConflictError,
    );
    service.applyMonitorChange(monitor.id, { prompt: 'Second' }, userEdit);
    service.applyMonitorChange(monitor.id, { prompt: 'Third' }, userEdit);
    expect(() => service.revertRevision(monitor.id, 2)).toThrow(
      service.MonitorConflictError,
    );
    expect(revisions(monitor.id)).toHaveLength(3);
  });
});

describe('one-off checks', () => {
  // Whole seconds: timestamps are stored at second precision.
  const NOW = new Date('2026-12-17T12:00:00Z');
  const HOUR = 3600_000;
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  const enabled = () => {
    const monitor = create();
    return service.applyMonitorChange(
      monitor.id,
      { oneOffChecks: true },
      userEdit,
    );
  };
  const onceKey = (id: string) => `monitor-once:${id}`;
  const ranOnce = (monitorId: string, startedAt: Date, trigger = 'once') =>
    testDb
      .insert(schema.monitorChecks)
      .values({
        monitorId,
        trigger: trigger as 'once',
        status: 'silent',
        startedAt,
      })
      .run();

  it('schedules one pending check and registers a one-shot job for it', () => {
    const monitor = enabled();
    const when = at(HOUR);

    const updated = service.scheduleOneOffCheck(
      monitor.id,
      when,
      'After the game',
      NOW,
    );

    expect(updated).toMatchObject({
      nextCheckAt: when,
      nextCheckReason: 'After the game',
    });
    expect(cronJobs.registerCronJob).toHaveBeenLastCalledWith(
      onceKey(monitor.id),
      expect.any(Date),
      null,
      'monitors',
      expect.any(Function),
    );
  });

  it('refuses when off or inactive, too soon, or too far ahead', () => {
    const off = create();
    expect(() =>
      service.scheduleOneOffCheck(off.id, at(HOUR), 'x', NOW),
    ).toThrow('One-off checks are off for this monitor.');

    const monitor = enabled();
    expect(() =>
      service.scheduleOneOffCheck(monitor.id, at(14 * 60_000), 'x', NOW),
    ).toThrow('at least 15 minutes ahead');
    expect(() =>
      service.scheduleOneOffCheck(monitor.id, at(31 * 24 * HOUR), 'x', NOW),
    ).toThrow('within 30 days');

    service.applyMonitorChange(monitor.id, { status: 'paused' }, userEdit);
    expect(() =>
      service.scheduleOneOffCheck(monitor.id, at(HOUR), 'x', NOW),
    ).toThrow('The monitor is paused.');
  });

  it('allows at most 24 one-off checks in any 24 hours', () => {
    const monitor = enabled();
    // A scheduled check never counts toward the limit.
    ranOnce(monitor.id, at(-3 * HOUR), 'cron');
    for (let i = 0; i < 24; i++)
      ranOnce(monitor.id, at(-2 * HOUR + i * 60_000));

    expect(() =>
      service.scheduleOneOffCheck(monitor.id, at(HOUR), 'x', NOW),
    ).toThrow(
      'At most 24 one-off checks run in any 24 hours; the earliest allowed time is 2026-12-18T10:00:00+00:00.',
    );
    expect(
      service.scheduleOneOffCheck(monitor.id, at(22 * HOUR), 'x', NOW)
        .nextCheckAt,
    ).toEqual(at(22 * HOUR));
  });

  it('drops a pending check on cancel, pause, or turning them off', () => {
    const monitor = enabled();
    const schedule = () =>
      service.scheduleOneOffCheck(monitor.id, at(HOUR), 'x', NOW);

    schedule();
    expect(service.clearOneOffCheck(monitor.id).nextCheckAt).toBeNull();
    expect(cronJobs.unregisterCronJob).toHaveBeenLastCalledWith(
      onceKey(monitor.id),
    );

    schedule();
    service.applyMonitorChange(monitor.id, { status: 'paused' }, userEdit);
    expect(service.getMonitor(monitor.id)).toMatchObject({
      nextCheckAt: null,
      nextCheckReason: null,
    });

    service.applyMonitorChange(monitor.id, { status: 'active' }, userEdit);
    schedule();
    service.applyMonitorChange(monitor.id, { oneOffChecks: false }, userEdit);
    expect(service.getMonitor(monitor.id).nextCheckAt).toBeNull();
  });

  it('keeps the opt-in in revisions, so undo restores it', () => {
    const monitor = enabled();
    service.applyMonitorChange(monitor.id, { oneOffChecks: false }, userEdit);

    expect(revisions(monitor.id).map((r) => r.oneOffChecks)).toEqual([
      false,
      true,
      false,
    ]);
    expect(service.revertRevision(monitor.id, 3).oneOffChecks).toBe(true);
  });
});

describe('resolveProposal', () => {
  it('applies an accepted proposal as a user change', () => {
    const monitor = create();
    const { id } = proposal(monitor.id, 1);

    const updated = service.resolveProposal(monitor.id, id, 'accept');

    expect(updated).toMatchObject({
      revision: 2,
      cronExpression: '*/30 * * * *',
    });
    expect(revisions(monitor.id)[1]).toMatchObject({
      actor: 'user',
      source: 'proposal_accept',
      reason: 'Launch is imminent',
      checkId: 'check-1',
    });
    expect(
      testDb
        .select()
        .from(schema.monitorProposals)
        .where(eq(schema.monitorProposals.id, id))
        .get()?.status,
    ).toBe('accepted');
  });

  it('marks a proposal stale when the monitor changed since', () => {
    const monitor = create();
    const { id } = proposal(monitor.id, 1);
    service.applyMonitorChange(monitor.id, { prompt: 'Edited' }, userEdit);

    expect(() => service.resolveProposal(monitor.id, id, 'accept')).toThrow(
      service.MonitorConflictError,
    );
    const row = testDb
      .select()
      .from(schema.monitorProposals)
      .where(eq(schema.monitorProposals.id, id))
      .get();
    expect(row?.status).toBe('stale');
    expect(service.getMonitor(monitor.id).cronExpression).toBe('0 * * * *');
    expect(() => service.resolveProposal(monitor.id, id, 'accept')).toThrow(
      service.MonitorConflictError,
    );
  });

  it('declines without changing the monitor', () => {
    const monitor = create();
    const { id } = proposal(monitor.id, 1);
    expect(service.resolveProposal(monitor.id, id, 'decline').revision).toBe(1);
    expect(revisions(monitor.id)).toHaveLength(1);
  });
});

describe('editMonitor', () => {
  const chatTitle = (chatId: string) =>
    testDb.select().from(schema.chats).where(eq(schema.chats.id, chatId)).get();

  it('applies settings as one ui revision and details in place', () => {
    const monitor = create();
    const updated = service.editMonitor(
      monitor.id,
      {
        title: ' Launch day ',
        prompt: 'Watch the launch closely',
        cronExpression: '0 * * * *',
        chatModel: { provider: 'test', name: 'other' },
      },
      1,
    );

    expect(updated).toMatchObject({
      title: 'Launch day',
      prompt: 'Watch the launch closely',
      chatModel: { provider: 'test', name: 'other' },
      revision: 2,
    });
    expect(revisions(monitor.id)[1]).toMatchObject({
      revision: 2,
      prompt: 'Watch the launch closely',
      actor: 'user',
      source: 'ui',
    });
    expect(chatTitle(monitor.chatId)).toMatchObject({
      title: 'Launch day',
      titleLocked: 1,
    });
  });

  it('changes title or models without a revision, and nothing for a no-op', () => {
    const monitor = create();
    expect(
      service.editMonitor(monitor.id, { systemModel: null, title: 'Renamed' }),
    ).toMatchObject({ title: 'Renamed', revision: 1 });
    expect(
      service.editMonitor(monitor.id, { prompt: 'Watch the launch' }),
    ).toMatchObject({ revision: 1 });
    expect(revisions(monitor.id)).toHaveLength(1);
  });

  it('refuses a stale revision, an empty title, and invalid settings', () => {
    const monitor = create();
    expect(() => service.editMonitor(monitor.id, { title: 'X' }, 2)).toThrow(
      service.MonitorConflictError,
    );
    expect(() => service.editMonitor(monitor.id, { title: '  ' })).toThrow(
      service.MonitorValidationError,
    );
    expect(() =>
      service.editMonitor(monitor.id, { timezone: 'Mars/Base' }),
    ).toThrow(service.MonitorValidationError);
    expect(service.getMonitor(monitor.id)).toMatchObject({
      title: 'Launch watch',
      revision: 1,
    });
  });
});

describe('monitor views', () => {
  const markUnread = (chatId: string) =>
    testDb
      .update(schema.chats)
      .set({ lastRunViewed: 0, lastRunStatus: 'completed' })
      .where(eq(schema.chats.id, chatId))
      .run();

  it('lists unread first with cadence, workspace, and running state', () => {
    const workspace = testDb
      .insert(schema.workspaces)
      .values({ name: 'Research' })
      .returning()
      .get();
    const read = create(workspace.id);
    const unread = create();
    markUnread(unread.chatId);
    testDb
      .insert(schema.monitorChecks)
      .values({ monitorId: read.id, trigger: 'manual', status: 'running' })
      .run();

    expect(
      service.listMonitors().map((m) => ({
        id: m.id,
        unread: m.unread,
        running: m.running,
        workspace: m.workspace,
        cadence: m.cadence,
      })),
    ).toEqual([
      {
        id: unread.id,
        unread: true,
        running: false,
        workspace: null,
        cadence: 'hourly at :00',
      },
      {
        id: read.id,
        unread: false,
        running: true,
        workspace: { id: workspace.id, name: 'Research' },
        cadence: 'hourly at :00',
      },
    ]);
    expect(() => service.getMonitorView('missing')).toThrow(
      service.MonitorNotFoundError,
    );
  });

  it('lists checks newest first, flagging purged transcripts', () => {
    const monitor = create();
    testDb
      .insert(schema.chats)
      .values({
        id: 'kept',
        title: 'check',
        createdAt: Date.now(),
        focusMode: 'webSearch',
        monitorId: monitor.id,
        monitorRole: 'check',
      })
      .run();
    for (const chatId of ['purged', 'kept'])
      testDb
        .insert(schema.monitorChecks)
        .values({
          monitorId: monitor.id,
          chatId,
          trigger: 'cron',
          status: 'silent',
          startedAt: new Date('2026-01-01T00:00:00Z'),
        })
        .run();

    expect(
      service.listChecks(monitor.id).map((c) => [c.chatId, c.chatExists]),
    ).toEqual([
      ['kept', true],
      ['purged', false],
    ]);
  });

  it('slices the check log, changes, and proposals, and returns all by default', () => {
    const monitor = create();
    for (let i = 0; i < 3; i++) {
      testDb
        .insert(schema.monitorChecks)
        .values({
          id: `check-${i}`,
          monitorId: monitor.id,
          trigger: 'cron',
          status: 'silent',
          startedAt: new Date(Date.UTC(2026, 0, 1, i)),
        })
        .run();
      service.applyMonitorChange(
        monitor.id,
        { prompt: `Prompt ${i}` },
        userEdit,
      );
    }
    const [oldest, middle, newest] = [1, 2, 3].map(
      (revision) => proposal(monitor.id, revision).id,
    );
    const page = { limit: 1, offset: 1 };

    const checkIds = (...args: Parameters<typeof service.listChecks>) =>
      service.listChecks(...args).map((c) => c.id);
    expect(checkIds(monitor.id)).toEqual(['check-2', 'check-1', 'check-0']);
    expect(checkIds(monitor.id, page)).toEqual(['check-1']);
    expect(checkIds(monitor.id, { checkId: 'check-0' })).toEqual(['check-0']);
    expect(checkIds(create().id, { checkId: 'check-0' })).toEqual([]);

    const revisionsOf = (...args: Parameters<typeof service.listRevisions>) =>
      service.listRevisions(...args).map((r) => r.revision);
    expect(revisionsOf(monitor.id)).toEqual([4, 3, 2, 1]);
    expect(revisionsOf(monitor.id, page)).toEqual([3]);

    const proposalIds = (...args: Parameters<typeof service.listProposals>) =>
      service.listProposals(...args).map((p) => p.id);
    expect(proposalIds(monitor.id)).toEqual([newest, middle, oldest]);
    expect(proposalIds(monitor.id, page)).toEqual([middle]);
  });

  it('shows a proposal against its base revision', () => {
    const monitor = create();
    const { id } = proposal(monitor.id, 1);
    service.applyMonitorChange(monitor.id, { prompt: 'Changed' }, userEdit);

    expect(service.getProposalView(monitor.id, id)).toMatchObject({
      proposal: { id, status: 'pending', baseRevision: 1 },
      change: {
        from: { cronExpression: '0 * * * *' },
        to: { cronExpression: '*/30 * * * *' },
      },
      cadence: { from: 'hourly at :00', to: '*/30 * * * *' },
      currentRevision: 2,
    });
    expect(() => service.getProposalView('other', id)).toThrow(
      service.MonitorNotFoundError,
    );
  });

  it('scopes files only to a monitor main chat', async () => {
    const monitor = create();
    testDb
      .insert(schema.chats)
      .values({
        id: 'plain',
        title: 'plain',
        createdAt: Date.now(),
        focusMode: 'webSearch',
      })
      .run();
    expect(await service.chatFileScope(monitor.chatId)).toEqual({
      kind: 'chat',
      id: monitor.chatId,
    });
    expect(await service.chatFileScope('plain')).toBeNull();
    expect(await service.chatFileScope('missing')).toBeNull();
  });
});

describe('deleteMonitor', () => {
  const seedOwned = async (monitor: { id: string; chatId: string }) => {
    testDb
      .insert(schema.chats)
      .values({
        id: 'check-chat',
        title: 'check',
        createdAt: Date.now(),
        focusMode: 'webSearch',
        monitorId: monitor.id,
        monitorRole: 'check',
      })
      .run();
    testDb
      .insert(schema.messages)
      .values({
        content: 'Run the scheduled check',
        chatId: 'check-chat',
        messageId: 'm1',
        role: 'user',
      })
      .run();
    testDb
      .insert(schema.monitorChecks)
      .values({
        monitorId: monitor.id,
        chatId: 'check-chat',
        trigger: 'cron',
        status: 'silent',
      })
      .run();
    proposal(monitor.id, 1);
    await files.createFile({
      scope: { kind: 'chat', id: monitor.chatId },
      name: 'state.md',
      bytes: Buffer.from('baseline'),
    });
  };

  const expectGone = (monitor: { id: string; chatId: string }) => {
    expect(testDb.select().from(schema.monitors).all()).toEqual([]);
    expect(testDb.select().from(schema.monitorRevisions).all()).toEqual([]);
    expect(testDb.select().from(schema.monitorChecks).all()).toEqual([]);
    expect(testDb.select().from(schema.monitorProposals).all()).toEqual([]);
    expect(testDb.select().from(schema.chats).all()).toEqual([]);
    expect(testDb.select().from(schema.messages).all()).toEqual([]);
    expect(testDb.select().from(schema.workspaceFiles).all()).toEqual([]);
    expect(
      existsSync(paths.scopeDir({ kind: 'chat', id: monitor.chatId })),
    ).toBe(false);
    expect(cronJobs.unregisterCronJob).toHaveBeenCalledWith(
      `monitor:${monitor.id}`,
    );
  };

  it('removes the monitor, its chats, checks, proposals, and storage', async () => {
    const monitor = create();
    await seedOwned(monitor);
    service.deleteMonitor(monitor.id);
    expectGone(monitor);
  });

  it('runs when the main chat is deleted from History', async () => {
    const monitor = create();
    await seedOwned(monitor);
    const { DELETE } = await import('@/app/api/chats/[id]/route');
    const res = await DELETE(new Request('http://x'), {
      params: Promise.resolve({ id: monitor.chatId }),
    });
    expect(res.status).toBe(200);
    expectGone(monitor);
  });
});

describe('workspace deletion', () => {
  it('detaches and pauses the workspace monitors', async () => {
    const workspace = testDb
      .insert(schema.workspaces)
      .values({ name: 'Research' })
      .returning()
      .get();
    const active = create(workspace.id);
    const paused = create(workspace.id);
    service.applyMonitorChange(paused.id, { status: 'paused' }, userEdit);
    const { deleteWorkspace } = await import('@/lib/workspaces/delete');

    await deleteWorkspace(workspace.id);

    expect(service.getMonitor(active.id)).toMatchObject({
      workspaceId: null,
      status: 'paused',
      statusReason: 'workspace deleted',
      revision: 2,
    });
    expect(revisions(active.id)[1]).toMatchObject({
      actor: 'user',
      source: 'ui',
      reason: 'workspace deleted',
    });
    expect(service.getMonitor(paused.id)).toMatchObject({
      workspaceId: null,
      revision: 2,
    });
    const activeChat = testDb
      .select()
      .from(schema.chats)
      .where(eq(schema.chats.id, active.chatId))
      .get();
    expect(activeChat).toMatchObject({
      workspaceId: null,
      lastRunViewed: 0,
    });
    const notices = (chatId: string) =>
      testDb
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.chatId, chatId))
        .all();
    expect(notices(active.chatId)).toEqual([
      expect.objectContaining({
        role: 'assistant',
        content: expect.stringContaining(
          `"change":{"from":{"status":"active"},"to":{"status":"paused"}},"reason":"workspace deleted"`,
        ),
      }),
    ]);
    expect(notices(paused.chatId)).toEqual([]);
  });
});

describe('sweepInterruptedChecks', () => {
  it('fails checks left running by a previous process', () => {
    const monitor = create();
    const insertCheck = (status: 'running' | 'silent') =>
      testDb
        .insert(schema.monitorChecks)
        .values({ monitorId: monitor.id, trigger: 'cron', status })
        .returning()
        .get();
    const running = insertCheck('running');
    const done = insertCheck('silent');

    scheduler.sweepInterruptedChecks();

    const rows = testDb.select().from(schema.monitorChecks).all();
    expect(rows.find((r) => r.id === running.id)).toMatchObject({
      status: 'error',
      error: 'interrupted by restart',
      finishedAt: expect.any(Date),
    });
    expect(rows.find((r) => r.id === done.id)?.status).toBe('silent');
    expect(service.getMonitor(monitor.id)).toMatchObject({
      lastCheckStatus: 'error',
      lastCheckError: 'interrupted by restart',
    });
  });
  it('puts an interrupted one-off check back as pending', () => {
    const monitor = create();
    const other = create();
    for (const id of [monitor.id, other.id])
      testDb
        .update(schema.monitors)
        .set({ oneOffChecks: true })
        .where(eq(schema.monitors.id, id))
        .run();
    const startedAt = new Date('2026-12-20T21:30:00Z');
    for (const id of [monitor.id, other.id])
      testDb
        .insert(schema.monitorChecks)
        .values({
          monitorId: id,
          trigger: 'once',
          status: 'running',
          oneOffReason: 'Game over',
          startedAt,
        })
        .run();
    // The interrupted check already scheduled its successor.
    const later = new Date('2026-12-21T21:30:00Z');
    testDb
      .update(schema.monitors)
      .set({ nextCheckAt: later, nextCheckReason: 'Next game' })
      .where(eq(schema.monitors.id, other.id))
      .run();

    scheduler.sweepInterruptedChecks();

    expect(service.getMonitor(monitor.id)).toMatchObject({
      nextCheckAt: startedAt,
      nextCheckReason: 'Game over',
    });
    expect(service.getMonitor(other.id)).toMatchObject({
      nextCheckAt: later,
      nextCheckReason: 'Next game',
    });
  });
});
