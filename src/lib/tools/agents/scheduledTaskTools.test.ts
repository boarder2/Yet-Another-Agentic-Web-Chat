import { beforeEach, describe, expect, it, vi } from 'vitest';

const langGraphMocks = vi.hoisted(() => ({
  interrupt: vi.fn(),
}));

vi.mock('@langchain/langgraph', async () => {
  const actual = await vi.importActual<typeof import('@langchain/langgraph')>(
    '@langchain/langgraph',
  );
  return { ...actual, interrupt: langGraphMocks.interrupt };
});

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  scheduleFindFirst: vi.fn(),
  scheduleFindMany: vi.fn(),
  workflowFindFirst: vi.fn(),
  workflowFindMany: vi.fn(),
  chatFindFirst: vi.fn(),
  insertCalls: [] as Array<{ table: unknown; row: Record<string, unknown> }>,
  updateCalls: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  deleteCalls: [] as Array<{ table: unknown }>,
}));

vi.mock('@/lib/db', () => {
  const dbMock: Record<string, unknown> = {
    query: {
      schedules: {
        findFirst: mocks.scheduleFindFirst,
        findMany: mocks.scheduleFindMany,
      },
      workflows: {
        findFirst: mocks.workflowFindFirst,
        findMany: mocks.workflowFindMany,
      },
      chats: { findFirst: mocks.chatFindFirst },
    },
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        mocks.insertCalls.push({ table, row });
        return { execute: mocks.execute };
      },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        mocks.updateCalls.push({ table, values });
        return { where: () => ({ execute: mocks.execute }) };
      },
    }),
    delete: (table: unknown) => ({
      where: () => {
        mocks.deleteCalls.push({ table });
        return { execute: mocks.execute };
      },
    }),
    // better-sqlite3 transactions are synchronous; pass the same stub through.
    transaction: (fn: (tx: unknown) => unknown) => fn(dbMock),
  };
  return { default: dbMock };
});

vi.mock('@/lib/db/schema', () => ({
  schedules: {
    id: 'schedules.id',
    workflowId: 'schedules.workflowId',
    enabled: 'schedules.enabled',
  },
  workflows: { id: 'workflows.id', name: 'workflows.name' },
  chats: {
    id: 'chats.id',
    scheduleId: 'chats.scheduleId',
    workflowId: 'chats.workflowId',
  },
}));

const schedulerMocks = vi.hoisted(() => ({
  registerSchedule: vi.fn(),
  rescheduleSchedule: vi.fn(),
  unregisterSchedule: vi.fn(),
}));
vi.mock('@/lib/scheduledTasks/scheduler', () => schedulerMocks);

const runnerMocks = vi.hoisted(() => ({ startScheduleRun: vi.fn() }));
vi.mock('@/lib/scheduledTasks/runner', () => runnerMocks);

import { createAgentRunConfig } from '@/lib/search/agentRunConfig';
import { localClock } from '@/lib/clock';
import { schedules, workflows } from '@/lib/db/schema';
import { manageScheduledTasksTool } from './scheduledTaskTools';

const invokableTool = manageScheduledTasksTool as unknown as {
  invoke(input: unknown, config: unknown): Promise<unknown>;
};

const RUN_CONFIG = createAgentRunConfig({
  focusMode: 'webSearch',
  fileIds: [],
  personaInstructions: '',
  methodologyInstructions: '',
  userLocation: null,
  userProfile: null,
  workspaceId: null,
  isPrivate: false,
  chatId: 'chat-1',
  messageId: 'msg-1',
  aiMessageId: 'ai-1',
  interactiveSession: true,
  workspaceSuffix: '',
  memoryEnabled: false,
  clock: localClock(),
  chatModelRef: { provider: 'openai', name: 'gpt-5' },
  systemModelRef: { provider: 'openai', name: 'gpt-5-mini' },
  panel: null,
});

const makeSchedule = (overrides: Record<string, unknown> = {}) => ({
  id: 'sched-1',
  workflowId: 'wf-1',
  label: 'Morning digest',
  inputValues: {},
  cronExpression: '0 9 * * 1-5',
  timezone: 'Europe/Berlin',
  enabled: 1,
  disabledReason: null,
  lastRunAt: null,
  lastRunStatus: null,
  lastRunError: null,
  lastRunChatId: null,
  retentionMode: null,
  retentionValue: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...overrides,
});

