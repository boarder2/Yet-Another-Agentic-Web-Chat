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
import {
  createAgentRunConfig,
  encodeAgentRunConfig,
  type AgentMonitorConfig,
} from '@/lib/search/agentRunConfig';
import { clockInZone } from '@/lib/clock';
import { DateTime } from 'luxon';

const interrupt = vi.fn();
const startMonitorCheck = vi.fn();
const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
const dataDir = mkdtempSync(join(tmpdir(), 'yaawc-monitor-tools-'));

let tools: typeof import('./monitorTools');
let service: typeof import('@/lib/monitors/service');
let outcome: typeof import('@/lib/monitors/outcome');

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dataDir);
  vi.doMock('@/lib/db', () => ({ default: testDb, sqlite }));
  vi.doMock('@/lib/scheduledTasks/cronJobs', () => ({
    registerCronJob: vi.fn(),
    unregisterCronJob: vi.fn(),
  }));
  vi.doMock('@/lib/monitors/runner', () => ({
    runMonitorCheck: vi.fn(),
    startMonitorCheck,
  }));
  vi.doMock('@langchain/langgraph', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@langchain/langgraph')>()),
    interrupt,
  }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  tools = await import('./monitorTools');
  service = await import('@/lib/monitors/service');
  outcome = await import('@/lib/monitors/outcome');
});

afterAll(() => {
  sqlite.close();
  rmSync(dataDir, { recursive: true, force: true });
  vi.doUnmock('@/lib/db');
  vi.doUnmock('@/lib/scheduledTasks/cronJobs');
  vi.doUnmock('@/lib/monitors/runner');
  vi.doUnmock('@langchain/langgraph');
  vi.unstubAllEnvs();
});

beforeEach(() => {
  interrupt.mockReset();
  startMonitorCheck.mockReset();
  for (const table of [
    schema.monitors,
    schema.monitorRevisions,
    schema.monitorProposals,
    schema.chats,
    schema.messages,
  ])
    testDb.delete(table).run();
});

const create = () =>
  service.createMonitor({
    title: 'Launch watch',
    prompt: 'Watch the launch',
    cronExpression: '0 * * * *',
    timezone: 'UTC',
    chatModel: { provider: 'test', name: 'test-model' },
    systemModel: null,
    workspaceId: null,
  });

async function invoke(
  tool: { name: string },
  args: Record<string, unknown>,
  monitor?: AgentMonitorConfig,
): Promise<string> {
  const result = (await (
    tool as unknown as {
      invoke(input: unknown, config: unknown): Promise<{ content: unknown }>;
    }
  ).invoke(
    { type: 'tool_call', name: tool.name, id: 'call-1', args },
    { context: { monitor }, toolCallId: 'call-1' },
  )) as { content: unknown };
  return String(result.content);
}

const checkMode = (monitorId: string, mainChatId: string) => ({
  id: monitorId,
  mainChatId,
  mode: 'check' as const,
  checkId: 'check-1',
});

const mainChatContent = (chatId: string) =>
  testDb
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.chatId, chatId))
    .all()
    .map((m) => m.content);

describe('set_check_outcome', () => {
  it('records the outcome once and refuses a second call', async () => {
    const config = checkMode('m1', 'chat-1');

    expect(
      await invoke(
        tools.setCheckOutcomeTool,
        { outcome: 'update', reason: 'New launch date' },
        config,
      ),
    ).toContain('Outcome recorded: update');
    expect(
      await invoke(
        tools.setCheckOutcomeTool,
        { outcome: 'silent', reason: 'Changed my mind' },
        config,
      ),
    ).toContain('can only be set once');
    expect(outcome.takeCheckOutcome('check-1')).toEqual({
      outcome: 'update',
      reason: 'New launch date',
    });
  });

  it('is refused outside a check', async () => {
    expect(
      await invoke(tools.setCheckOutcomeTool, {
        outcome: 'silent',
        reason: 'x',
      }),
    ).toMatch(/^Error: .*only available during a monitor check/);
  });
});

