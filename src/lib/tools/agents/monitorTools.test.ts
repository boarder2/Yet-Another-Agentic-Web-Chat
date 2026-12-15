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
import type { AgentMonitorConfig } from '@/lib/search/agentRunConfig';

const interrupt = vi.fn();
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
  vi.doMock('@/lib/monitors/runner', () => ({ runMonitorCheck: vi.fn() }));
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
