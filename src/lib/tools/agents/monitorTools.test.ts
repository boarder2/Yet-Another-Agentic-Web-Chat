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
let runStore: typeof import('@/lib/skills/runStore');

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
  runStore = await import('@/lib/skills/runStore');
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
    schema.monitorChecks,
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
    { context: { monitor, runId: 'run-1' }, toolCallId: 'call-1' },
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

describe('monitor_checks', () => {
  type Check = typeof schema.monitorChecks.$inferInsert;

  const seedCheck = (monitorId: string, values: Partial<Check> = {}) =>
    testDb
      .insert(schema.monitorChecks)
      .values({ monitorId, trigger: 'cron', status: 'silent', ...values })
      .returning()
      .get();

  /** A finished check with its transcript, stored as a check run stores it. */
  const seedTranscript = (
    monitorId: string,
    answer: string,
    outputs: string[] = [],
    values: Partial<Check> = {},
  ) => {
    const chatId = crypto.randomUUID();
    testDb
      .insert(schema.chats)
      .values({
        id: chatId,
        title: 'check',
        createdAt: Date.now(),
        focusMode: 'webSearch',
        monitorId,
        monitorRole: 'check',
      })
      .run();
    testDb
      .insert(schema.messages)
      .values([
        { chatId, messageId: 'u', role: 'user', content: 'Run the check.' },
        { chatId, messageId: 'a', role: 'assistant', content: answer },
        ...outputs.map((content, i) => ({
          chatId,
          messageId: `s${i}`,
          role: 'system' as const,
          content,
          metadata: JSON.stringify({
            kind: 'url_fetch',
            invoker: 'agent',
            parentMessageId: 'a',
          }),
        })),
      ])
      .run();
    return seedCheck(monitorId, { chatId, ...values });
  };

  const checks = (
    monitor: { id: string; chatId: string },
    args: Record<string, unknown>,
  ) =>
    invoke(tools.monitorChecksTool, args, {
      id: monitor.id,
      mainChatId: monitor.chatId,
      mode: 'interactive',
    });

  /** The JSON rows of one section of a `list` result. */
  const rowsOf = (result: string, title: string) =>
    (result.split(`## ${title}\n`)[1] ?? '')
      .split('\n\n')[0]
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  const nextOffset = (result: string) => {
    const match = /offset (\d+)\.\]?$/.exec(result);
    return match ? Number(match[1]) : undefined;
  };

  it('lists checks newest first with why each ended as it did', async () => {
    const monitor = service.applyMonitorChange(
      create().id,
      { timezone: 'America/New_York' },
      { actor: 'user', source: 'ui', reason: null, checkId: null },
    );
    const silent = seedTranscript(monitor.id, 'Nothing new.', [], {
      outcomeReason: 'Same date as before',
      filesChanged: ['state.md'],
      startedAt: new Date('2026-01-01T12:00:00Z'),
    });
    const skipped = seedCheck(monitor.id, {
      status: 'skipped',
      skipReason: 'Main chat was busy',
      startedAt: new Date('2026-01-01T15:00:00Z'),
    });
    const failed = seedCheck(monitor.id, {
      trigger: 'once',
      status: 'error',
      error: 'Model unavailable',
      oneOffReason: 'After the game',
      startedAt: new Date('2026-01-01T14:00:00Z'),
    });
    const undecided = seedCheck(monitor.id, {
      noOutcome: true,
      startedAt: new Date('2026-01-01T13:00:00Z'),
    });

    const result = await checks(monitor, { action: 'list' });
    const rows = rowsOf(result, 'Checks');

    expect(rows.map((row) => row.id)).toEqual([
      skipped.id,
      failed.id,
      undecided.id,
      silent.id,
    ]);
    expect(rows[0]).toMatchObject({
      status: 'skipped',
      skipReason: 'Main chat was busy',
      transcriptAvailable: false,
    });
    expect(rows[1]).toMatchObject({
      trigger: 'once',
      status: 'error',
      error: 'Model unavailable',
      oneOffReason: 'After the game',
    });
    expect(rows[2]).toMatchObject({ status: 'silent', noOutcome: true });
    expect(rows[3]).toMatchObject({
      trigger: 'cron',
      status: 'silent',
      outcomeReason: 'Same date as before',
      filesChanged: ['state.md'],
      transcriptAvailable: true,
    });
    // Noon UTC, in the monitor's zone.
    expect(rows[3].time).toMatch(/^2026-01-01T07:00:00.*-05:00$/);
    expect(result).toContain('America/New_York');
  });

  it('pages the check log until every check was listed once', async () => {
    const monitor = create();
    const expected = Array.from(
      { length: 45 },
      (_, i) =>
        seedCheck(monitor.id, {
          startedAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
        }).id,
    ).reverse();

    const seen: unknown[] = [];
    let offset: number | undefined = 0;
    let pages = 0;
    while (offset !== undefined && pages < 10) {
      const result = await checks(monitor, { action: 'list', offset });
      const ids = rowsOf(result, 'Checks').map((row) => row.id);
      expect(ids.length).toBeLessThan(expected.length);
      seen.push(...ids);
      offset = nextOffset(result);
      pages++;
    }

    expect(seen).toEqual(expected);
  });

  it('bounds and pages changes and proposals too', async () => {
    const monitor = create();
    for (let i = 0; i < 25; i++) {
      service.applyMonitorChange(
        monitor.id,
        { cronExpression: `${i + 1} * * * *` },
        {
          actor: 'agent',
          source: 'check_auto',
          reason: `Change ${i}`,
          checkId: null,
        },
      );
      testDb
        .insert(schema.monitorProposals)
        .values({
          monitorId: monitor.id,
          checkId: 'gone',
          changes: { prompt: 'x' },
          reason: `Proposal ${i}`,
          baseRevision: 1,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
        })
        .run();
    }

    const first = await checks(monitor, { action: 'list' });
    const second = await checks(monitor, {
      action: 'list',
      offset: nextOffset(first),
    });

    const reasons = (title: string) => {
      const pages = [first, second].map((page) => rowsOf(page, title));
      expect(pages[0].length).toBeLessThan(25);
      return pages.flat().map((row) => row.reason);
    };
    const newestFirst = (label: string) =>
      Array.from({ length: 25 }, (_, i) => `${label} ${24 - i}`);
    // The creation revision has no reason.
    expect(reasons('Applied changes')).toEqual([
      ...newestFirst('Change'),
      undefined,
    ]);
    expect(reasons('Proposals')).toEqual(newestFirst('Proposal'));
    expect(nextOffset(second)).toBeUndefined();
    // The oldest change of a page is still described against its predecessor.
    expect(
      rowsOf(first, 'Applied changes').every(
        (row) => (row.changes as string[]).length === 1,
      ),
    ).toBe(true);
  });

  it('still lists the changes and proposals of a purged check', async () => {
    const monitor = create();
    const config = {
      ...checkMode(monitor.id, monitor.chatId),
      checkId: 'purged-check',
    };
    await invoke(
      tools.changeMonitorTool,
      { cron: '*/5 * * * *', reason: 'Launch is close' },
      config,
    );
    await invoke(
      tools.changeMonitorTool,
      { cron: '0 9 * * *', reason: 'Nothing moves hourly' },
      config,
    );

    const result = await checks(monitor, { action: 'list' });

    expect(rowsOf(result, 'Checks')).toEqual([]);
    expect(rowsOf(result, 'Applied changes')[0]).toMatchObject({
      revision: 2,
      actor: 'agent',
      source: 'check_auto',
      reason: 'Nothing moves hourly',
      checkId: 'purged-check',
      changes: [expect.stringMatching(/hourly at :00.* → daily 09:00/)],
    });
    // The later change outdated the proposal, as the main chat shows it.
    expect(rowsOf(result, 'Proposals')).toEqual([
      expect.objectContaining({
        status: 'stale',
        reason: 'Launch is close',
        checkId: 'purged-check',
        changes: { cronExpression: '*/5 * * * *' },
      }),
    ]);
  });

  it('says how much of a long reason it left out, and reads it in full', async () => {
    const monitor = create();
    const reason = `${'r'.repeat(5_000)}END`;
    const check = seedCheck(monitor.id, { outcomeReason: reason });

    const [row] = rowsOf(await checks(monitor, { action: 'list' }), 'Checks');
    const listed = String(row.outcomeReason);
    const kept = /^r+/.exec(listed)![0].length;
    expect(kept).toBeLessThan(5_000);
    expect(listed).toContain(`${reason.length - kept} more characters`);

    expect(
      await checks(monitor, { action: 'read', checkId: check.id }),
    ).toContain(reason);
  });

  it('reads the answer, tool calls, and stored outputs without thinking', async () => {
    const monitor = create();
    const toolCall = {
      id: 't1',
      type: 'url_fetch',
      status: 'success',
      query: 'https://launch.test',
    };
    const check = seedTranscript(
      monitor.id,
      `<think>secret plan\n\n\`\`\`yaawc:tool_call\n${JSON.stringify(toolCall)}\n\`\`\`\n\nmore secrets</think>The date is unchanged.`,
      ['Launch page: May 4', 'Second page'],
      { outcomeReason: 'Same date' },
    );

    const result = await checks(monitor, {
      action: 'read',
      checkId: check.id,
    });

    expect(result).toContain('Same date');
    expect(result).toContain('The date is unchanged.');
    expect(result).toContain('url_fetch');
    expect(result).toContain('https://launch.test');
    expect(result).toContain('Launch page: May 4');
    expect(result.indexOf('Second page')).toBeGreaterThan(
      result.indexOf('Launch page: May 4'),
    );
    expect(result).not.toContain('secret');
    expect(result).not.toContain('think>');
    expect(result).not.toContain('yaawc:');
    expect(nextOffset(result)).toBeUndefined();
  });

  it('says which tool activity a transcript cannot show', async () => {
    const monitor = create();
    const check = seedTranscript(monitor.id, 'Nothing new.');

    expect(
      await checks(monitor, { action: 'read', checkId: check.id }),
    ).toMatch(/## Tool calls\nDeep research.*not listed.*may have failed/);
  });

  it('points to the proposal card for a clipped proposed prompt', async () => {
    const monitor = create();
    service.createProposal(monitor, {
      checkId: 'gone',
      changes: { prompt: 'p'.repeat(2_500) },
      reason: 'Broader scope',
    });

    const [row] = rowsOf(
      await checks(monitor, { action: 'list' }),
      'Proposals',
    );
    expect((row.changes as { prompt: string }).prompt).toMatch(
      /more characters; the full text is on the proposal card in this chat\]$/,
    );
  });

  it('leaves out thinking that was cut off before it closed', async () => {
    const monitor = create();
    const check = seedTranscript(monitor.id, 'Same date.<think>secret plan');

    const result = await checks(monitor, {
      action: 'read',
      checkId: check.id,
    });
    expect(result).toContain('Same date.');
    expect(result).not.toContain('secret');
  });

  it('pages a long transcript without losing a character', async () => {
    const monitor = create();
    // Two UTF-16 units each, at both parities, so a cut can fall inside one.
    const outputs = ['🚀'.repeat(30_000), `x${'🛰'.repeat(30_000)}`];
    const check = seedTranscript(monitor.id, 'Done.', outputs);

    let text = '';
    let offset: number | undefined = 0;
    let pages = 0;
    while (offset !== undefined && pages < 50) {
      const result = await checks(monitor, {
        action: 'read',
        checkId: check.id,
        offset,
      });
      expect(result.length).toBeLessThan(25_000);
      expect(result.isWellFormed()).toBe(true);
      const next = nextOffset(result);
      const body =
        next === undefined
          ? result
          : result.slice(0, result.lastIndexOf('\n\n['));
      if (next !== undefined) {
        expect(next).toBe(offset + body.length);
        expect(result.slice(body.length)).toMatch(/of \d+\. For the rest/);
      }
      text += body;
      offset = next;
      pages++;
    }

    expect(pages).toBeGreaterThan(1);
    for (const output of outputs) expect(text).toContain(output);
    expect(
      await checks(monitor, {
        action: 'read',
        checkId: check.id,
        offset: text.length,
      }),
    ).toMatch(/^Error: .*past the end/);
  });

  it("does not tell another monitor's check from an unknown one", async () => {
    const monitor = create();
    const foreign = seedTranscript(create().id, 'Foreign answer', ['Foreign']);

    const result = await checks(monitor, {
      action: 'read',
      checkId: foreign.id,
    });

    expect(result).toMatch(/^Error: .*no check with that id.*purged/);
    expect(result).toBe(
      await checks(monitor, { action: 'read', checkId: 'no-such-check' }),
    );
    expect(rowsOf(await checks(monitor, { action: 'list' }), 'Checks')).toEqual(
      [],
    );
  });

  it('explains a check that has no transcript to read', async () => {
    const monitor = create();
    const skipped = seedCheck(monitor.id, {
      status: 'skipped',
      skipReason: 'Main chat was busy',
    });
    const running = seedTranscript(monitor.id, 'Half an ans', [], {
      status: 'running',
    });

    const read = (checkId?: string) =>
      checks(monitor, { action: 'read', checkId });
    const skippedResult = await read(skipped.id);
    expect(skippedResult).toContain('Main chat was busy');
    expect(skippedResult).toMatch(/skipped.*no transcript/);
    const runningResult = await read(running.id);
    expect(runningResult).toContain('still running');
    expect(runningResult).not.toContain('Half an ans');
    expect(await read()).toMatch(/^Error: checkId is required/);
    expect(await read(' ')).toMatch(/^Error: checkId is required/);
  });

  it('is refused in a check and outside a monitor', async () => {
    const monitor = create();
    const check = seedTranscript(monitor.id, 'Private answer');

    for (const config of [checkMode(monitor.id, monitor.chatId), undefined])
      for (const args of [
        { action: 'list' },
        { action: 'read', checkId: check.id },
      ])
        expect(await invoke(tools.monitorChecksTool, args, config)).toMatch(
          /^Error: .*only available in a conversation/,
        );
  });

  it('stores nothing in the main chat', async () => {
    const monitor = create();
    const check = seedTranscript(monitor.id, 'Done.', ['Page text']);
    // With a run context, a persisted tool output would become a row.
    runStore.setRunContext('run-1', {
      chatId: monitor.chatId,
      parentMessageId: 'msg-1',
    });
    try {
      await checks(monitor, { action: 'list' });
      expect(
        await checks(monitor, { action: 'read', checkId: check.id }),
      ).toContain('Page text');
      expect(mainChatContent(monitor.chatId)).toEqual([]);

      // The same context does store the output of a tool that persists.
      const ls = tools
        .monitorTools('interactive')
        .find((t) => t.name === 'monitor_ls')!;
      await invoke(
        ls,
        {},
        {
          id: monitor.id,
          mainChatId: monitor.chatId,
          mode: 'interactive',
        },
      );
      expect(mainChatContent(monitor.chatId)).toHaveLength(1);
    } finally {
      runStore.cleanupSkillsForRun('run-1');
    }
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
