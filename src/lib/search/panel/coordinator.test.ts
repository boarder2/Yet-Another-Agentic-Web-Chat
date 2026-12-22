import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import type { CachedEmbeddings } from '@/lib/utils/cachedEmbeddings';
import type { TokenTracker } from '@/lib/tokens/tracker';

const coordinatorMocks = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  /** Per executor, in start order: its answer and the sources it cites. */
  answers: [] as Array<{ text: string; sources: unknown[] }>,
}));

vi.mock('@/lib/search/simplifiedAgent', () => ({
  SimplifiedAgent: class FakeSimplifiedAgent {
    private readonly emitter: {
      emit: (channel: string, event: unknown) => void;
    };

    constructor(options: {
      dependencies: {
        emitter: {
          emit: (channel: string, event: unknown) => void;
        };
      };
      run: Record<string, unknown>;
    }) {
      coordinatorMocks.runs.push(options.run);
      this.emitter = options.dependencies.emitter;
    }

    async searchAndAnswer(): Promise<void> {
      const answer = coordinatorMocks.answers.shift();
      if (answer) {
        this.emitter.emit('stream_event', {
          type: 'response',
          data: answer.text,
        });
        this.emitter.emit('stream_event', {
          type: 'sources',
          data: answer.sources,
        });
        return;
      }
      const spec = {
        type: 'line',
        title: 'Executor trend',
        data: [{ label: 'A', series_1: 1 }],
        series: [{ key: 'series_1', label: 'Value' }],
        xKey: 'label',
      };
      this.emitter.emit('stream_event', {
        type: 'chart_spec',
        data: {
          chartId: 'same-private-id',
          handle: 'chart_1',
          spec,
        },
      });
      this.emitter.emit('stream_event', {
        type: 'chart_placement',
        data: {
          placementId: 'placement_1',
          chartId: 'same-private-id',
          handle: 'chart_1',
        },
      });
      this.emitter.emit('stream_event', {
        type: 'response',
        data: 'Answer <Chart id="same-private-id"/>',
      });
      this.emitter.emit('stream_event', {
        type: 'sources',
        data: [],
        searchQuery: 'query',
        searchUrl: '',
      });
    }
  },
}));

vi.mock('@/lib/tools/agents', () => ({
  getAllAgentTools: () => [],
  getWebSearchTools: () => [],
  getLocalResearchTools: () => [],
  fileSearchTools: [],
}));
vi.mock('@/lib/tools/panel/restrictedToolset', () => ({
  filterExecutorTools: (tools: unknown[]) => tools,
}));
vi.mock('@/lib/utils/modelUtils', () => ({
  getModelName: () => 'fake-model',
}));
vi.mock('@/lib/utils/contentUtils', () => ({
  removeThinkingBlocks: (text: string) => text,
}));

import { PanelCoordinator } from './coordinator';

const CLOCK = { now: '2026-10-03T12:00:00Z', timeZone: 'America/Chicago' };

const fakeModel = {} as never;
const registerRecorder = vi.fn(() => ({}));
const fakeTracker = {
  register: registerRecorder,
  scopeUsage: vi.fn(() => undefined),
} as unknown as TokenTracker;

function eventsFor(
  events: Array<{ executorIdx?: number; type: string; data?: unknown }>,
  type: string,
  executorIdx: number,
): Array<{ executorIdx?: number; type: string; data?: unknown }> {
  return events.filter((event) => {
    const dataExecutorIdx =
      event.data && typeof event.data === 'object'
        ? (event.data as { executorIdx?: unknown }).executorIdx
        : undefined;
    return (
      event.type === type &&
      (event.executorIdx ?? dataExecutorIdx) === executorIdx
    );
  });
}