const makeWorkflow = (overrides: Record<string, unknown> = {}) => ({
  id: 'wf-1',
  name: 'Morning digest',
  description: null,
  icon: null,
  prompt: 'Summarize HN top stories.',
  focusMode: 'webSearch',
  chatModel: { provider: 'openai', name: 'gpt-5' },
  systemModel: null,
  selectedSystemPromptIds: [],
  selectedMethodologyId: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...overrides,
});

const invokeTool = async (
  input: Record<string, unknown>,
  contextOverrides: Record<string, unknown> = {},
): Promise<string> => {
  const toolCall = {
    type: 'tool_call',
    name: 'manage_scheduled_tasks',
    id: 'call-1',
    args: input,
  };
  const runtime = {
    context: {
      interactiveSession: true,
      emitter: {},
      clock: localClock(new Date('2026-02-01T08:00:00Z')),
      chatId: 'chat-1',
      ...contextOverrides,
    },
    state: {},
    toolCallId: 'call-1',
    config: {},
    store: null,
    writer: null,
  };
  const result = (await invokableTool.invoke(toolCall, runtime)) as {
    update?: { messages?: Array<{ content?: unknown }> };
  };
  const content = result.update?.messages?.[0]?.content;
  if (typeof content !== 'string') throw new Error('missing tool message');
  return content;
};

const lastInterruptPayload = () => {
  const calls = langGraphMocks.interrupt.mock.calls;
  return calls[calls.length - 1][0] as {
    kind: string;
    markupKey: string;
    payload: Record<string, unknown>;
    snapshot: Record<string, unknown>;
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.execute.mockResolvedValue(undefined);
  mocks.insertCalls.length = 0;
  mocks.updateCalls.length = 0;
  mocks.deleteCalls.length = 0;
  mocks.scheduleFindMany.mockResolvedValue([]);
  mocks.workflowFindMany.mockResolvedValue([]);
  langGraphMocks.interrupt.mockReturnValue({ decision: 'accept' });
  runnerMocks.startScheduleRun.mockResolvedValue({ chatId: 'run-chat-1' });
  mocks.chatFindFirst.mockResolvedValue({
    id: 'chat-1',
    activeRunConfigSnapshot: RUN_CONFIG,
  });
  mocks.workflowFindFirst.mockResolvedValue(makeWorkflow());
});

describe('manage_scheduled_tasks input validation', () => {
  it('rejects create without name/prompt/cron without interrupting', async () => {
    const content = await invokeTool({ action: 'create', name: 'X' });
    expect(content).toContain('required for create');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
    expect(mocks.insertCalls).toHaveLength(0);
  });

  it('rejects an invalid cron expression as a retryable tool result', async () => {
    const content = await invokeTool({
      action: 'create',
      name: 'X',
      prompt: 'Do a thing',
      cron: '99 99 * *',
    });
    expect(content).toContain('not a valid five-field cron');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });

  it('rejects an invalid timezone', async () => {
    const content = await invokeTool({
      action: 'create',
      name: 'X',
      prompt: 'Do a thing',
      cron: '0 9 * * 1-5',
      timezone: 'Mars/Olympus',
    });
    expect(content).toContain('not a valid IANA timezone');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });

  it('requires scheduleId for update/delete/run_now', async () => {
    for (const action of ['update', 'delete', 'run_now']) {
      const content = await invokeTool({ action });
      expect(content).toContain('scheduleId is required');
    }
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });

  it('reports a missing workflow behind the schedule', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    mocks.workflowFindFirst.mockResolvedValue(undefined);
    const content = await invokeTool({
      action: 'delete',
      scheduleId: 'sched-1',
    });
    expect(content).toContain('workflow behind scheduled task');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });

  it('reports a missing schedule for update/delete/run_now', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(undefined);
    const content = await invokeTool({
      action: 'delete',
      scheduleId: 'nope',
    });
    expect(content).toContain('no scheduled task with id "nope"');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });
});

