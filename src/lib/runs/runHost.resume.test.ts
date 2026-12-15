import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { CachedEmbeddings } from '@/lib/utils/cachedEmbeddings';
import {
  createAgentRunConfig,
  type AgentRunConfig,
} from '@/lib/search/agentRunConfig';

const mocks = vi.hoisted(() => ({
  insertPartialAssistantRow: vi.fn(),
  updateAssistantRow: vi.fn(),
  sumMessageContentChars: vi.fn(),
  findApproval: vi.fn(),
  findChat: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
  execute: vi.fn(),
  enqueueRunEvent: vi.fn(),
  flushRunEvents: vi.fn(),
  dropRunEventBuffer: vi.fn(),
  deleteCheckpoint: vi.fn(),
  cleanupCancelToken: vi.fn(),
  createTurnTracker: vi.fn(),
  SimplifiedAgent: vi.fn(),
  doResume: vi.fn(),
  resolveChatAndEmbedding: vi.fn(),
  getMonitor: vi.fn(),
}));

vi.mock('@/lib/db/queries', () => ({
  insertPartialAssistantRow: mocks.insertPartialAssistantRow,
  updateAssistantRow: mocks.updateAssistantRow,
  sumMessageContentChars: mocks.sumMessageContentChars,
}));
vi.mock('@/lib/db', () => ({
  default: {
    query: {
      approvalRequests: { findFirst: mocks.findApproval },
      chats: { findFirst: mocks.findChat },
    },
    select: mocks.select,
    update: mocks.update,
  },
}));
vi.mock('@/lib/db/schema', () => ({
  chats: { id: 'chats.id' },
  approvalRequests: {
    id: 'approvalRequests.id',
    messageId: 'approvalRequests.messageId',
    resolvedAt: 'approvalRequests.resolvedAt',
  },
  runEvents: { messageId: 'runEvents.messageId', seq: 'runEvents.seq' },
  messages: {
    messageId: 'messages.messageId',
    chatId: 'messages.chatId',
    role: 'messages.role',
    id: 'messages.id',
  },
}));
vi.mock('drizzle-orm', () => ({
  and: vi.fn(),
  asc: vi.fn(),
  eq: vi.fn(),
  isNull: vi.fn(),
  ne: vi.fn(),
  sql: vi.fn(() => 'sql'),
}));
vi.mock('@/lib/runs/runEventsPersistence', () => ({
  enqueueRunEvent: mocks.enqueueRunEvent,
  flushRunEvents: mocks.flushRunEvents,
  dropRunEventBuffer: mocks.dropRunEventBuffer,
}));
vi.mock('@/lib/runs/checkpointer', () => ({
  deleteCheckpoint: mocks.deleteCheckpoint,
}));
vi.mock('@/lib/cancel-tokens', () => ({
  cleanupCancelToken: mocks.cleanupCancelToken,
  registerCancelToken: vi.fn(),
}));
vi.mock('@/lib/search/agentStreamDriver', () => ({
  deduplicateDocuments: (documents: unknown[]) => documents,
}));
vi.mock('@/lib/search/simplifiedAgent', () => ({
  SimplifiedAgent: mocks.SimplifiedAgent,
}));
vi.mock('@/lib/tokens/tracker', () => ({
  createTurnTracker: mocks.createTurnTracker,
}));
vi.mock('@/lib/providers/resolveModels', () => ({
  resolveChatAndEmbedding: mocks.resolveChatAndEmbedding,
}));
vi.mock('@/lib/monitors/service', () => ({
  getMonitor: mocks.getMonitor,
  MonitorNotFoundError: class MonitorNotFoundError extends Error {},
}));

import { evictByChatId, pauseRun, startRun } from './runHub';
import { resumeRun } from './runHost';