describe('schedule_one_off_check', () => {
  it('refuses while one-off checks are off', async () => {
    const monitor = create();

    expect(
      await invoke(
        tools.scheduleOneOffCheckTool,
        { action: 'schedule', at: '2099-01-01T00:00', reason: 'x' },
        checkMode(monitor.id, monitor.chatId),
      ),
    ).toBe('Error: One-off checks are off for this monitor.');
  });

  it("reads a time without an offset in the monitor's zone, and cancels", async () => {
    const monitor = service.applyMonitorChange(
      create().id,
      { oneOffChecks: true, timezone: 'America/New_York' },
      { actor: 'user', source: 'ui', reason: null, checkId: null },
    );
    const local = DateTime.now()
      .setZone('America/New_York')
      .plus({ days: 1 })
      .set({ hour: 22, minute: 30, second: 0, millisecond: 0 });
    const config = checkMode(monitor.id, monitor.chatId);

    const result = await invoke(
      tools.scheduleOneOffCheckTool,
      {
        action: 'schedule',
        at: local.toFormat("yyyy-MM-dd'T'HH:mm"),
        reason: 'After the game',
      },
      config,
    );

    expect(result).toContain(
      `scheduled for ${local.toISO({ suppressMilliseconds: true })} (America/New_York)`,
    );
    expect(service.getMonitor(monitor.id)).toMatchObject({
      nextCheckAt: local.toJSDate(),
      nextCheckReason: 'After the game',
    });

    await invoke(tools.scheduleOneOffCheckTool, { action: 'cancel' }, config);
    expect(service.getMonitor(monitor.id).nextCheckAt).toBeNull();
  });
});