describe('manage_scheduled_tasks list', () => {
  it('shapes joined rows without interrupting', async () => {
    mocks.scheduleFindMany.mockResolvedValue([
      makeSchedule(),
      makeSchedule({
        id: 'sched-2',
        workflowId: 'wf-2',
        label: 'Weekly review',
        enabled: 0,
        disabledReason: 'fill-set invalid',
        lastRunStatus: 'error',
        lastRunAt: new Date('2026-01-02T03:04:05Z'),
        lastRunError: 'boom',
      }),
    ]);
    mocks.workflowFindMany.mockResolvedValue([
      makeWorkflow(),
      makeWorkflow({ id: 'wf-2', name: 'Weekly review' }),
    ]);

    const content = await invokeTool({ action: 'list' });
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();

    const tasks = JSON.parse(content) as Array<Record<string, unknown>>;
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toEqual({
      id: 'sched-1',
      workflowId: 'wf-1',
      name: 'Morning digest',
      prompt: 'Summarize HN top stories.',
      cronExpression: '0 9 * * 1-5',
      timezone: 'Europe/Berlin',
      enabled: true,
      disabledReason: null,
      lastRunStatus: null,
      lastRunAt: null,
      lastRunError: null,
    });
    expect(tasks[1]).toMatchObject({
      id: 'sched-2',
      name: 'Weekly review',
      enabled: false,
      disabledReason: 'fill-set invalid',
      lastRunStatus: 'error',
      lastRunAt: '2026-01-02T03:04:05.000Z',
      lastRunError: 'boom',
    });
  });

  it('says so when no tasks exist', async () => {
    const content = await invokeTool({ action: 'list' });
    expect(content).toContain('No scheduled tasks');
  });
});

describe('manage_scheduled_tasks create', () => {
  it('proposes with chat-inherited defaults and inserts workflow+schedule on accept', async () => {
    // The service re-reads the inserted row before registering the job.
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    const content = await invokeTool({
      action: 'create',
      name: 'Nightly digest',
      prompt: 'Summarize today.',
      cron: '0 22 * * *',
    });

    const { kind, markupKey, payload, snapshot } = lastInterruptPayload();
    expect(kind).toBe('schedule_change');
    // The widget-correlation key the stream driver pushes at tool start.
    expect(markupKey).toBe('Nightly digest');
    expect(payload).toMatchObject({
      action: 'create',
      name: 'Nightly digest',
      prompt: 'Summarize today.',
      cron: '0 22 * * *',
      timezone: localClock().timeZone,
      scheduleSummary: 'daily 22:00',
      chatModel: { provider: 'openai', name: 'gpt-5' },
      systemModel: { provider: 'openai', name: 'gpt-5-mini' },
      enabled: true,
    });
    expect(snapshot).toEqual({ scheduleExists: false, fingerprint: null });

    expect(content).toContain('created');
    expect(mocks.insertCalls).toHaveLength(2);
    const [workflowInsert, scheduleInsert] = mocks.insertCalls;
    expect(workflowInsert.table).toBe(workflows);
    expect(workflowInsert.row).toMatchObject({
      name: 'Nightly digest',
      prompt: 'Summarize today.',
      focusMode: 'webSearch',
      chatModel: { provider: 'openai', name: 'gpt-5' },
      systemModel: { provider: 'openai', name: 'gpt-5-mini' },
      selectedSystemPromptIds: [],
      selectedMethodologyId: null,
      icon: null,
    });
    expect(scheduleInsert.table).toBe(schedules);
    expect(scheduleInsert.row).toMatchObject({
      workflowId: workflowInsert.row.id,
      label: 'Nightly digest',
      inputValues: {},
      cronExpression: '0 22 * * *',
      enabled: 1,
    });
    expect(schedulerMocks.registerSchedule).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid prompt template before interrupting', async () => {
    const content = await invokeTool({
      action: 'create',
      name: 'X',
      prompt: 'Hello {{name',
      cron: '0 9 * * *',
    });
    expect(content).toContain('prompt template is invalid');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });

  it('errors retryably when the chat models cannot be resolved', async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: 'chat-1',
      activeRunConfigSnapshot: null,
    });
    const content = await invokeTool({
      action: 'create',
      name: 'X',
      prompt: 'Do a thing',
      cron: '0 9 * * *',
    });
    expect(content).toContain("could not determine this chat's models");
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });

  it('errors retryably when the chat run-config snapshot is corrupt', async () => {
    mocks.chatFindFirst.mockResolvedValue({
      id: 'chat-1',
      activeRunConfigSnapshot: 'not a valid snapshot',
    });
    const content = await invokeTool({
      action: 'create',
      name: 'X',
      prompt: 'Do a thing',
      cron: '0 9 * * *',
    });
    expect(content).toContain("could not determine this chat's models");
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });
});