function makeConfig(
  chatId: string,
  messageId: string,
  aiMessageId: string,
): AgentRunConfig {
  const ref = {
    provider: 'openai-compatible:provider-1',
    name: 'local-model',
  };
  return createAgentRunConfig({
    chatModelRef: ref,
    systemModelRef: ref,
    focusMode: 'chat',
    fileIds: [],
    personaInstructions: '',
    methodologyInstructions: '',
    userLocation: null,
    userProfile: null,
    workspaceId: null,
    isPrivate: false,
    chatId,
    messageId,
    aiMessageId,
    interactiveSession: true,
    workspaceSuffix: '',
    memoryEnabled: false,
    clock: { now: '2026-10-03T12:00:00Z', timeZone: 'UTC' },
    panel: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.execute.mockResolvedValue({ changes: 1 });
  mocks.flushRunEvents.mockResolvedValue(undefined);
  mocks.doResume.mockResolvedValue(undefined);
  mocks.SimplifiedAgent.mockImplementation(function () {
    return { doResume: mocks.doResume };
  });
  mocks.createTurnTracker.mockReturnValue({
    tracker: { seed: vi.fn() },
    chatRecorder: { record: vi.fn() },
    systemRecorder: { record: vi.fn() },
  });
  mocks.update.mockReturnValue({
    set: vi.fn(() => ({
      where: vi.fn(() => ({ execute: mocks.execute })),
    })),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('interactive run model snapshots', () => {
  it.each(['disabled', 'deleted'] as const)(
    'resumes the start-time compatible model after its provider is %s while approval is pending',
    async (providerMutation) => {
      const chatId = `chat-provider-${providerMutation}-${crypto.randomUUID()}`;
      const messageId = crypto.randomUUID();
      const aiMessageId = crypto.randomUUID();
      const threadId = `${messageId}:1`;
      const config = makeConfig(chatId, messageId, aiMessageId);
      const approval = {
        id: crypto.randomUUID(),
        chatId,
        messageId,
        threadId,
        toolCallId: 'ask-user-call',
        engineInterruptId: 'engine-interrupt',
        toolKind: 'ask_user',
        payload: { question: 'Which color?' },
        snapshot: null,
        resolvedAt: null,
        response: null,
        resolutionKind: null,
        createdAt: Date.now(),
      };
      const chat = {
        id: chatId,
        activeRunThreadId: threadId,
        activeRunConfigSnapshot: config,
      };
      const chatLlm = {
        marker: 'start-time-chat-model',
      } as unknown as BaseChatModel;
      const systemLlm = {
        marker: 'start-time-system-model',
      } as unknown as BaseChatModel;
      const embedding = {
        marker: 'start-time-embedding-model',
      } as unknown as CachedEmbeddings;

      mocks.findApproval.mockResolvedValue(approval);
      mocks.findChat.mockResolvedValue(chat);
      mocks.select.mockReturnValue({
        from: vi.fn(() => ({
          where: vi.fn().mockResolvedValue([approval]),
        })),
      });
      // This is what the live resolver would report after disabling or deleting
      // the provider. A paused run must not call it for its pinned snapshot.
      mocks.resolveChatAndEmbedding.mockRejectedValue(
        new Error('Invalid chat model'),
      );

      const { run } = startRun({
        chatId,
        messageId,
        aiMessageId,
        threadId,
        emitter: new EventEmitter(),
        abortController: new AbortController(),
        retrievalController: new AbortController(),
        configSnapshot: config,
        modelSnapshot: {
          chatLlm,
          systemLlm,
          embedding,
          chatModelRef: config.chatModelRef,
          systemModelRef: config.systemModelRef!,
        },
      });
      pauseRun(run);

      try {
        await resumeRun(approval.id, { selectedOptions: ['Red'] });

        expect(mocks.resolveChatAndEmbedding).not.toHaveBeenCalled();
        expect(mocks.SimplifiedAgent).toHaveBeenCalledOnce();
        expect(mocks.SimplifiedAgent).toHaveBeenCalledWith(
          expect.objectContaining({
            dependencies: expect.objectContaining({
              chatLlm,
              systemLlm,
              embeddings: embedding,
            }),
          }),
        );
        expect(mocks.doResume).toHaveBeenCalledWith(
          expect.objectContaining({
            resumeArg: { selectedOptions: ['Red'] },
          }),
        );
        expect(run.status).toBe('running');
      } finally {
        evictByChatId(chatId);
      }
    },
  );
});

describe('monitor_change approvals', () => {
  const monitor = {
    id: 'monitor-1',
    mainChatId: 'chat-monitor',
    mode: 'interactive' as const,
  };

  async function resumeMonitorChange(response: unknown) {
    const chatId = `chat-monitor-${crypto.randomUUID()}`;
    const messageId = crypto.randomUUID();
    const aiMessageId = crypto.randomUUID();
    const threadId = `${messageId}:1`;
    const config = createAgentRunConfig({
      ...makeConfig(chatId, messageId, aiMessageId),
      monitor: { ...monitor, mainChatId: chatId },
    });
    const approval = {
      id: crypto.randomUUID(),
      chatId,
      messageId,
      threadId,
      toolCallId: 'change-monitor-call',
      engineInterruptId: 'engine-interrupt',
      toolKind: 'monitor_change',
      payload: {
        op: 'change',
        monitorId: monitor.id,
        title: 'Launch watch',
        reason: 'User asked',
        change: { from: { prompt: 'a' }, to: { prompt: 'b' } },
        createdAt: 1,
      },
      snapshot: { revision: 3 },
      resolvedAt: null,
      response: null,
      resolutionKind: null,
      createdAt: Date.now(),
    };
    mocks.findApproval.mockResolvedValue(approval);
    mocks.findChat.mockResolvedValue({
      id: chatId,
      activeRunThreadId: threadId,
      activeRunConfigSnapshot: config,
    });
    mocks.select.mockReturnValue({
      from: vi.fn(() => ({
        where: vi.fn().mockResolvedValue([approval]),
      })),
    });
    const { run } = startRun({
      chatId,
      messageId,
      aiMessageId,
      threadId,
      emitter: new EventEmitter(),
      abortController: new AbortController(),
      retrievalController: new AbortController(),
      configSnapshot: config,
      modelSnapshot: {
        chatLlm: {} as BaseChatModel,
        systemLlm: {} as BaseChatModel,
        embedding: {} as CachedEmbeddings,
        chatModelRef: config.chatModelRef,
        systemModelRef: config.systemModelRef!,
      },
    });
    pauseRun(run);
    try {
      await resumeRun(approval.id, response);
      return run;
    } finally {
      evictByChatId(chatId);
    }
  }

  const resumeArg = () => mocks.doResume.mock.calls[0][0].resumeArg;

  it('resumes an accepted change in the monitor turn while the revision holds', async () => {
    mocks.getMonitor.mockReturnValue({ revision: 3 });

    await resumeMonitorChange({ decision: 'accept' });

    expect(mocks.getMonitor).toHaveBeenCalledWith('monitor-1');
    expect(resumeArg()).toEqual({ decision: 'accept' });
    expect(mocks.SimplifiedAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        run: expect.objectContaining({
          monitor: expect.objectContaining({
            id: 'monitor-1',
            mode: 'interactive',
          }),
        }),
      }),
    );
  });

  it('answers stale once the monitor moved to another revision', async () => {
    mocks.getMonitor.mockReturnValue({ revision: 4 });

    const run = await resumeMonitorChange({ decision: 'accept' });

    expect(resumeArg()).toEqual({
      __stale: true,
      reason: 'Monitor "Launch watch" changed since the change was proposed.',
    });
    expect(run.eventLog.map((e) => e.ev.type)).toContain(
      'monitor_change_stale',
    );
  });

  it('answers stale once the monitor is gone', async () => {
    const { MonitorNotFoundError } = await import('@/lib/monitors/service');
    mocks.getMonitor.mockImplementation(() => {
      throw new MonitorNotFoundError();
    });

    await resumeMonitorChange({ decision: 'accept' });

    expect(resumeArg()).toEqual({
      __stale: true,
      reason:
        'Monitor "Launch watch" was deleted since the change was proposed.',
    });
  });

  it('passes a decline through without checking the revision', async () => {
    await resumeMonitorChange({ decision: 'reject' });

    expect(mocks.getMonitor).not.toHaveBeenCalled();
    expect(resumeArg()).toEqual({ decision: 'reject' });
  });
});
