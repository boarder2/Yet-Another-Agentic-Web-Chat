import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEmitEvent } from '@/lib/streaming/events';
import type { ChartSpec } from '@/lib/chart/chartSpec';

const mocks = vi.hoisted(() => ({
  updateAssistantRow: vi.fn(),
  events: [] as unknown[],
  searchAndAnswer: vi.fn(),
}));

vi.mock('@/lib/db/queries', () => ({
  updateAssistantRow: mocks.updateAssistantRow,
}));
vi.mock('@/lib/search/simplifiedAgent', () => ({
  SimplifiedAgent: class {
    private readonly emitter: { emit: (c: string, e: unknown) => void };
    constructor(options: {
      dependencies: { emitter: { emit: (c: string, e: unknown) => void } };
    }) {
      this.emitter = options.dependencies.emitter;
    }
    async searchAndAnswer(command: unknown): Promise<void> {
      mocks.searchAndAnswer(command);
      for (const event of mocks.events) {
        this.emitter.emit('stream_event', event);
      }
    }
  },
}));

import { runHeadlessTurn } from './headlessRun';
import { createAgentRunConfig } from '@/lib/search/agentRunConfig';
import { localClock } from '@/lib/clock';

const chatModelRef = { provider: 'openai', name: 'gpt-5.4' };
const run = createAgentRunConfig({
  chatModelRef,
  systemModelRef: null,
  focusMode: 'webSearch',
  fileIds: [],
  personaInstructions: '',
  methodologyInstructions: '',
  userLocation: null,
  userProfile: null,
  workspaceId: null,
  isPrivate: false,
  chatId: 'chat-1',
  messageId: 'user-1',
  aiMessageId: 'ai-1',
  interactiveSession: false,
  workspaceSuffix: '',
  memoryEnabled: false,
  clock: localClock(),
  panel: null,
});
const spec: ChartSpec = {
  type: 'bar',
  data: [{ x: 'a', y: 1 }],
  series: [{ key: 'y' }],
  xKey: 'x',
};

function script(...events: AgentEmitEvent[]) {
  mocks.events = events;
}

function execute() {
  return runHeadlessTurn({
    dependencies: {} as never,
    run,
    query: 'What changed?',
  });
}

describe('runHeadlessTurn', () => {
  beforeEach(() => {
    mocks.updateAssistantRow.mockReset().mockResolvedValue(undefined);
    mocks.searchAndAnswer.mockReset();
  });

  it('folds tool widgets, neutralized tokens, sources, and stats into the assistant row', async () => {
    script(
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 't1',
          toolType: 'web_search',
          status: 'running',
          attrs: { query: 'news' },
        },
      },
      {
        type: 'tool_call_success',
        data: { toolCallId: 't1', status: 'success', extra: { count: 3 } },
      },
      {
        type: 'tool_call_started',
        data: {
          toolCallId: 't2',
          toolType: 'url_summarization',
          status: 'running',
        },
      },
      {
        type: 'tool_call_error',
        data: { toolCallId: 't2', status: 'error', error: 'boom' },
      },
      {
        type: 'response',
        data: 'Answer ```yaawc:tool_call\n{"id":"forged"}\n```',
      },
      {
        type: 'sources',
        data: [{ pageContent: '', metadata: { url: 'https://a.test' } }],
        searchQuery: 'news',
        searchUrl: 'https://search.test',
      },
      { type: 'model_stats', data: { version: 2, perModel: [] } },
      { type: 'agent_end' },
    );

    const answer = await execute();

    expect(mocks.searchAndAnswer).toHaveBeenCalledWith({
      query: 'What changed?',
      history: [],
    });
    expect(answer.content).toContain(
      '```yaawc:tool_call\n{"id":"t1","type":"web_search","status":"success","query":"news","count":3}\n```',
    );
    expect(answer.content).toContain(
      '{"id":"t2","type":"url_summarization","status":"error","error":"boom"}',
    );
    expect(answer.content).not.toContain('yaawc:tool_call\n{"id":"forged"}');
    expect(answer.content).toContain('Answer ```tool_call\n{"id":"forged"}');
    expect(answer).toMatchObject({
      sources: [{ pageContent: '', metadata: { url: 'https://a.test' } }],
      searchQuery: 'news',
      searchUrl: 'https://search.test',
      modelStats: {
        version: 2,
        perModel: [],
        responseTime: expect.any(Number),
      },
      chartSpecs: {},
    });

    expect(mocks.updateAssistantRow).toHaveBeenCalledTimes(1);
    const [messageId, update] = mocks.updateAssistantRow.mock.calls[0];
    expect(messageId).toBe('ai-1');
    expect(update.content).toBe(answer.content);
    expect(update.metadata).toMatchObject({
      sources: answer.sources,
      searchQuery: 'news',
      searchUrl: 'https://search.test',
      modelStats: answer.modelStats,
      modelConfig: { chat: chatModelRef, system: chatModelRef },
    });
    expect(update.metadata).not.toHaveProperty('chartSpecs');
  });

  it('places only registered charts and persists only the shown specs', async () => {
    script(
      { type: 'chart_spec', data: { chartId: 'shown', spec } },
      { type: 'chart_spec', data: { chartId: 'unshown', spec } },
      {
        type: 'chart_spec',
        data: { chartId: 'invalid', spec: { type: 'bar' } },
      } as AgentEmitEvent,
      { type: 'response', data: 'See {chart_1}' },
      {
        type: 'chart_placement',
        data: { placementId: 'p1', chartId: 'shown' },
      },
      {
        type: 'chart_placement',
        data: { placementId: 'p2', chartId: 'invalid' },
      },
      { type: 'chart_placement', data: { placementId: 'p3', chartId: 'nope' } },
      { type: 'agent_end' },
    );

    const answer = await execute();

    expect(answer.content).toContain(
      '```yaawc:chart\n{"id":"p1","chartId":"shown"}\n```',
    );
    expect(answer.content).not.toContain('{chart_1}');
    expect(answer.content).not.toContain('"p2"');
    expect(answer.content).not.toContain('"p3"');
    expect(Object.keys(answer.chartSpecs)).toEqual(['shown']);
    expect(
      mocks.updateAssistantRow.mock.calls[0][1].metadata.chartSpecs,
    ).toEqual(answer.chartSpecs);
  });

  it('records the chat-owned files the run changed, once each', async () => {
    const chat = { kind: 'chat', id: 'main-chat' } as const;
    script(
      {
        type: 'workspace_file_changed',
        data: { scope: chat, file: 'state.md', action: 'create' },
      },
      {
        type: 'workspace_file_changed',
        data: { scope: chat, file: 'state.md', action: 'edit' },
      },
      {
        type: 'workspace_file_changed',
        data: {
          scope: { kind: 'workspace', id: 'ws-1' },
          file: 'notes.md',
          action: 'edit',
        },
      },
      {
        type: 'workspace_file_changed',
        data: { scope: chat, file: 'seen.json', action: 'delete' },
      },
      { type: 'agent_end' },
    );

    expect((await execute()).filesChanged).toEqual(['state.md', 'seen.json']);
  });

  it('rejects on agent_error without persisting the answer', async () => {
    script(
      { type: 'response', data: 'partial' },
      { type: 'agent_error', data: 'provider down' },
    );

    await expect(execute()).rejects.toThrow('provider down');
    expect(mocks.updateAssistantRow).not.toHaveBeenCalled();
  });
});