describe('manage_scheduled_tasks update', () => {
  const existingUpdate = async () => {
    const schedule = makeSchedule();
    mocks.scheduleFindFirst
      .mockResolvedValueOnce(schedule)
      .mockResolvedValueOnce({ ...schedule, cronExpression: '0 7 * * *' });
    return schedule;
  };

  it('snapshots pre-change state and reschedules after an accepted cron edit', async () => {
    const schedule = await existingUpdate();
    langGraphMocks.interrupt.mockReturnValue({ decision: 'accept' });

    const content = await invokeTool({
      action: 'update',
      scheduleId: schedule.id,
      cron: '0 7 * * *',
    });

    const { markupKey, payload, snapshot } = lastInterruptPayload();
    // Update correlates by schedule id — the driver cannot know the
    // resolved task name.
    expect(markupKey).toBe('sched-1');
    expect(snapshot).toEqual({
      scheduleExists: true,
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(payload).toMatchObject({
      action: 'update',
      scheduleId: 'sched-1',
      workflowId: 'wf-1',
      cron: '0 7 * * *',
      scheduleSummary: 'daily 07:00',
      enabled: true,
    });
    expect(content).toContain('updated successfully');
    const scheduleUpdate = mocks.updateCalls.find((c) => c.table === schedules);
    expect(scheduleUpdate?.values).toMatchObject({
      cronExpression: '0 7 * * *',
    });
    expect(schedulerMocks.rescheduleSchedule).toHaveBeenCalledTimes(1);
  });

  it('renames the workflow without rescheduling when only the name changes', async () => {
    const schedule = await existingUpdate();

    const content = await invokeTool({
      action: 'update',
      scheduleId: schedule.id,
      name: 'Evening digest',
    });

    expect(content).toContain('updated successfully');
    const workflowUpdate = mocks.updateCalls.find((c) => c.table === workflows);
    expect(workflowUpdate?.values).toMatchObject({ name: 'Evening digest' });
    const scheduleUpdate = mocks.updateCalls.find((c) => c.table === schedules);
    expect(scheduleUpdate?.values).toMatchObject({ label: 'Evening digest' });
    // No cron/timezone/enabled change → the in-process job is untouched.
    expect(schedulerMocks.rescheduleSchedule).not.toHaveBeenCalled();
  });

  it('disables the schedule and reschedules on enabled=false', async () => {
    const schedule = await existingUpdate();

    await invokeTool({
      action: 'update',
      scheduleId: schedule.id,
      enabled: false,
    });

    const scheduleUpdate = mocks.updateCalls.find((c) => c.table === schedules);
    expect(scheduleUpdate?.values).toMatchObject({ enabled: 0 });
    expect(schedulerMocks.rescheduleSchedule).toHaveBeenCalledTimes(1);
  });

  it('rejects a prompt edit that breaks the stored fill-set', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());

    const content = await invokeTool({
      action: 'update',
      scheduleId: 'sched-1',
      prompt: '---\ntopic: text\n---\nResearch {{topic}} and summarize.',
    });

    expect(content).toContain('no longer satisfy the prompt template');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
    expect(mocks.updateCalls).toHaveLength(0);
  });

  it('applies nothing on reject and surfaces the user comment', async () => {
    const schedule = await existingUpdate();
    langGraphMocks.interrupt.mockReturnValue({
      decision: 'reject',
      freeformText: 'not today',
    });

    const content = await invokeTool({
      action: 'update',
      scheduleId: schedule.id,
      cron: '0 7 * * *',
    });
    expect(content).toContain('rejected: not today');
    expect(mocks.updateCalls).toHaveLength(0);
    expect(schedulerMocks.rescheduleSchedule).not.toHaveBeenCalled();
  });
});

