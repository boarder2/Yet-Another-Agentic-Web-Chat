import { mkdtempSync, rmSync } from 'node:fs';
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
import type { AgentEmitEvent } from '@/lib/streaming/events';
import type { AgentRunConfig } from '@/lib/search/agentRunConfig';
import type { ChartSpec } from '@/lib/chart/chartSpec';

const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
const dataDir = mkdtempSync(join(tmpdir(), 'yaawc-monitor-runner-'));

type Emit = (event: AgentEmitEvent) => void;
const agent = vi.hoisted(() => ({
  /** What the fake agent does for one turn; it must end with agent_end/agent_error. */
  script: async (_run: AgentRunConfig, _emit: Emit): Promise<void> => {},
  runs: [] as AgentRunConfig[],
  commands: [] as Array<Record<string, unknown>>,
}));

const cronJobs = vi.hoisted(() => ({
  registerCronJob: vi.fn(),
  unregisterCronJob: vi.fn(),
}));

let runner: typeof import('./runner');
let service: typeof import('./service');
let outcome: typeof import('./outcome');

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dataDir);
  vi.doMock('@/lib/db', () => ({ default: testDb, sqlite }));
  vi.doMock('@/lib/scheduledTasks/cronJobs', () => cronJobs);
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
  vi.doMock('@/lib/providers/resolveModels', () => ({
    resolveChatAndEmbedding: async () => ({
      chatLlm: {},
      systemLlm: {},
      embedding: {},
      chatModelRef: { provider: 'test', name: 'test-model' },
      systemModelRef: { provider: 'test', name: 'test-model' },
    }),
  }));
  vi.doMock('@/lib/workspaces/composeSystemPrompt', () => ({
    buildWorkspaceSystemPromptSuffix: async () => '\n\nWORKSPACE',
  }));
  vi.doMock('@/lib/tools/workspace', () => ({
    fileTools: () => ['workspace-tool'],
    workspaceFamily: {},
  }));
  vi.doMock('@/lib/mcp/toolFactory', () => ({
    buildMcpLangchainTools: async () => ['mcp-tool'],
  }));
  vi.doMock('@/lib/search/simplifiedAgent', async () => {
    const { emitStreamEvent } = await import('@/lib/streaming/events');
    return {
      SimplifiedAgent: class {
        private readonly options: {
          run: AgentRunConfig;
          dependencies: { emitter: import('events').EventEmitter };
        };
        constructor(options: never) {
          this.options = options;
          agent.runs.push(this.options.run);
        }
        async searchAndAnswer(command: Record<string, unknown>) {
          agent.commands.push(command);
          await agent.script(this.options.run, (event) =>
            emitStreamEvent(this.options.dependencies.emitter, event),
          );
        }
      },
    };
  });
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  runner = await import('./runner');
  service = await import('./service');
  outcome = await import('./outcome');
});

afterAll(() => {
  sqlite.close();
  rmSync(dataDir, { recursive: true, force: true });
  for (const mod of [
    '@/lib/db',
    '@/lib/scheduledTasks/cronJobs',
    '@/lib/runs/runHub',
    '@/lib/runs/checkpointer',
    '@/lib/history/service',
    '@/lib/providers/resolveModels',
    '@/lib/workspaces/composeSystemPrompt',
    '@/lib/tools/workspace',
    '@/lib/mcp/toolFactory',
    '@/lib/search/simplifiedAgent',
  ])
    vi.doUnmock(mod);
  vi.unstubAllEnvs();
});

beforeEach(() => {
  for (const table of [
    schema.monitors,
    schema.monitorRevisions,
    schema.monitorChecks,
    schema.chats,
    schema.messages,
  ])
    testDb.delete(table).run();
  agent.runs.length = 0;
  agent.commands.length = 0;
});

const create = (workspaceId: string | null = null) =>
  service.createMonitor({
    title: 'Launch watch',
    prompt: 'Watch the launch',
    cronExpression: '0 * * * *',
    timezone: 'Europe/Berlin',
    chatModel: { provider: 'test', name: 'test-model' },
    systemModel: null,
    workspaceId,
  });

/** The fake agent answers `text`, recording `result` as the check outcome. */
function answer(
  text: string,
  result?: 'update' | 'silent',
  extra: AgentEmitEvent[] = [],
) {
  agent.script = async (run, emit) => {
    if (result) {
      outcome.recordCheckOutcome(run.monitor!.checkId!, {
        outcome: result,
        reason: `It is ${result}`,
      });
    }
    for (const event of extra) emit(event);
    emit({ type: 'response', data: text });
    emit({ type: 'model_stats', data: { version: 2, perModel: [] } } as never);
    emit({ type: 'agent_end' });
  };
}