describe('PanelCoordinator structured chart bridge', () => {
  it('namespaces overlapping executor chart handles and forwards placements to columns', async () => {
    const parentEmitter = new EventEmitter();
    const events: Array<{
      executorIdx?: number;
      type: string;
      data?: unknown;
    }> = [];
    parentEmitter.on('stream_event', (event) => events.push(event));

    const coordinator = new PanelCoordinator({
      executors: [
        {
          ref: { provider: 'test', name: 'executor-a' },
          llm: fakeModel,
        },
        {
          ref: { provider: 'test', name: 'executor-b' },
          llm: fakeModel,
        },
      ],
      systemLlm: fakeModel,
      embeddings: {} as CachedEmbeddings,
      parentEmitter,
      signal: new AbortController().signal,
      messageId: 'message-1',
      clock: CLOCK,
      tracker: fakeTracker,
      systemModelRef: { provider: 'test', name: 'system' },
    });

    const result = await coordinator.run('query', [], [], 'webSearch');

    expect(
      result.executorResults.every((executor) => executor.status === 'success'),
    ).toBe(true);
    for (const idx of [0, 1]) {
      const registrations = eventsFor(events, 'chart_spec', idx);
      const placements = eventsFor(events, 'panel_executor_chart', idx);
      expect(registrations).toHaveLength(1);
      expect(placements).toHaveLength(1);
      expect(registrations[0].data).toMatchObject({
        chartId: `panel_${idx}_same-private-id`,
        handle: 'chart_1',
        executorIdx: idx,
      });
      expect(placements[0].data).toMatchObject({
        chartId: `panel_${idx}_same-private-id`,
        placementId: `panel_${idx}_placement_1`,
        handle: 'chart_1',
      });
    }

    expect(
      events.filter((event) => event.type === 'chart_placement'),
    ).toHaveLength(0);
    expect(result.executorResults.map((executor) => executor.text)).toEqual([
      'Answer',
      'Answer',
    ]);
  });

  it('renumbers each answer to the merged sources', async () => {
    const source = (url: string, sourceId: number) => ({
      pageContent: url,
      metadata: { url, sourceId },
    });
    coordinatorMocks.answers.push(
      { text: 'A[1][2]', sources: [source('x', 1), source('y', 2)] },
      { text: 'B[1][2]', sources: [source('y', 1), source('z', 2)] },
    );
    const executor = {
      ref: { provider: 'test', name: 'executor' },
      llm: fakeModel,
    };

    const { executorResults, mergedSources } = await new PanelCoordinator({
      executors: [executor, executor],
      systemLlm: fakeModel,
      embeddings: {} as CachedEmbeddings,
      parentEmitter: new EventEmitter(),
      signal: new AbortController().signal,
      messageId: 'message-sources',
      clock: CLOCK,
      tracker: fakeTracker,
      systemModelRef: { provider: 'test', name: 'system' },
    }).run('query', [], [], 'webSearch');

    expect(executorResults.map((result) => result.text)).toEqual([
      'A[1][2]',
      'B[2][3]',
    ]);
    expect(
      mergedSources.map(({ metadata }) => [metadata.sourceId, metadata.url]),
    ).toEqual([
      [1, 'x'],
      [2, 'y'],
      [3, 'z'],
    ]);
  });

  it('registers each executor with its effort and shares the System effort', async () => {
    registerRecorder.mockClear();
    coordinatorMocks.runs.length = 0;
    const coordinator = new PanelCoordinator({
      executors: [
        {
          ref: {
            provider: 'openai',
            name: 'executor-a',
            reasoningEffort: 'high',
          },
          llm: fakeModel,
        },
        {
          ref: {
            provider: 'anthropic',
            name: 'executor-b',
            reasoningEffort: 'low',
          },
          llm: fakeModel,
        },
      ],
      systemLlm: fakeModel,
      embeddings: {} as CachedEmbeddings,
      parentEmitter: new EventEmitter(),
      signal: new AbortController().signal,
      messageId: 'message-effort',
      clock: CLOCK,
      tracker: fakeTracker,
      systemModelRef: {
        provider: 'openai',
        name: 'system',
        reasoningEffort: 'medium',
      },
    });

    await coordinator.run('query', [], [], 'webSearch');

    expect(registerRecorder).toHaveBeenCalledWith({
      provider: 'openai',
      model: 'executor-a',
      reasoningEffort: 'high',
      role: 'chat',
      scope: 'panel_executor:0',
    });
    expect(registerRecorder).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'executor-b',
      reasoningEffort: 'low',
      role: 'chat',
      scope: 'panel_executor:1',
    });
    expect(registerRecorder).toHaveBeenCalledWith({
      provider: 'openai',
      model: 'system',
      reasoningEffort: 'medium',
      role: 'system',
      scope: 'panel_executor:0',
    });
    expect(registerRecorder).toHaveBeenCalledWith({
      provider: 'openai',
      model: 'system',
      reasoningEffort: 'medium',
      role: 'system',
      scope: 'panel_executor:1',
    });
    expect(coordinatorMocks.runs).toEqual([
      expect.objectContaining({
        chatModelRef: {
          provider: 'openai',
          name: 'executor-a',
          reasoningEffort: 'high',
        },
        systemModelRef: {
          provider: 'openai',
          name: 'system',
          reasoningEffort: 'medium',
        },
        clock: CLOCK,
      }),
      expect.objectContaining({
        chatModelRef: {
          provider: 'anthropic',
          name: 'executor-b',
          reasoningEffort: 'low',
        },
        systemModelRef: {
          provider: 'openai',
          name: 'system',
          reasoningEffort: 'medium',
        },
        clock: CLOCK,
      }),
    ]);
  });
});