describe('manage_scheduled_tasks approval outcomes', () => {
  it('does not apply on __cancelled', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    langGraphMocks.interrupt.mockReturnValue({ __cancelled: true });

    const content = await invokeTool({
      action: 'delete',
      scheduleId: 'sched-1',
    });
    expect(content).toContain('cancelled');
    expect(mocks.deleteCalls).toHaveLength(0);
    expect(schedulerMocks.unregisterSchedule).not.toHaveBeenCalled();
  });

  it('does not apply on __stale and asks for a re-read', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    langGraphMocks.interrupt.mockReturnValue({
      __stale: true,
      reason: 'Task changed',
    });

    const content = await invokeTool({
      action: 'delete',
      scheduleId: 'sched-1',
    });
    expect(content).toContain('Task changed');
    expect(content).toContain('"list"');
    expect(mocks.deleteCalls).toHaveLength(0);
  });
});

describe('manage_scheduled_tasks delete', () => {
  it('unregisters, unlinks run chats, deletes the schedule, and cascades the orphaned workflow', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    // No remaining schedules after the delete → workflow goes too.
    mocks.scheduleFindMany.mockResolvedValue([]);

    const content = await invokeTool({
      action: 'delete',
      scheduleId: 'sched-1',
    });
    expect(content).toContain('deleted successfully');
    expect(schedulerMocks.unregisterSchedule).toHaveBeenCalledWith('sched-1');
    expect(mocks.deleteCalls.map((c) => c.table)).toEqual([
      schedules,
      workflows,
    ]);
    // Both provenance links are nulled before the workflow goes (chats survive).
    expect(mocks.updateCalls.map((c) => c.values)).toEqual([
      { scheduleId: null },
      { workflowId: null },
    ]);
  });

  it('keeps the workflow when another schedule still references it', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    mocks.scheduleFindMany.mockResolvedValue([makeSchedule({ id: 'sched-2' })]);

    await invokeTool({ action: 'delete', scheduleId: 'sched-1' });
    expect(mocks.deleteCalls.map((c) => c.table)).toEqual([schedules]);
    expect(mocks.updateCalls.map((c) => c.values)).toEqual([
      { scheduleId: null },
    ]);
  });
});

describe('manage_scheduled_tasks run_now', () => {
  it('starts the headless run fire-and-forget only after approval', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    langGraphMocks.interrupt.mockReturnValue({ decision: 'accept' });

    const content = await invokeTool({
      action: 'run_now',
      scheduleId: 'sched-1',
    });
    expect(runnerMocks.startScheduleRun).toHaveBeenCalledWith('sched-1');
    expect(content).toContain('started a run');
    expect(content).toContain('run chat: run-chat-1');
  });

  it('reports a failed start', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule());
    runnerMocks.startScheduleRun.mockResolvedValue({
      error: 'Schedule not found or disabled',
    });

    const content = await invokeTool({
      action: 'run_now',
      scheduleId: 'sched-1',
    });
    expect(content).toContain('run failed');
  });

  it('refuses a disabled task before interrupting', async () => {
    mocks.scheduleFindFirst.mockResolvedValue(makeSchedule({ enabled: 0 }));

    const content = await invokeTool({
      action: 'run_now',
      scheduleId: 'sched-1',
    });
    expect(content).toContain('is disabled');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
    expect(runnerMocks.startScheduleRun).not.toHaveBeenCalled();
  });
});

describe('manage_scheduled_tasks availability', () => {
  it('is unavailable without an interactive session', async () => {
    const content = await invokeTool(
      { action: 'create', name: 'X', prompt: 'p', cron: '0 9 * * *' },
      { interactiveSession: false },
    );
    expect(content).toContain('interactive session');
    expect(langGraphMocks.interrupt).not.toHaveBeenCalled();
  });

  it('withholds even the read-only list without an interactive session', async () => {
    const content = await invokeTool(
      { action: 'list' },
      { interactiveSession: false },
    );
    expect(content).toContain('interactive session');
    expect(mocks.scheduleFindMany).not.toHaveBeenCalled();
  });
});