describe('change_monitor', () => {
  it('applies a reducing change in a check and posts a notice', async () => {
    const monitor = create();

    const result = await invoke(
      tools.changeMonitorTool,
      { cron: '0 9 * * *', reason: 'Nothing moves hourly' },
      checkMode(monitor.id, monitor.chatId),
    );

    expect(result).toContain('Applied');
    expect(service.getMonitor(monitor.id)).toMatchObject({
      cronExpression: '0 9 * * *',
      revision: 2,
    });
    const [revision] = testDb
      .select()
      .from(schema.monitorRevisions)
      .where(eq(schema.monitorRevisions.revision, 2))
      .all();
    expect(revision).toMatchObject({
      actor: 'agent',
      source: 'check_auto',
      reason: 'Nothing moves hourly',
      checkId: 'check-1',
    });
    const [notice] = mainChatContent(monitor.chatId);
    expect(notice).toContain('```yaawc:monitor_notice\n');
    expect(notice).toContain(
      JSON.stringify({
        id: `${monitor.id}:2`,
        monitorId: monitor.id,
        revision: 2,
        change: {
          from: { cronExpression: '0 * * * *' },
          to: { cronExpression: '0 9 * * *' },
        },
        reason: 'Nothing moves hourly',
        checkId: 'check-1',
      }),
    );
    expect(
      testDb
        .select()
        .from(schema.chats)
        .where(eq(schema.chats.id, monitor.chatId))
        .get()?.lastRunViewed,
    ).toBe(0);
  });

  it('turns a non-reducing change in a check into a proposal', async () => {
    const monitor = create();

    const result = await invoke(
      tools.changeMonitorTool,
      { cron: '*/5 * * * *', status: 'paused', reason: 'Launch is close' },
      checkMode(monitor.id, monitor.chatId),
    );

    expect(result).toContain('Proposal created');
    expect(service.getMonitor(monitor.id)).toMatchObject({
      cronExpression: '0 * * * *',
      status: 'active',
      revision: 1,
    });
    const [proposal] = testDb.select().from(schema.monitorProposals).all();
    expect(proposal).toMatchObject({
      monitorId: monitor.id,
      checkId: 'check-1',
      changes: { cronExpression: '*/5 * * * *', status: 'paused' },
      reason: 'Launch is close',
      baseRevision: 1,
      status: 'pending',
    });
    expect(mainChatContent(monitor.chatId)).toEqual([
      expect.stringContaining(
        '```yaawc:monitor_proposal\n' +
          JSON.stringify({ id: proposal.id, monitorId: monitor.id }),
      ),
    ]);
  });

  describe('in an interactive turn', () => {
    const interactive = (monitor: { id: string; chatId: string }) => ({
      id: monitor.id,
      mainChatId: monitor.chatId,
      mode: 'interactive' as const,
    });
    const args = {
      prompt: 'Watch the landing too',
      cron: '0 9 * * *',
      timezone: 'Europe/Berlin',
      reason: 'User asked',
    };

    it('asks for approval and applies an accepted change as the user', async () => {
      const monitor = create();
      interrupt.mockReturnValue({ decision: 'accept' });

      const result = await invoke(
        tools.changeMonitorTool,
        args,
        interactive(monitor),
      );

      expect(interrupt).toHaveBeenCalledWith({
        kind: 'monitor_change',
        toolCallId: 'call-1',
        markupKey: 'User asked',
        payload: {
          op: 'change',
          monitorId: monitor.id,
          title: 'Launch watch',
          reason: 'User asked',
          change: {
            from: {
              prompt: 'Watch the launch',
              cronExpression: '0 * * * *',
              timezone: 'UTC',
            },
            to: {
              prompt: 'Watch the landing too',
              cronExpression: '0 9 * * *',
              timezone: 'Europe/Berlin',
            },
          },
          cadence: { from: 'hourly at :00', to: 'daily 09:00' },
          createdAt: expect.any(Number),
        },
        snapshot: { revision: 1 },
      });
      expect(result).toContain("Applied with the user's approval");
      expect(service.getMonitor(monitor.id)).toMatchObject({
        prompt: 'Watch the landing too',
        cronExpression: '0 9 * * *',
        timezone: 'Europe/Berlin',
        revision: 2,
      });
      expect(
        testDb
          .select()
          .from(schema.monitorRevisions)
          .where(eq(schema.monitorRevisions.revision, 2))
          .get(),
      ).toMatchObject({
        actor: 'user',
        source: 'chat_approval',
        reason: 'User asked',
        checkId: null,
      });
      // A change the user approved needs no notice.
      expect(mainChatContent(monitor.chatId)).toEqual([]);
    });

    it('applies nothing when the user declines', async () => {
      const monitor = create();
      interrupt.mockReturnValue({
        decision: 'reject',
        freeformText: 'Keep it hourly',
      });

      expect(
        await invoke(tools.changeMonitorTool, args, interactive(monitor)),
      ).toBe(
        'The user declined the change: Keep it hourly. Nothing was applied.',
      );
      expect(service.getMonitor(monitor.id).revision).toBe(1);
    });

    it('applies nothing when the approval went stale', async () => {
      const monitor = create();
      interrupt.mockReturnValue({
        __stale: true,
        reason: 'Monitor "Launch watch" changed since the change was proposed.',
      });

      expect(
        await invoke(tools.changeMonitorTool, args, interactive(monitor)),
      ).toMatch(/^Monitor "Launch watch" changed .* Nothing was applied/);
      expect(service.getMonitor(monitor.id).revision).toBe(1);
    });

    it('applies a reducing change without asking', async () => {
      const monitor = create();

      const result = await invoke(
        tools.changeMonitorTool,
        { status: 'paused', reason: 'User is away' },
        interactive(monitor),
      );

      expect(interrupt).not.toHaveBeenCalled();
      expect(result).toContain('Applied');
      expect(
        testDb
          .select()
          .from(schema.monitorRevisions)
          .where(eq(schema.monitorRevisions.revision, 2))
          .get(),
      ).toMatchObject({ actor: 'agent', source: 'interactive_auto' });
      expect(mainChatContent(monitor.chatId)).toEqual([
        expect.stringContaining('```yaawc:monitor_notice\n'),
      ]);
    });
  });

  it('reports a change that changes nothing', async () => {
    const monitor = create();

    expect(
      await invoke(
        tools.changeMonitorTool,
        { cron: '0 * * * *', status: 'active', reason: 'Same' },
        checkMode(monitor.id, monitor.chatId),
      ),
    ).toContain('Nothing changed');
    expect(service.getMonitor(monitor.id).revision).toBe(1);
    expect(mainChatContent(monitor.chatId)).toEqual([]);
  });

  it('returns validation problems as results', async () => {
    const monitor = create();
    const config = checkMode(monitor.id, monitor.chatId);

    for (const [args, message] of [
      [{ reason: 'x' }, 'specify at least one'],
      [{ cron: 'not cron', reason: 'x' }, 'Invalid cron expression'],
      [{ timezone: 'Mars/Base', reason: 'x' }, 'Invalid timezone'],
      [{ prompt: '  ', reason: 'x' }, 'Prompt must not be empty'],
      [{ status: 'paused', reason: ' ' }, 'give a reason'],
    ] as const) {
      expect(await invoke(tools.changeMonitorTool, args, config)).toMatch(
        new RegExp(`^Error: .*${message}`),
      );
    }
    expect(
      await invoke(tools.changeMonitorTool, { status: 'paused', reason: 'x' }),
    ).toMatch(/^Error: /);
    expect(service.getMonitor(monitor.id).revision).toBe(1);
  });
});

