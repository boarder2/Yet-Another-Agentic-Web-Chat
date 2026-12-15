/**
 * Headless execution of one agent turn: runs `SimplifiedAgent` with no client
 * attached, folds its stream events into one persisted answer (the writer role
 * `runHost` plays for live runs), and returns that answer.
 *
 * Subagent, code-execution, and user-question events are not folded — a
 * headless run has no human to answer them.
 */

import { EventEmitter } from 'stream';
import type { BaseMessage } from '@langchain/core/messages';
import { updateAssistantRow } from '@/lib/db/queries';
import {
  appendWidget,
  appendChartWidget,
  updateWidget,
  neutralizeSpoofedFences,
  type ToolCallPayload,
} from '@/lib/widgets/envelope';
import {
  SimplifiedAgent,
  type AgentDependencies,
} from '@/lib/search/simplifiedAgent';
import { createTurnTracker } from '@/lib/tokens/tracker';
import { onStreamEvent } from '@/lib/streaming/events';
import { resolveChartPlacement } from '@/lib/chart/placement';
import { ChartSpecSchema, type ChartSpec } from '@/lib/chart/chartSpec';
import { stripStreamedChartTags } from '@/lib/utils/contentStripping';
import {
  buildAgentModelConfigAudit,
  type AgentRunConfig,
} from '@/lib/search/agentRunConfig';

export interface HeadlessAnswer {
  content: string;
  sources: Array<Record<string, unknown>>;
  searchQuery: string;
  searchUrl: string;
  modelStats?: Record<string, unknown>;
  /** Specs of the charts placed in `content`, keyed by private chart id. */
  chartSpecs: Record<string, ChartSpec>;
  /** Names of the chat-owned files (monitor storage) the run changed. */
  filesChanged: string[];
}

/** Assistant-row metadata for a folded answer, as a live run would persist. */
export function headlessAnswerMetadata(
  answer: HeadlessAnswer,
  run: AgentRunConfig,
): Record<string, unknown> {
  return {
    createdAt: new Date(),
    ...(answer.sources.length > 0 && { sources: answer.sources }),
    ...(answer.searchQuery && { searchQuery: answer.searchQuery }),
    ...(answer.searchUrl && { searchUrl: answer.searchUrl }),
    ...(answer.modelStats && { modelStats: answer.modelStats }),
    modelConfig: buildAgentModelConfigAudit(run),
    ...(Object.keys(answer.chartSpecs).length > 0 && {
      chartSpecs: answer.chartSpecs,
    }),
  };
}

/**
 * Run one turn headlessly and persist its answer onto the run's existing
 * assistant row (`run.aiMessageId`). Rejects on `agent_error` without touching
 * the row, leaving failure persistence to the caller.
 */
export async function runHeadlessTurn({
  dependencies,
  run,
  query,
  history = [],
}: {
  dependencies: Pick<AgentDependencies, 'chatLlm' | 'systemLlm' | 'embeddings'>;
  run: AgentRunConfig;
  query: string;
  history?: BaseMessage[];
}): Promise<HeadlessAnswer> {
  const { aiMessageId } = run;
  if (!aiMessageId) {
    throw new Error('A headless run needs an assistant message id');
  }

  const abortController = new AbortController();
  const emitter = new EventEmitter();
  const tokenTracking = createTurnTracker(
    emitter,
    run.chatModelRef,
    run.systemModelRef,
  );
  const agent = new SimplifiedAgent({
    dependencies: { ...dependencies, emitter, tokenTracking },
    run,
    context: {
      signal: abortController.signal,
      retrievalSignal: abortController.signal,
      memorySection: '',
      invokedSkillNames: [],
    },
  });

  let content = '';
  let sources: Array<Record<string, unknown>> = [];
  let searchQuery = '';
  let searchUrl = '';
  let modelStats: Record<string, unknown> | undefined;
  const chartSpecs: Record<string, ChartSpec> = {};
  const shownChartIds = new Set<string>();
  const filesChanged = new Set<string>();
  const startTime = Date.now();

  await new Promise<void>((resolve, reject) => {
    onStreamEvent(emitter, (event) => {
      if (event.type === 'response') {
        content = stripStreamedChartTags(
          content + neutralizeSpoofedFences(event.data),
        );
      } else if (event.type === 'sources' || event.type === 'sources_added') {
        sources = event.data as unknown as Array<Record<string, unknown>>;
        if (event.searchQuery) searchQuery = event.searchQuery;
        if (event.searchUrl) searchUrl = event.searchUrl;
      } else if (event.type === 'tool_call_started') {
        content = appendWidget<ToolCallPayload>(content, 'tool_call', {
          id: event.data.toolCallId,
          type: event.data.toolType,
          status: event.data.status,
          ...event.data.attrs,
        });
      } else if (event.type === 'tool_call_success') {
        content = updateWidget<ToolCallPayload>(
          content,
          'tool_call',
          event.data.toolCallId,
          { status: event.data.status, ...event.data.extra },
        );
      } else if (event.type === 'tool_call_error') {
        content = updateWidget<ToolCallPayload>(
          content,
          'tool_call',
          event.data.toolCallId,
          { status: event.data.status, error: event.data.error },
        );
      } else if (event.type === 'chart_spec') {
        const parsed = ChartSpecSchema.safeParse(event.data.spec);
        if (event.data.chartId && parsed.success) {
          chartSpecs[event.data.chartId] = parsed.data;
        }
      } else if (event.type === 'chart_placement') {
        const payload = resolveChartPlacement(chartSpecs, event.data);
        if (payload) {
          shownChartIds.add(payload.chartId);
          content = appendChartWidget(content, payload);
        }
      } else if (event.type === 'workspace_file_changed') {
        if (event.data.scope.kind === 'chat') filesChanged.add(event.data.file);
      } else if (event.type === 'model_stats') {
        modelStats = event.data as unknown as Record<string, unknown>;
      } else if (event.type === 'agent_end') {
        resolve();
      } else if (event.type === 'agent_error') {
        reject(new Error(event.data));
      }
    });

    agent.searchAndAnswer({ query, history });
  });

  const answer: HeadlessAnswer = {
    content,
    sources,
    searchQuery,
    searchUrl,
    modelStats: modelStats && {
      ...modelStats,
      responseTime: Date.now() - startTime,
    },
    chartSpecs: Object.fromEntries(
      [...shownChartIds].map((id) => [id, chartSpecs[id]]),
    ),
    filesChanged: [...filesChanged],
  };
  await updateAssistantRow(aiMessageId, {
    content,
    metadata: headlessAnswerMetadata(answer, run),
  });
  return answer;
}
