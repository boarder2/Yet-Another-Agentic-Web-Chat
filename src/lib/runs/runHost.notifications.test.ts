import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Notification gates in the run host's terminate path: a finished or failed
 * run notifies unless the user was watching it (a subscriber was connected at
 * completion) or the turn handed off to a follow-up run, which notifies at its
 * own end. Cancelled runs never notify. The store itself is covered in
 * `src/lib/notifications/store.test.ts`.
 */

const mocks = vi.hoisted(() => ({
  insertPartialAssistantRow: vi.fn(),
  updateAssistantRow: vi.fn(),
  sumMessageContentChars: vi.fn(),
  update: vi.fn(),
  flushRunEvents: vi.fn(),
  notifyRunFinished: vi.fn(),
}));

vi.mock('@/lib/db/queries', () => ({
  insertPartialAssistantRow: mocks.insertPartialAssistantRow,
  updateAssistantRow: mocks.updateAssistantRow,
  sumMessageContentChars: mocks.sumMessageContentChars,
}));
vi.mock('@/lib/db', () => ({ default: { update: mocks.update } }));
vi.mock('@/lib/db/schema', () => ({
  chats: { id: 'chats.id' },
  approvalRequests: { messageId: 'approvalRequests.messageId' },
  runEvents: { messageId: 'runEvents.messageId', seq: 'runEvents.seq' },
  messages: { messageId: 'messages.messageId' },
}));
vi.mock('drizzle-orm', () => ({
  and: vi.fn(),
  asc: vi.fn(),
  eq: vi.fn(),
  isNull: vi.fn(),
  ne: vi.fn(),
  sql: vi.fn(() => 'sql'),
}));
vi.mock('@/lib/notifications/store', () => ({
  mapApprovalNeeded: vi.fn(),
  notifyRunFinished: mocks.notifyRunFinished,
  recordNotification: vi.fn(),
}));
vi.mock('@/lib/runs/runEventsPersistence', () => ({
  enqueueRunEvent: vi.fn(),
  flushRunEvents: mocks.flushRunEvents,
  dropRunEventBuffer: vi.fn(),
}));
vi.mock('@/lib/runs/checkpointer', () => ({
  deleteCheckpoint: vi.fn(async () => undefined),
}));
vi.mock('@/lib/cancel-tokens', () => ({
  cleanupCancelToken: vi.fn(),
  registerCancelToken: vi.fn(),
}));
vi.mock('@/lib/search/agentStreamDriver', () => ({}));

import { emitStreamEvent } from '@/lib/streaming/events';
import { evictByChatId, startRun, subscribe, type Run } from './runHub';
import { attachRunHost } from './runHost';
import { enqueueSteer } from './steering';

const chatIds: string[] = [];

async function hostedRun(followup: Run['followup']) {
  const chatId = randomUUID();
  chatIds.push(chatId);
  const emitter = new EventEmitter();
  const { run } = startRun({
    chatId,
    messageId: randomUUID(),
    aiMessageId: randomUUID(),
    threadId: 't',
    emitter,
    abortController: new AbortController(),
    retrievalController: new AbortController(),
    followup,
  });
  await attachRunHost({
    run,
    startTime: Date.now(),
    userMessageId: run.messageId,
    usedLocation: false,
    usedPersonalization: false,
    memoriesUsed: [],
  });
  return { run, emitter, chatId };
}

const CLOCK = { now: '2026-10-03T12:00:00Z', timeZone: 'UTC' };

beforeEach(() => {
  mocks.insertPartialAssistantRow.mockResolvedValue(undefined);
  mocks.updateAssistantRow.mockResolvedValue(undefined);
  mocks.sumMessageContentChars.mockResolvedValue(0);
  mocks.flushRunEvents.mockResolvedValue(undefined);
  mocks.update.mockReturnValue({
    set: vi.fn(() => ({
      where: vi.fn(() => ({ execute: vi.fn(async () => undefined) })),
    })),
  });
});

afterEach(() => {
  for (const id of chatIds.splice(0)) evictByChatId(id);
  vi.clearAllMocks();
});

describe('run host completion notification gates', () => {
  it('does not notify for a run watched at completion', async () => {
    const { run, emitter } = await hostedRun(undefined);
    // A live SSE subscriber, registered synchronously while the run runs.
    void subscribe(run, 0, new AbortController().signal);
    expect(run.subscribers.size).toBe(1);

    emitStreamEvent(emitter, { type: 'agent_end' });
    await vi.waitFor(() => expect(run.status).toBe('completed'));

    expect(mocks.notifyRunFinished).not.toHaveBeenCalled();
  });

  it('does not notify for a turn that started a follow-up run', async () => {
    const followup = vi.fn<NonNullable<Run['followup']>>();
    const { run, emitter } = await hostedRun(followup);
    followup.mockImplementation(async () => ({
      ...run,
      messageId: 'u2',
      aiMessageId: 'ai2',
    }));
    enqueueSteer(run, 'leftover', CLOCK);

    emitStreamEvent(emitter, { type: 'agent_end' });
    await vi.waitFor(() => expect(run.status).toBe('completed'));
    expect(followup).toHaveBeenCalled();
    // The follow-up run's own finalize notifies; this turn stays silent.
    expect(mocks.notifyRunFinished).not.toHaveBeenCalled();
  });

  it('notifies when the follow-up refuses to start', async () => {
    const { run, emitter, chatId } = await hostedRun(async () => 'nope');
    enqueueSteer(run, 'leftover', CLOCK);

    emitStreamEvent(emitter, { type: 'agent_end' });
    await vi.waitFor(() => expect(run.status).toBe('completed'));

    expect(mocks.notifyRunFinished).toHaveBeenCalledTimes(1);
    expect(mocks.notifyRunFinished).toHaveBeenCalledWith(chatId, 'completed');
  });

  it('notifies for a background completed run with no subscriber', async () => {
    const { run, emitter, chatId } = await hostedRun(undefined);
    expect(run.subscribers.size).toBe(0);

    emitStreamEvent(emitter, { type: 'agent_end' });
    await vi.waitFor(() => expect(run.status).toBe('completed'));

    expect(mocks.notifyRunFinished).toHaveBeenCalledTimes(1);
    expect(mocks.notifyRunFinished).toHaveBeenCalledWith(chatId, 'completed');
  });

  it('notifies for a failed run', async () => {
    const { run, emitter, chatId } = await hostedRun(undefined);

    emitStreamEvent(emitter, { type: 'agent_error', data: 'boom' });
    await vi.waitFor(() => expect(run.status).toBe('errored'));

    expect(mocks.notifyRunFinished).toHaveBeenCalledTimes(1);
    expect(mocks.notifyRunFinished).toHaveBeenCalledWith(chatId, 'errored');
  });

  it('never notifies for a cancelled run', async () => {
    const { run } = await hostedRun(undefined);

    run.abortController.abort();
    await vi.waitFor(() => expect(run.status).toBe('cancelled'));

    expect(mocks.notifyRunFinished).not.toHaveBeenCalled();
  });
});