describe('manage_monitors', () => {
  const chatModel = { provider: 'test', name: 'chat-model' };
  const systemModel = { provider: 'test', name: 'system-model' };

  /** The launching chat, with the live run snapshot models are inherited from. */
  const seedLaunchingChat = (workspaceId: string | null) =>
    testDb
      .insert(schema.chats)
      .values({
        id: 'launch-chat',
        title: 'Launching chat',
        createdAt: Date.now(),
        focusMode: 'webSearch',
        files: [],
        workspaceId,
        activeRunConfigSnapshot: encodeAgentRunConfig(
          createAgentRunConfig({
            focusMode: 'webSearch',
            fileIds: [],
            personaInstructions: '',
            methodologyInstructions: '',
            userLocation: null,
            userProfile: null,
            workspaceId,
            isPrivate: false,
            chatId: 'launch-chat',
            messageId: 'msg-1',
            aiMessageId: 'ai-1',
            interactiveSession: true,
            workspaceSuffix: '',
            memoryEnabled: false,
            clock: clockInZone('UTC'),
            chatModelRef: chatModel,
            systemModelRef: systemModel,
            panel: null,
          }),
        ),
      })
      .run();

  const invokeManage = async (
    args: Record<string, unknown>,
    context: Record<string, unknown> = {},
  ) =>
    String(
      (
        (await (
          tools.manageMonitorsTool as unknown as {
            invoke(input: unknown, config: unknown): Promise<unknown>;
          }
        ).invoke(
          { type: 'tool_call', name: 'manage_monitors', id: 'call-1', args },
          {
            context: {
              interactiveSession: true,
              emitter: {},
              isPrivate: false,
              clock: clockInZone('America/Chicago'),
              chatId: 'launch-chat',
              workspaceId: null,
              ...context,
            },
            toolCallId: 'call-1',
          },
        )) as { content: unknown }
      ).content,
    );

  const createArgs = {
    action: 'create',
    title: 'Launch watch',
    prompt: 'Report a new launch date.',
    cron: '0 9 * * *',
  };

  it.each([
    ['a non-interactive run', { interactiveSession: false }],
    ['a run without an emitter', { emitter: undefined }],
  ])('is unavailable in %s', async (_, context) => {
    for (const action of ['list', 'create']) {
      expect(await invokeManage({ ...createArgs, action }, context)).toMatch(
        /requires an interactive session/,
      );
    }
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('is refused in a private chat', async () => {
    for (const action of ['list', 'create']) {
      expect(
        await invokeManage({ ...createArgs, action }, { isPrivate: true }),
      ).toMatch(/unavailable in private chats/);
    }
    expect(interrupt).not.toHaveBeenCalled();
  });

  it('lists monitors with their cadence and chat', async () => {
    expect(await invokeManage({ action: 'list' })).toBe(
      'No monitors exist yet.',
    );
    const monitor = create();

    expect(JSON.parse(await invokeManage({ action: 'list' }))).toEqual([
      {
        id: monitor.id,
        title: 'Launch watch',
        prompt: 'Watch the launch',
        cron: '0 * * * *',
        cadence: 'hourly at :00',
        timezone: 'UTC',
        status: 'active',
        workspace: null,
        lastCheckAt: null,
        lastCheckStatus: null,
        lastUpdateAt: null,
        chat: `/c/${monitor.chatId}`,
      },
    ]);
  });

  it('returns validation problems as results without asking', async () => {
    seedLaunchingChat(null);
    for (const [args, message] of [
      [{ ...createArgs, title: ' ' }, 'title, prompt, and cron are required'],
      [{ ...createArgs, prompt: '' }, 'title, prompt, and cron are required'],
      [
        { ...createArgs, cron: undefined },
        'title, prompt, and cron are required',
      ],
      [{ ...createArgs, cron: 'not cron' }, 'Invalid cron expression'],
      [{ ...createArgs, timezone: 'Mars/Base' }, 'Invalid timezone'],
    ] as const) {
      expect(await invokeManage(args)).toMatch(
        new RegExp(`^Error: .*${message}`),
      );
    }
    expect(await invokeManage(createArgs, { chatId: 'no-such-chat' })).toMatch(
      /^Error: could not determine this chat's models/,
    );
    expect(interrupt).not.toHaveBeenCalled();
    expect(service.listMonitors()).toEqual([]);
  });

  it("asks for approval, then creates the monitor in the chat's workspace with its models and starts the first check", async () => {
    seedLaunchingChat('ws-1');
    interrupt.mockReturnValue({ decision: 'accept' });

    const result = await invokeManage(createArgs, { workspaceId: 'ws-1' });

    expect(interrupt).toHaveBeenCalledWith({
      kind: 'monitor_change',
      toolCallId: 'call-1',
      markupKey: 'Launch watch',
      payload: {
        op: 'create',
        title: 'Launch watch',
        prompt: 'Report a new launch date.',
        cronExpression: '0 9 * * *',
        timezone: 'America/Chicago',
        oneOffChecks: false,
        cadence: 'daily 09:00',
        chatModel,
        systemModel,
        workspaceId: 'ws-1',
        createdAt: expect.any(Number),
      },
      snapshot: null,
    });
    const [monitor] = service.listMonitors();
    expect(monitor).toMatchObject({
      title: 'Launch watch',
      prompt: 'Report a new launch date.',
      cronExpression: '0 9 * * *',
      timezone: 'America/Chicago',
      chatModel,
      systemModel,
      workspaceId: 'ws-1',
      revision: 1,
    });
    expect(service.listRevisions(monitor.id)).toEqual([
      expect.objectContaining({ actor: 'user', source: 'create' }),
    ]);
    expect(startMonitorCheck).toHaveBeenCalledWith(monitor.id, 'create');
    expect(result).toContain(`(id ${monitor.id})`);
    expect(result).toMatch(
      new RegExp(`\\nMonitor chat: /workspaces/ws-1/c/${monitor.chatId}$`),
    );
  });

  it('creates nothing when the user declines', async () => {
    seedLaunchingChat(null);
    interrupt.mockReturnValue({
      decision: 'reject',
      freeformText: 'Not now',
    });

    expect(await invokeManage(createArgs)).toBe(
      'The user declined the new monitor: Not now. Nothing was applied.',
    );
    expect(service.listMonitors()).toEqual([]);
    expect(startMonitorCheck).not.toHaveBeenCalled();
  });
});
