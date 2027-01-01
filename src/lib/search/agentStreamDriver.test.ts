import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { BaseMessage } from '@langchain/core/messages';
import type { Document } from '@langchain/core/documents';
import type { CachedEmbeddings } from '@/lib/utils/cachedEmbeddings';
import { onStreamEvent, type AgentEmitEvent } from '@/lib/streaming/events';
import { TurnChartRegistry } from '@/lib/chart/turnChartRegistry';
import { TokenTracker } from '@/lib/tokens/tracker';
import type { Skill } from '@/lib/skills/types';
import {
  AgentStreamDriver,
  AgentStreamIntegrityError,
  type AgentStreamEvent,
  type AgentStreamPolicy,
} from './agentStreamDriver';

const usage = (input_tokens: number, output_tokens: number) => ({
  input_tokens,
  output_tokens,
  total_tokens: input_tokens + output_tokens,
});

const document = (
  source: string,
  pageContent = source,
  searchQuery?: string,
): Document =>
  ({
    pageContent,
    metadata: { source, ...(searchQuery ? { searchQuery } : {}) },
  }) as Document;

const documentWithUrl = (
  source: string,
  url: string,
  pageContent: string,
  searchQuery?: string,
): Document =>
  ({
    pageContent,
    metadata: {
      source,
      url,
      ...(searchQuery ? { searchQuery } : {}),
    },
  }) as Document;

function streamEvent(
  event: string,
  name: string,
  run_id: string,
  options: Pick<AgentStreamEvent, 'data' | 'metadata' | 'parent_ids'> = {},
): AgentStreamEvent {
  return { event, name, run_id, ...options };
}

async function* streamOf(
  events: readonly AgentStreamEvent[],
): AsyncGenerator<AgentStreamEvent> {
  for (const event of events) yield event;
}

type ToolCallbacks = {
  handleToolStart: (
    tool: unknown,
    input: unknown,
    runId: string,
    parentRunId?: string,
    tags?: string[],
    metadata?: Record<string, unknown>,
    runName?: string,
    stableToolCallId?: string,
  ) => void;
  handleToolEnd: (output: unknown, runId: string) => void;
  handleToolError: (error: unknown, runId: string) => void;
};

function toolCallbacks(
  driver: AgentStreamDriver,
  policy: AgentStreamPolicy,
): ToolCallbacks {
  return driver.callbacks(policy)[0] as unknown as ToolCallbacks;
}

function makeHarness(
  options: {
    signal?: AbortSignal;
    threadId?: string;
    resolvedSkills?: readonly Skill[];
  } = {},
) {
  const emitter = new EventEmitter();
  const events: AgentEmitEvent[] = [];
  onStreamEvent(emitter, (event) => events.push(event));

  const tracker = new TokenTracker(emitter);
  const chatRecorder = tracker.register({
    provider: 'test',
    model: 'chat-model',
    role: 'chat',
  });
  const systemRecorder = tracker.register({
    provider: 'test',
    model: 'system-model',
    role: 'system',
  });
  const responses: string[] = [];
  const driver = new AgentStreamDriver({
    llm: {} as BaseChatModel,
    clock: { now: '2026-10-03T12:00:00Z', timeZone: 'UTC' },
    systemLlm: {} as BaseChatModel,
    embeddings: {} as CachedEmbeddings,
    fileIds: ['file-1'],
    emitter,
    messageId: 'message-1',
    assistantMessageId: 'assistant-1',
    runId: 'run-1',
    chatId: 'chat-1',
    workspaceId: null,
    interactiveSession: true,
    isPrivate: false,
    tracker,
    chatRecorder,
    systemRecorder,
    chartRegistry: new TurnChartRegistry(),
    signal: options.signal ?? new AbortController().signal,
    threadId: options.threadId ?? 'thread-1',
    resolvedSkills: options.resolvedSkills,
    onResponse: (text) => responses.push(text),
  });

  return { driver, emitter, events, responses, tracker, chatRecorder };
}

/** A document as the run emits it: numbered for citation. */
const cited = (doc: ReturnType<typeof document>, sourceId: number) => ({
  ...doc,
  metadata: { ...doc.metadata, sourceId },
});