const chatRow = (id: string) =>
  testDb.select().from(schema.chats).where(eq(schema.chats.id, id)).get();
const messagesOf = (chatId: string) =>
  testDb
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.chatId, chatId))
    .orderBy(schema.messages.id)
    .all();
const checks = () => testDb.select().from(schema.monitorChecks).all();

describe('runMonitorCheck', () => {
  it('runs a silent check in a hidden check chat and posts nothing', async () => {
    const monitor = create();
    answer('Nothing new.', 'silent');

    const result = await runner.runMonitorCheck(monitor.id, 'cron');

    expect(result?.status).toBe('silent');
    const [check] = checks();
    expect(check).toMatchObject({
      trigger: 'cron',
      status: 'silent',
      outcomeReason: 'It is silent',
      noOutcome: false,
      finishedAt: expect.any(Date),
    });
    expect(chatRow(check.chatId!)).toMatchObject({
      monitorId: monitor.id,
      monitorRole: 'check',
      focusMode: 'webSearch',
      activeRunMessageId: null,
      lastRunStatus: 'completed',
      lastRunViewed: null,
    });
    expect(messagesOf(check.chatId!).map((m) => m.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(messagesOf(check.chatId!)[0].content).toBe(
      'Run the scheduled check for monitor "Launch watch".',
    );
    expect(messagesOf(monitor.chatId)).toEqual([]);
    expect(service.getMonitor(monitor.id)).toMatchObject({
      lastCheckStatus: 'silent',
      lastCheckAt: expect.any(Date),
      lastUpdateAt: null,
    });
  });

  it('runs headlessly in the monitor zone with the monitor context', async () => {
    const workspace = testDb
      .insert(schema.workspaces)
      .values({ name: 'Research' })
      .returning()
      .get();
    const monitor = create(workspace.id);
    testDb
      .insert(schema.messages)
      .values([
        {
          chatId: monitor.chatId,
          messageId: 'u1',
          role: 'user',
          content: 'Only report launches.',
        },
        {
          chatId: monitor.chatId,
          messageId: 'a1',
          role: 'assistant',
          content: 'Noted.',
        },
      ])
      .run();
    answer('Done.');

    await runner.runMonitorCheck(monitor.id, 'cron');

    const [check] = checks();
    expect(agent.runs[0]).toMatchObject({
      interactiveSession: false,
      memoryEnabled: false,
      workspaceId: workspace.id,
      workspaceSuffix: '\n\nWORKSPACE',
      chatId: check.chatId,
      clock: { timeZone: 'Europe/Berlin' },
      monitor: {
        id: monitor.id,
        mainChatId: monitor.chatId,
        mode: 'check',
        checkId: check.id,
      },
    });
    const command = agent.commands[0] as {
      history: Array<{ content: string }>;
      extraTools: string[];
    };
    expect(command.history.map((m) => m.content)).toEqual([
      'Only report launches.',
      'Noted.',
    ]);
    expect(command.extraTools).toEqual(['workspace-tool', 'mcp-tool']);
    expect(chatRow(check.chatId!)?.workspaceId).toBe(workspace.id);
  });

  it('copies an update into the main chat with its sources, charts, and check link', async () => {
    const monitor = create();
    const spec: ChartSpec = {
      type: 'bar',
      data: [{ x: 'a', y: 1 }],
      series: [{ key: 'y' }],
      xKey: 'x',
    };
    answer('The launch happened [1].', 'update', [
      {
        type: 'sources',
        data: [{ pageContent: '', metadata: { url: 'https://a.test' } }],
        searchQuery: 'launch',
        searchUrl: 'https://search.test',
      },
      { type: 'chart_spec', data: { chartId: 'c1', spec } },
      { type: 'chart_placement', data: { placementId: 'p1', chartId: 'c1' } },
      {
        type: 'tool_call_started',
        data: { toolCallId: 't1', toolType: 'web_search', status: 'running' },
      },
    ] as AgentEmitEvent[]);

    const result = await runner.runMonitorCheck(monitor.id, 'manual');

    expect(result?.status).toBe('update');
    const [check] = checks();
    const [update] = messagesOf(monitor.chatId);
    expect(update.role).toBe('assistant');
    expect(update.content).toContain('The launch happened [1].');
    expect(update.content).not.toContain('yaawc:tool_call');
    expect(messagesOf(check.chatId!).at(-1)?.content).toContain(
      'yaawc:tool_call',
    );
    expect(update.content).toContain(
      '```yaawc:chart\n{"id":"p1","chartId":"c1"}\n```',
    );
    expect(update.content).toMatch(
      new RegExp(
        '```yaawc:monitor_check\\n' +
          JSON.stringify({
            id: check.id,
            monitorId: monitor.id,
            checkChatId: check.chatId,
          }) +
          '\\n```\\n*$',
      ),
    );
    expect(JSON.parse(update.metadata as string)).toMatchObject({
      sources: [{ metadata: { url: 'https://a.test' } }],
      searchQuery: 'launch',
      chartSpecs: { c1: spec },
      modelStats: { version: 2 },
    });
    expect(chatRow(monitor.chatId)).toMatchObject({
      lastRunViewed: 0,
      lastRunStatus: 'completed',
    });
    expect(check).toMatchObject({ status: 'update', trigger: 'manual' });
    expect(service.getMonitor(monitor.id)).toMatchObject({
      lastCheckStatus: 'update',
      lastUpdateAt: expect.any(Date),
    });
  });

  it('posts only what follows the outcome call, keeping earlier charts', async () => {
    const monitor = create();
    const spec: ChartSpec = {
      type: 'bar',
      data: [{ x: 'a', y: 1 }],
      series: [{ key: 'y' }],
      xKey: 'x',
    };
    answer('The launch happened [1].', 'update', [
      { type: 'response', data: 'Reading storage first.' },
      {
        type: 'tool_call_started',
        data: { toolCallId: 't1', toolType: 'monitor_ls', status: 'running' },
      },
      {
        type: 'tool_call_success',
        data: { toolCallId: 't1', status: 'success' },
      },
      { type: 'chart_spec', data: { chartId: 'c1', spec } },
      { type: 'chart_placement', data: { placementId: 'p1', chartId: 'c1' } },
      { type: 'response', data: 'Storage is current. Posting the update.' },
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 't2',
          toolType: 'set_check_outcome',
          status: 'running',
          attrs: { outcome: 'update', query: 'It is update' },
        },
      },
      {
        type: 'tool_call_success',
        data: { toolCallId: 't2', status: 'success' },
      },
    ] as AgentEmitEvent[]);

    await runner.runMonitorCheck(monitor.id, 'cron');

    const [check] = checks();
    const [update] = messagesOf(monitor.chatId);
    const chart = '```yaawc:chart\n{"id":"p1","chartId":"c1"}\n```';
    const link = JSON.stringify({
      id: check.id,
      monitorId: monitor.id,
      checkChatId: check.chatId,
    });
    expect(update.content.trim()).toBe(
      `${chart}\n\nThe launch happened [1].\n\n\`\`\`yaawc:monitor_check\n${link}\n\`\`\``,
    );
    expect(JSON.parse(update.metadata as string).chartSpecs).toEqual({
      c1: spec,
    });

    const transcript = messagesOf(check.chatId!).at(-1)!.content;
    for (const kept of [
      'Reading storage first.',
      '"type":"monitor_ls"',
      chart,
      'Storage is current. Posting the update.',
      '"type":"set_check_outcome"',
      'The launch happened [1].',
    ])
      expect(transcript).toContain(kept);
  });

  it('defaults to silent and flags a check that never set an outcome', async () => {
    const monitor = create();
    answer('I looked around.');

    const result = await runner.runMonitorCheck(monitor.id, 'cron');

    expect(result?.status).toBe('silent');
    expect(checks()[0]).toMatchObject({
      status: 'silent',
      noOutcome: true,
      outcomeReason: null,
    });
    expect(messagesOf(monitor.chatId)).toEqual([]);
  });

  it('records a failed check without touching the main chat', async () => {
    const monitor = create();
    agent.script = async (_run, emit) =>
      emit({ type: 'agent_error', data: 'model exploded' });

    const result = await runner.runMonitorCheck(monitor.id, 'cron');

    expect(result?.status).toBe('error');
    const [check] = checks();
    expect(check).toMatchObject({ status: 'error', error: 'model exploded' });
    expect(chatRow(check.chatId!)).toMatchObject({
      activeRunMessageId: null,
      lastRunStatus: 'errored',
    });
    expect(messagesOf(check.chatId!).at(-1)?.content).toBe(
      '**Monitor check failed:** model exploded',
    );
    expect(messagesOf(monitor.chatId)).toEqual([]);
    expect(service.getMonitor(monitor.id)).toMatchObject({
      lastCheckStatus: 'error',
      lastCheckError: 'model exploded',
    });
  });

  it('skips a check while the main chat has a live run', async () => {
    const monitor = create();
    testDb
      .update(schema.chats)
      .set({ activeRunMessageId: 'u1' })
      .where(eq(schema.chats.id, monitor.chatId))
      .run();

    const result = await runner.runMonitorCheck(monitor.id, 'cron');

    expect(result?.status).toBe('skipped');
    expect(checks()).toEqual([
      expect.objectContaining({
        status: 'skipped',
        skipReason: 'main chat busy',
        chatId: null,
      }),
    ]);
    expect(agent.runs).toEqual([]);
    expect(service.getMonitor(monitor.id).lastCheckStatus).toBe('skipped');
  });

  it('allows one check per monitor at a time', async () => {
    const monitor = create();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    agent.script = async (_run, emit) => {
      await held;
      emit({ type: 'agent_end' });
    };

    const first = runner.startMonitorCheck(monitor.id, 'manual');

    expect(first.status).toBe('running');
    expect(() => runner.startMonitorCheck(monitor.id, 'manual')).toThrow(
      runner.MonitorCheckUnavailableError,
    );
    expect(await runner.runMonitorCheck(monitor.id, 'cron')).toBeNull();
    expect(checks()).toHaveLength(1);

    release();
    await vi.waitFor(() => expect(checks()[0].status).toBe('silent'));
    answer('Again.');
    expect((await runner.runMonitorCheck(monitor.id, 'cron'))?.status).toBe(
      'silent',
    );
  });

  describe('one-off checks', () => {
    const pending = (monitorId: string, nextCheckAt: Date | null) =>
      testDb
        .update(schema.monitors)
        .set({ oneOffChecks: true, nextCheckAt, nextCheckReason: 'Game over' })
        .where(eq(schema.monitors.id, monitorId))
        .run();

    const busy = (chatId: string) =>
      testDb
        .update(schema.chats)
        .set({ activeRunMessageId: 'u1' })
        .where(eq(schema.chats.id, chatId))
        .run();

    it('runs a due one-off check, telling the agent why, and clears it', async () => {
      const monitor = create();
      pending(monitor.id, new Date('2026-12-20T21:30:00Z'));
      answer('Final: 3-2.', 'update');

      const result = await runner.runMonitorCheck(monitor.id, 'once');

      expect(result?.status).toBe('update');
      const [check] = checks();
      expect(check).toMatchObject({
        trigger: 'once',
        status: 'update',
        oneOffReason: 'Game over',
      });
      expect(messagesOf(check.chatId!)[0].content).toBe(
        'Run the one-off check for monitor "Launch watch" scheduled for 2026-12-20T22:30:00+01:00: Game over',
      );
      expect(service.getMonitor(monitor.id)).toMatchObject({
        nextCheckAt: null,
        nextCheckReason: null,
      });
    });

    it('retries without moving it while the main chat is busy', async () => {
      const monitor = create();
      const due = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
      pending(monitor.id, due);
      busy(monitor.chatId);
      cronJobs.registerCronJob.mockClear();

      expect(await runner.runMonitorCheck(monitor.id, 'once')).toBeNull();

      expect(checks()).toEqual([]);
      expect(service.getMonitor(monitor.id)).toMatchObject({
        nextCheckAt: due,
        nextCheckReason: 'Game over',
      });
      const [key, at] = cronJobs.registerCronJob.mock.calls[0];
      expect(key).toBe(`monitor-once:${monitor.id}`);
      expect((at as Date).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    });

    it('drops one over an hour late and logs it as skipped', async () => {
      const monitor = create();
      pending(monitor.id, new Date(Date.now() - 61 * 60_000));
      busy(monitor.chatId);

      expect((await runner.runMonitorCheck(monitor.id, 'once'))?.status).toBe(
        'skipped',
      );

      expect(checks()).toEqual([
        expect.objectContaining({
          trigger: 'once',
          status: 'skipped',
          skipReason: 'main chat busy',
          oneOffReason: 'Game over',
        }),
      ]);
      expect(service.getMonitor(monitor.id).nextCheckAt).toBeNull();
    });

    it('does nothing when none is pending', async () => {
      const monitor = create();
      pending(monitor.id, null);

      expect(await runner.runMonitorCheck(monitor.id, 'once')).toBeNull();
      expect(checks()).toEqual([]);
    });
  });

  it('runs only active monitors', async () => {
    const monitor = create();
    service.applyMonitorChange(
      monitor.id,
      { status: 'paused' },
      { actor: 'user', source: 'ui', reason: null, checkId: null },
    );

    expect(await runner.runMonitorCheck(monitor.id, 'cron')).toBeNull();
    expect(() => runner.startMonitorCheck(monitor.id, 'manual')).toThrow(
      'The monitor is paused.',
    );
    expect(await runner.runMonitorCheck('missing', 'cron')).toBeNull();
    expect(checks()).toEqual([]);
  });
});