describe('AgentStreamDriver', () => {
  it('builds one validated run context and preserves the checkpoint thread', () => {
    const { driver } = makeHarness();

    const config = driver.buildConfig();

    expect(config).toMatchObject({
      configurable: { thread_id: 'thread-1' },
      recursionLimit: 150,
      context: {
        fileIds: ['file-1'],
        messageId: 'message-1',
        assistantMessageId: 'assistant-1',
        runId: 'run-1',
        chatId: 'chat-1',
        workspaceId: null,
        interactiveSession: true,
        isPrivate: false,
      },
    });
  });

  it('folds parent response text, usage, final results, and deduplicated sources', async () => {
    const seeded = document('https://example.test/seed', 'seed');
    const duplicate = document(
      'https://example.test/seed',
      'same source again',
    );
    const added = document('https://example.test/new', 'new', 'web search');
    const finalMessage = { content: 'complete answer' } as BaseMessage;
    const { driver, events, responses, tracker } = makeHarness();
    const graph = { getState: vi.fn(async () => ({ tasks: [] })) };

    const result = await driver.consume(
      streamOf([
        streamEvent('on_chat_model_start', 'chat', 'model-1', {
          metadata: { langgraph_node: 'model_request' },
        }),
        streamEvent('on_chat_model_stream', 'chat', 'model-1', {
          metadata: { langgraph_node: 'model_request' },
          data: { chunk: { content: 'hello' } },
        }),
        streamEvent('on_chat_model_stream', 'chat', 'model-1', {
          metadata: { langgraph_node: 'model_request' },
          data: {
            chunk: {
              content: [
                { type: 'thinking', thinking: 'considering' },
                { type: 'text', text: ' world' },
              ],
            },
          },
        }),
        streamEvent('on_chat_model_end', 'chat', 'model-1', {
          metadata: { langgraph_node: 'model_request' },
          data: { output: { usage_metadata: usage(10, 5) } },
        }),
        // The same callback run must not be recorded twice.
        streamEvent('on_chat_model_end', 'chat', 'model-1', {
          metadata: { langgraph_node: 'model_request' },
          data: { output: { usage_metadata: usage(99, 99) } },
        }),
        streamEvent('on_chain_end', 'web_search', 'search-1', {
          data: { output: { relevantDocuments: [duplicate, added] } },
        }),
        streamEvent('on_chain_end', 'RunnableSequence', 'graph-1', {
          data: {
            output: {
              messages: [finalMessage],
              relevantDocuments: [seeded, added],
            },
          },
        }),
      ]),
      { kind: 'start', seededDocuments: [seeded] },
      graph,
    );

    expect(responses).toEqual(['hello', '<think>considering</think> world']);
    expect(result.responseText).toBe('hello<think>considering</think> world');
    expect(result.finalResult).toEqual({
      messages: [finalMessage],
      relevantDocuments: [seeded, added],
    });
    expect(tracker.perModel()).toEqual([
      { provider: 'test', model: 'chat-model', usage: usage(10, 5) },
    ]);
    expect(events.filter((event) => event.type === 'sources_added')).toEqual([
      {
        type: 'sources_added',
        data: [cited(seeded, 1)],
        searchQuery: 'Panel sources',
        searchUrl: '',
      },
      {
        type: 'sources_added',
        data: [cited(added, 2)],
        searchQuery: 'web search',
        searchUrl: '',
      },
    ]);
    expect(events.filter((event) => event.type === 'sources')).toEqual([
      {
        type: 'sources',
        data: [cited(seeded, 1), cited(added, 2)],
        searchQuery: '',
        searchUrl: '',
      },
    ]);
    expect(graph.getState).toHaveBeenCalledWith({
      configurable: { thread_id: 'thread-1' },
    });
  });

  it('keeps resumed sources incremental and emits an authoritative final set', async () => {
    const existing = document('https://example.test/existing');
    const replayed = document(
      'https://example.test/existing',
      'replayed object',
    );
    const newlyFound = document('https://example.test/new');
    const { driver, events } = makeHarness();
    const graph = { getState: vi.fn(async () => ({ tasks: [] })) };

    const result = await driver.consume(
      streamOf([
        streamEvent('on_chain_end', 'web_search', 'search-2', {
          data: {
            output: [{ update: { relevantDocuments: [replayed, newlyFound] } }],
          },
        }),
        streamEvent('on_chain_end', 'RunnableSequence', 'graph-2', {
          data: {
            output: { relevantDocuments: [replayed, newlyFound] },
          },
        }),
      ]),
      {
        kind: 'resume',
        replayedToolCallIds: new Set(['interrupted-tool']),
        existingDocuments: [existing],
      },
      graph,
    );

    expect(result.collectedDocuments).toEqual([
      cited(existing, 1),
      cited(newlyFound, 2),
    ]);
    expect(events.filter((event) => event.type === 'sources_added')).toEqual([
      {
        type: 'sources_added',
        data: [cited(newlyFound, 2)],
        searchQuery: 'Agent Search',
        searchUrl: '',
      },
    ]);
    expect(events.filter((event) => event.type === 'sources')).toEqual([
      {
        type: 'sources',
        data: [cited(existing, 1), cited(newlyFound, 2)],
        searchQuery: '',
        searchUrl: '',
      },
    ]);
  });

  it('retains distinct file-search sections that share the sentinel source', async () => {
    const firstSection = document(
      'file_search',
      'first section',
      'local query',
    );
    const secondSection = document(
      'file_search',
      'second section',
      'local query',
    );
    const { driver, events } = makeHarness();
    const graph = { getState: vi.fn(async () => ({ tasks: [] })) };

    const result = await driver.consume(
      streamOf([
        streamEvent('on_chain_end', 'file_search', 'file-search-1', {
          data: {
            output: { relevantDocuments: [firstSection, secondSection] },
          },
        }),
      ]),
      { kind: 'resume', replayedToolCallIds: new Set() },
      graph,
    );

    expect(result.collectedDocuments).toEqual([
      cited(firstSection, 1),
      cited(secondSection, 2),
    ]);
    expect(events.filter((event) => event.type === 'sources_added')).toEqual([
      {
        type: 'sources_added',
        data: [cited(firstSection, 1), cited(secondSection, 2)],
        searchQuery: 'local query',
        searchUrl: '',
      },
    ]);
    expect(events.filter((event) => event.type === 'sources')).toEqual([
      {
        type: 'sources',
        data: [cited(firstSection, 1), cited(secondSection, 2)],
        searchQuery: '',
        searchUrl: '',
      },
    ]);
  });

  it('retains file sections with identical text when their titles differ', async () => {
    const firstSection = {
      pageContent: 'shared excerpt from two files',
      metadata: {
        source: 'file_search',
        title: 'First upload',
        searchQuery: 'local query',
      },
    } as Document;
    const secondSection = {
      pageContent: 'shared excerpt from two files',
      metadata: {
        source: 'file_search',
        title: 'Second upload',
        searchQuery: 'local query',
      },
    } as Document;
    const { driver, events } = makeHarness();
    const graph = { getState: vi.fn(async () => ({ tasks: [] })) };

    const result = await driver.consume(
      streamOf([
        streamEvent('on_chain_end', 'file_search', 'file-search-2', {
          data: {
            output: { relevantDocuments: [firstSection, secondSection] },
          },
        }),
      ]),
      { kind: 'resume', replayedToolCallIds: new Set() },
      graph,
    );

    expect(result.collectedDocuments).toEqual([
      cited(firstSection, 1),
      cited(secondSection, 2),
    ]);
    expect(events.filter((event) => event.type === 'sources_added')).toEqual([
      {
        type: 'sources_added',
        data: [cited(firstSection, 1), cited(secondSection, 2)],
        searchQuery: 'local query',
        searchUrl: '',
      },
    ]);
    expect(events.filter((event) => event.type === 'sources')).toEqual([
      {
        type: 'sources',
        data: [cited(firstSection, 1), cited(secondSection, 2)],
        searchQuery: '',
        searchUrl: '',
      },
    ]);
  });

  it('retains distinct capability-doc sections sharing their citation URLs', async () => {
    const firstSection = documentWithUrl(
      'yaawc_docs',
      '/docs/capabilities/chat-and-research#web-search',
      'first capability section',
      'capability query',
    );
    const secondSection = documentWithUrl(
      'yaawc_docs',
      '/docs/capabilities/agent-capabilities#tools',
      'second capability section',
      'capability query',
    );
    const { driver, events } = makeHarness();
    const graph = { getState: vi.fn(async () => ({ tasks: [] })) };

    const result = await driver.consume(
      streamOf([
        streamEvent('on_chain_end', 'search_yaawc_docs', 'docs-search-1', {
          data: {
            output: { relevantDocuments: [firstSection, secondSection] },
          },
        }),
      ]),
      { kind: 'resume', replayedToolCallIds: new Set() },
      graph,
    );

    expect(result.collectedDocuments).toEqual([
      cited(firstSection, 1),
      cited(secondSection, 2),
    ]);
    expect(events.filter((event) => event.type === 'sources_added')).toEqual([
      {
        type: 'sources_added',
        data: [cited(firstSection, 1), cited(secondSection, 2)],
        searchQuery: 'capability query',
        searchUrl: '',
      },
    ]);
    expect(events.filter((event) => event.type === 'sources')).toEqual([
      {
        type: 'sources',
        data: [cited(firstSection, 1), cited(secondSection, 2)],
        searchQuery: '',
        searchUrl: '',
      },
    ]);
  });

  it('gives newly invoked resume tools the fresh-run lifecycle and enrichment policy', () => {
    const fresh = makeHarness();
    const resumed = makeHarness();
    const freshCallbacks = toolCallbacks(fresh.driver, { kind: 'start' });
    const resumedCallbacks = toolCallbacks(resumed.driver, {
      kind: 'resume',
      replayedToolCallIds: new Set(['replayed-tool']),
      originalWidgetMappings: {},
    });
    const input = { url: 'https://youtube.test/video' };
    const output = {
      update: {
        relevantDocuments: [{ metadata: { source: 'video-123' } }],
      },
    };

    freshCallbacks.handleToolStart(
      { name: 'youtube_transcript' },
      input,
      'fresh-callback',
    );
    freshCallbacks.handleToolEnd(output, 'fresh-callback');
    resumedCallbacks.handleToolStart(
      { name: 'youtube_transcript' },
      input,
      'resume-callback',
      undefined,
      undefined,
      undefined,
      undefined,
      'new-tool-call',
    );
    resumedCallbacks.handleToolEnd(output, 'resume-callback');

    const normalize = (events: AgentEmitEvent[]) =>
      events.map((event) => {
        if (
          event.type === 'tool_call_started' ||
          event.type === 'tool_call_success' ||
          event.type === 'tool_call_error'
        ) {
          return {
            ...event,
            data: { ...event.data, toolCallId: 'callback' },
          };
        }
        return event;
      });
    expect(normalize(fresh.events)).toEqual(normalize(resumed.events));
    expect(resumed.events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'resume-callback',
          toolType: 'youtube_transcript',
          status: 'running',
          attrs: { url: input.url },
        },
      },
      {
        type: 'tool_call_success',
        data: {
          toolCallId: 'resume-callback',
          status: 'success',
          extra: { videoId: 'video-123' },
        },
      },
    ]);
  });

  it('suppresses replayed tools and targets their original widgets with MCP results', () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, {
      kind: 'resume',
      replayedToolCallIds: new Set(['stable-replayed']),
      originalWidgetMappings: { 'stable-replayed': 'original-widget' },
    });

    callbacks.handleToolStart(
      { name: 'mcp__server__lookup' },
      { query: 'weather' },
      'new-callback-id',
      undefined,
      undefined,
      undefined,
      undefined,
      'stable-replayed',
    );
    callbacks.handleToolEnd(
      { update: { messages: [{ content: 'MCP result' }] } },
      'new-callback-id',
    );

    expect(events).toEqual([
      {
        type: 'tool_call_success',
        data: {
          toolCallId: 'original-widget',
          status: 'success',
          extra: { mcpResult: 'MCP result' },
        },
      },
    ]);
  });

  it('enriches image-generation results for a newly invoked resume tool', () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, {
      kind: 'resume',
      replayedToolCallIds: new Set(),
    });

    callbacks.handleToolStart(
      { name: 'image_generation' },
      { prompt: 'a lighthouse' },
      'image-run',
      undefined,
      undefined,
      undefined,
      undefined,
      'new-image-call',
    );
    callbacks.handleToolEnd(
      {
        update: {
          messages: [{ content: JSON.stringify({ imageId: 'image-123' }) }],
        },
      },
      'image-run',
    );

    expect(events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'image-run',
          toolType: 'image_generation',
          status: 'running',
          attrs: {},
        },
      },
      {
        type: 'tool_call_success',
        data: {
          toolCallId: 'image-run',
          status: 'success',
          extra: { imageId: 'image-123' },
        },
      },
    ]);
  });

  it('records the web_search time range in the widget attrs', () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'web_search' },
      { query: 'eu ai act', timeRange: 'week' },
      'search-run',
    );

    expect(events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'search-run',
          toolType: 'web_search',
          status: 'running',
          attrs: { query: 'eu ai act', timeRange: 'week' },
        },
      },
    ]);
  });

  it('records the youtube_comments video as the widget url and embed', () => {
    const { driver, events } = makeHarness();
    const videoUrl = 'https://www.youtube.com/watch?v=abcdefghijk';

    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'youtube_comments' },
      { videoUrl, sort: 'top', limit: 20 },
      'comments-run',
    );
    callbacks.handleToolEnd(
      {
        update: {
          relevantDocuments: [{ metadata: { source: 'abcdefghijk' } }],
        },
      },
      'comments-run',
    );

    expect(events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'comments-run',
          toolType: 'youtube_comments',
          status: 'running',
          attrs: { url: videoUrl },
        },
      },
      {
        type: 'tool_call_success',
        data: {
          toolCallId: 'comments-run',
          status: 'success',
          extra: { videoId: 'abcdefghijk' },
        },
      },
    ]);
  });

  it('extracts manage_scheduled_tasks widget attrs from the tool input', async () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'manage_scheduled_tasks' },
      {
        action: 'create',
        name: 'HN digest',
        cron: '30 6 * * 1-5',
        timezone: 'Europe/Berlin',
      },
      'schedule-run',
    );
    callbacks.handleToolStart(
      { name: 'manage_scheduled_tasks' },
      { action: 'update', scheduleId: 'sched-9' },
      'schedule-update-run',
    );
    callbacks.handleToolStart(
      { name: 'manage_scheduled_tasks' },
      { action: 'list' },
      'schedule-list-run',
    );

    // The interrupt-time markupKey (schedule id, else task name) must pop
    // back to each widget's callback runId, or the answered approval can
    // never resolve the pending widget.
    const { popCallbackRunId: popQuestion } =
      await import('@/lib/userQuestion/questionCorrelation');
    expect(popQuestion('HN digest')).toBe('schedule-run');
    expect(popQuestion('sched-9')).toBe('schedule-update-run');
    expect(popQuestion('HN digest')).toBeUndefined();

    callbacks.handleToolEnd({}, 'schedule-run');
    callbacks.handleToolEnd({}, 'schedule-update-run');
    callbacks.handleToolEnd({}, 'schedule-list-run');

    expect(events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'schedule-run',
          toolType: 'manage_scheduled_tasks',
          status: 'running',
          attrs: {
            action: 'create',
            query: 'HN digest',
            cron: '30 6 * * 1-5',
            scheduleSummary: 'weekdays 06:30',
            timezone: 'Europe/Berlin',
          },
        },
      },
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'schedule-update-run',
          toolType: 'manage_scheduled_tasks',
          status: 'running',
          attrs: { action: 'update', query: 'sched-9' },
        },
      },
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'schedule-list-run',
          toolType: 'manage_scheduled_tasks',
          status: 'running',
          attrs: { action: 'list' },
        },
      },
      {
        type: 'tool_call_success',
        data: { toolCallId: 'schedule-run', status: 'success' },
      },
      {
        type: 'tool_call_success',
        data: { toolCallId: 'schedule-update-run', status: 'success' },
      },
      {
        type: 'tool_call_success',
        data: { toolCallId: 'schedule-list-run', status: 'success' },
      },
    ]);
  });

  it('correlates a change_monitor approval with its widget by reason', async () => {
    const { driver } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'change_monitor' },
      { prompt: 'Watch the landing too', reason: 'User asked' },
      'change-run',
    );

    const { popCallbackRunId: popQuestion } =
      await import('@/lib/userQuestion/questionCorrelation');
    expect(popQuestion('User asked')).toBe('change-run');
  });

  it('enriches the monitor tool widgets with their arguments and outcome', () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'change_monitor' },
      { cron: '0 9 * * *', status: 'paused', prompt: 'x', reason: 'Quiet' },
      'change-run',
    );
    callbacks.handleToolEnd(
      { content: 'Proposal created: it awaits the user.' },
      'change-run',
    );
    callbacks.handleToolStart(
      { name: 'set_check_outcome' },
      { outcome: 'silent', reason: 'Nothing new' },
      'outcome-run',
    );

    expect(events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'change-run',
          toolType: 'change_monitor',
          status: 'running',
          attrs: {
            query: 'Quiet',
            cron: '0 9 * * *',
            scheduleSummary: 'daily 09:00',
            monitorStatus: 'paused',
            promptChanged: true,
          },
        },
      },
      {
        type: 'tool_call_success',
        data: {
          toolCallId: 'change-run',
          status: 'success',
          extra: { outcome: 'proposed' },
        },
      },
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'outcome-run',
          toolType: 'set_check_outcome',
          status: 'running',
          attrs: { outcome: 'silent', query: 'Nothing new' },
        },
      },
    ]);
  });

  it.each(['list', 'read'])(
    'tells the monitor_checks widget it is a %s',
    (action) => {
      const { driver, events } = makeHarness();

      toolCallbacks(driver, { kind: 'start' }).handleToolStart(
        { name: 'monitor_checks' },
        { action, checkId: 'check-1' },
        'checks-run',
      );

      expect(events).toEqual([
        {
          type: 'tool_call_started',
          data: {
            toolCallId: 'checks-run',
            toolType: 'monitor_checks',
            status: 'running',
            attrs: { action },
          },
        },
      ]);
    },
  );

  it('enriches the manage_monitors widget and links it to the new monitor chat', async () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'manage_monitors' },
      {
        action: 'create',
        title: 'Launch watch',
        prompt: 'Report a new launch date.',
        cron: '0 9 * * *',
        timezone: 'UTC',
      },
      'monitor-create-run',
    );
    const { popCallbackRunId: popQuestion } =
      await import('@/lib/userQuestion/questionCorrelation');
    expect(popQuestion('Launch watch')).toBe('monitor-create-run');
    callbacks.handleToolEnd(
      {
        content:
          'Monitor "Launch watch" created with the user\'s approval (id m-1); its first check is running now.\nMonitor chat: /workspaces/ws-1/c/chat-1',
      },
      'monitor-create-run',
    );

    expect(events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'monitor-create-run',
          toolType: 'manage_monitors',
          status: 'running',
          attrs: {
            action: 'create',
            query: 'Launch watch',
            cron: '0 9 * * *',
            scheduleSummary: 'daily 09:00',
            timezone: 'UTC',
          },
        },
      },
      {
        type: 'tool_call_success',
        data: {
          toolCallId: 'monitor-create-run',
          status: 'success',
          extra: { monitorHref: '/workspaces/ws-1/c/chat-1' },
        },
      },
    ]);
  });

  it('links the manage_scheduled_tasks widget to the run chat on run_now', () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'manage_scheduled_tasks' },
      { action: 'run_now', scheduleId: 'sched-1' },
      'schedule-now-run',
    );
    callbacks.handleToolEnd(
      {
        update: {
          messages: [
            {
              content:
                'Scheduled task "HN digest" ran now successfully (run chat: 5f0d3b2a-1111-4c2b-9d3e-84a1f2c6b9e0).',
            },
          ],
        },
      },
      'schedule-now-run',
    );

    expect(events[1]).toEqual({
      type: 'tool_call_success',
      data: {
        toolCallId: 'schedule-now-run',
        status: 'success',
        extra: {
          runChatId: '5f0d3b2a-1111-4c2b-9d3e-84a1f2c6b9e0',
        },
      },
    });
  });

  it('suppresses system skill and specialized tool chrome but keeps user skills visible', () => {
    const systemSkill: Skill = {
      source: 'system',
      name: 'internal-skill',
      description: '',
      content: 'internal',
      disableModelInvocation: false,
    };
    const userSkill: Skill = {
      source: 'user',
      name: 'user-skill',
      description: '',
      content: 'user',
      disableModelInvocation: false,
    };
    const { driver, events } = makeHarness({
      resolvedSkills: [systemSkill, userSkill],
    });
    const callbacks = toolCallbacks(driver, { kind: 'start' });

    callbacks.handleToolStart(
      { name: 'read_skill' },
      JSON.stringify({ name: 'internal-skill' }),
      'system-skill-run',
    );
    callbacks.handleToolEnd(
      { content: JSON.stringify({ error: 'hidden system error' }) },
      'system-skill-run',
    );
    callbacks.handleToolStart(
      { name: 'read_skill' },
      JSON.stringify({ name: 'user-skill' }),
      'user-skill-run',
    );
    callbacks.handleToolEnd({ content: 'loaded' }, 'user-skill-run');
    for (const [index, name] of [
      'deep_research',
      'todo_list',
      'create_chart',
      'show_chart',
    ].entries()) {
      const runId = `specialized-run-${index}`;
      callbacks.handleToolStart({ name }, { query: 'nested work' }, runId);
      callbacks.handleToolEnd({}, runId);
    }

    expect(events).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'user-skill-run',
          toolType: 'read_skill',
          status: 'running',
          attrs: { query: 'user-skill' },
        },
      },
      {
        type: 'tool_call_success',
        data: {
          toolCallId: 'user-skill-run',
          status: 'success',
        },
      },
    ]);
  });

  it('extracts tool attributes, cleans correlations, and handles real errors separately from interrupts', async () => {
    const { driver, events } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });
    const code = 'print(1)';
    const question = 'Need approval?';

    callbacks.handleToolStart(
      { name: 'code_execution' },
      { code, description: 'run it' },
      'code-1',
    );
    callbacks.handleToolStart(
      { name: 'code_execution' },
      { code, description: 'run it again' },
      'code-2',
    );
    callbacks.handleToolEnd({}, 'code-1');

    callbacks.handleToolStart(
      { name: 'ask_user' },
      { question, context: 'context' },
      'question-1',
    );
    callbacks.handleToolStart(
      { name: 'ask_user' },
      { question, context: 'context' },
      'question-2',
    );
    callbacks.handleToolError(new Error('validation failed'), 'question-1');

    callbacks.handleToolStart(
      { name: 'web_search' },
      { query: 'broken' },
      'error-run',
    );
    callbacks.handleToolError(new Error('x'.repeat(600)), 'error-run');

    callbacks.handleToolStart(
      { name: 'web_search' },
      { query: 'paused' },
      'interrupt-run',
    );
    callbacks.handleToolError(
      { name: 'GraphInterrupt', message: 'pause for approval' },
      'interrupt-run',
    );

    // The first queue entry was removed on completion/error, leaving the
    // second parallel invocation as the only correlatable one.
    const { popCallbackRunId: popCode } =
      await import('@/lib/sandbox/codeExecutionCorrelation');
    const { popCallbackRunId: popQuestion } =
      await import('@/lib/userQuestion/questionCorrelation');
    expect(popCode(code)).toBe('code-2');
    expect(popCode(code)).toBeUndefined();
    expect(popQuestion(question)).toBe('question-2');
    expect(popQuestion(question)).toBeUndefined();

    expect(events.find((event) => event.type === 'tool_call_error')).toEqual({
      type: 'tool_call_error',
      data: {
        toolCallId: 'question-1',
        status: 'error',
        error: 'validation failed',
      },
    });
    expect(
      events.find(
        (event) =>
          event.type === 'tool_call_error' &&
          event.data.toolCallId === 'error-run',
      ),
    ).toEqual({
      type: 'tool_call_error',
      data: {
        toolCallId: 'error-run',
        status: 'error',
        error: 'x'.repeat(500),
      },
    });
    expect(
      events.some(
        (event) =>
          event.type === 'tool_call_error' &&
          event.data.toolCallId === 'interrupt-run',
      ),
    ).toBe(false);
  });

  it('attributes parent model output and tools while excluding nested child runs', async () => {
    const { driver, events, responses, tracker } = makeHarness();
    const callbacks = toolCallbacks(driver, { kind: 'start' });
    const graph = { getState: vi.fn(async () => ({ tasks: [] })) };

    async function* syntheticStream(): AsyncGenerator<AgentStreamEvent> {
      yield streamEvent('on_chain_start', 'tools', 'parent-tools', {
        metadata: { langgraph_node: 'tools' },
      });
      callbacks.handleToolStart(
        { name: 'web_search' },
        { query: 'parent' },
        'parent-tool',
        'parent-tools',
      );
      yield streamEvent('on_tool_start', 'deep_research', 'deep-run');
      callbacks.handleToolStart(
        { name: 'web_search' },
        { query: 'child' },
        'child-tool',
        'deep-run',
      );
      yield streamEvent('on_chat_model_start', 'parent-model', 'parent-model', {
        metadata: { langgraph_node: 'model_request' },
      });
      yield streamEvent('on_chat_model_start', 'child-model', 'child-model', {
        metadata: { langgraph_node: 'model_request' },
        parent_ids: ['deep-run'],
      });
      yield streamEvent(
        'on_chat_model_stream',
        'parent-model',
        'parent-model',
        {
          metadata: { langgraph_node: 'model_request' },
          data: { chunk: { content: 'parent response' } },
        },
      );
      yield streamEvent('on_chat_model_stream', 'child-model', 'child-model', {
        metadata: { langgraph_node: 'model_request' },
        data: { chunk: { content: 'child response' } },
        parent_ids: ['deep-run'],
      });
      yield streamEvent('on_chat_model_end', 'parent-model', 'parent-model', {
        metadata: { langgraph_node: 'model_request' },
        data: { output: { usage_metadata: usage(7, 3) } },
      });
      yield streamEvent('on_chat_model_end', 'child-model', 'child-model', {
        metadata: { langgraph_node: 'model_request' },
        data: { output: { usage_metadata: usage(100, 100) } },
        parent_ids: ['deep-run'],
      });
      yield streamEvent('on_chat_model_start', 'system-model', 'system-model', {
        metadata: { langgraph_node: 'tools' },
      });
      yield streamEvent('on_chat_model_end', 'system-model', 'system-model', {
        metadata: { langgraph_node: 'tools' },
        data: { output: { usage_metadata: usage(200, 200) } },
      });
      callbacks.handleToolEnd({}, 'parent-tool');
      callbacks.handleToolEnd({}, 'child-tool');
      yield streamEvent('on_tool_end', 'deep_research', 'deep-run');
    }

    await driver.consume(syntheticStream(), { kind: 'start' }, graph);

    expect(responses).toEqual(['parent response']);
    expect(tracker.perModel()).toEqual([
      { provider: 'test', model: 'chat-model', usage: usage(7, 3) },
    ]);
    expect(
      events.filter(
        (event) =>
          event.type === 'tool_call_started' ||
          event.type === 'tool_call_success',
      ),
    ).toEqual([
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 'parent-tool',
          toolType: 'web_search',
          status: 'running',
          attrs: { query: 'parent' },
        },
      },
      {
        type: 'tool_call_success',
        data: { toolCallId: 'parent-tool', status: 'success' },
      },
    ]);
  });

  it('emits an interrupt instead of final sources when the checkpoint is paused', async () => {
    const source = document('https://example.test/paused');
    const interrupt = {
      id: 'interrupt-1',
      value: {
        kind: 'ask_user' as const,
        toolCallId: 'tool-call-1',
        payload: { question: 'Continue?' },
      },
    };
    const { driver, events } = makeHarness();
    const graph = {
      getState: vi.fn(async () => ({ tasks: [{ interrupts: [interrupt] }] })),
    };

    const result = await driver.consume(
      streamOf([]),
      {
        kind: 'resume',
        replayedToolCallIds: new Set(),
        existingDocuments: [source],
      },
      graph,
    );

    expect(result.interrupted).toBe(true);
    expect(events).toContainEqual({
      type: 'interrupt',
      interrupts: [interrupt],
    });
    expect(events.some((event) => event.type === 'sources')).toBe(false);
  });

  it('numbers sources as tools return them and re-emits a snippet once read', async () => {
    const snippet = document('https://example.test/page', 'snippet');
    (snippet.metadata as Record<string, unknown>).processingType =
      'preview-only';
    const page = document('https://example.test/page', 'full page');
    const { driver, events } = makeHarness();
    const { sourceRegistry } = driver.buildConfig().context;
    const [found] = sourceRegistry.register([snippet]);
    const [read] = sourceRegistry.register([page]);
    expect(read.metadata.sourceId).toBe(found.metadata.sourceId);

    await driver.consume(
      streamOf([
        streamEvent('on_chain_end', 'url_fetch', 'fetch-1', {
          data: { output: { relevantDocuments: [read] } },
        }),
      ]),
      { kind: 'start' },
      { getState: vi.fn(async () => ({ tasks: [] })) },
    );

    expect(events.filter((event) => event.type === 'sources')).toEqual([
      expect.objectContaining({ data: [cited(page, 1)] }),
    ]);
  });

  it('emits every number the model has seen before pausing, so resume continues from it', async () => {
    const { driver, events } = makeHarness();
    const paused = driver.buildConfig().context.sourceRegistry;
    // A parallel tool registered its source, but the pause cut off its event.
    async function* cutOff(): AsyncGenerator<AgentStreamEvent> {
      paused.register([document('https://example.test/unfolded') as never]);
    }
    await driver.consume(
      cutOff(),
      { kind: 'start' },
      {
        getState: vi.fn(async () => ({
          tasks: [{ interrupts: [{ id: 'i', value: { toolCallId: 't' } }] }],
        })),
      },
    );
    expect(events.map((event) => event.type)).toEqual([
      'sources_added',
      'interrupt',
    ]);

    const emitted = events.flatMap((event) =>
      event.type === 'sources_added' ? event.data : [],
    );
    const resumed = makeHarness().driver;
    const { sourceRegistry } = resumed.buildConfig().context;
    await resumed.consume(
      streamOf([]),
      {
        kind: 'resume',
        replayedToolCallIds: new Set(),
        existingDocuments: emitted,
      },
      { getState: vi.fn(async () => ({ tasks: [] })) },
    );
    const [next] = sourceRegistry.register([
      document('https://example.test/next') as never,
    ]);
    expect(next.metadata.sourceId).toBe(2);
  });

  it('derives stable replay IDs and original widget mappings before resume', async () => {
    const source = document('source');
    const graph = {
      getState: vi.fn(async () => ({
        tasks: [
          {
            interrupts: [
              { id: 'one', value: { toolCallId: 'stable-one' } },
              { id: 'two', value: { toolCallId: 'stable-one' } },
              { id: 'three', value: { toolCallId: 'stable-two' } },
            ],
          },
        ],
      })),
    };
    const { driver } = makeHarness();

    const policy = await driver.prepareResumePolicy(
      graph,
      { 'stable-one': 'widget-one' },
      [source],
    );

    expect(policy).toEqual({
      kind: 'resume',
      replayedToolCallIds: new Set(['stable-one', 'stable-two']),
      originalWidgetMappings: { 'stable-one': 'widget-one' },
      existingDocuments: [source],
    });
  });

  it.each([
    { kind: 'start' as const, policy: { kind: 'start' as const } },
    {
      kind: 'resume' as const,
      policy: {
        kind: 'resume' as const,
        replayedToolCallIds: new Set<string>(),
      },
    },
  ])(
    'makes checkpoint scan failures fatal for $kind streams',
    async ({ policy }) => {
      const { driver } = makeHarness();
      const graph = {
        getState: vi.fn(async () => {
          throw new Error('checkpoint unavailable');
        }),
      };

      await expect(
        driver.consume(streamOf([]), policy, graph),
      ).rejects.toBeInstanceOf(AgentStreamIntegrityError);
    },
  );

  it('rejects malformed checkpoint state instead of completing a run', async () => {
    const { driver } = makeHarness();
    const graph = { getState: vi.fn(async () => ({ tasks: 'not-an-array' })) };

    await expect(
      driver.consume(
        streamOf([]),
        { kind: 'resume', replayedToolCallIds: new Set() },
        graph,
      ),
    ).rejects.toBeInstanceOf(AgentStreamIntegrityError);
  });

  it('stops on the hard signal without inspecting a checkpoint or consuming later events', async () => {
    const controller = new AbortController();
    const { driver, responses } = makeHarness({ signal: controller.signal });
    const graph = { getState: vi.fn(async () => ({ tasks: [] })) };

    async function* abortingStream(): AsyncGenerator<AgentStreamEvent> {
      yield streamEvent('on_chat_model_start', 'chat', 'model-1', {
        metadata: { langgraph_node: 'model_request' },
      });
      controller.abort();
      yield streamEvent('on_chat_model_stream', 'chat', 'model-1', {
        data: { chunk: { content: 'must not be forwarded' } },
      });
    }

    const result = await driver.consume(
      abortingStream(),
      { kind: 'start' },
      graph,
    );

    expect(result.aborted).toBe(true);
    expect(responses).toEqual([]);
    expect(graph.getState).not.toHaveBeenCalled();
  });

  it('propagates ordinary stream failures unchanged', async () => {
    const { driver } = makeHarness();

    async function* failingStream(): AsyncGenerator<AgentStreamEvent> {
      yield streamEvent('on_chat_model_start', 'chat', 'model-1', {
        metadata: { langgraph_node: 'model_request' },
      });
      throw new Error('stream broke');
    }

    await expect(
      driver.consume(failingStream(), { kind: 'start' }),
    ).rejects.toThrow('stream broke');
  });
});
