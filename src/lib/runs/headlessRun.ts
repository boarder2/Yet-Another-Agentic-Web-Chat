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
import { eq } from 'drizzle-orm';
import db from '@/lib/db';
import { chats, messages } from '@/lib/db/schema';
import { computeSanitizedContent } from '@/lib/db/sanitizedContent';
import {
  insertPartialAssistantRow,
  updateAssistantRow,
} from '@/lib/db/queries';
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
  type SearchAndAnswerCommand,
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

type ChatInsert = typeof chats.$inferInsert;

/** A run's start as it reads in a headless chat's title: `YYYY-MM-DD HH:MM` UTC. */
export const titleTimestamp = (date = new Date()) =>
  date.toISOString().slice(0, 16).replace('T', ' ');

/**
 * Create a headless run's chat with its user message and running assistant
 * row. The chat carries the active-run markers interactive runs set, so lists
 * show it running and the boot sweep clears them if the process dies mid-run.
 */
export async function openHeadlessChat({
  chat,
  query,
  userMessageId,
  aiMessageId,
}: {
  chat: Omit<ChatInsert, 'createdAt' | 'activeRunMessageId'>;
  query: string;
  userMessageId: string;
  aiMessageId: string;
}): Promise<void> {
  await db
    .insert(chats)
    .values({
      files: [],
      ...chat,
      createdAt: Date.now(),
      activeRunMessageId: userMessageId,
      activeRunStartedAt: Date.now(),
    })
    .execute();
  await db
    .insert(messages)
    .values({
      content: query,
      sanitizedContent: computeSanitizedContent(query),
      chatId: chat.id,
      messageId: userMessageId,
      role: 'user',
      metadata: JSON.stringify({ createdAt: new Date() }),
    })
    .execute();
  // Image generation validates the durable assistant provenance before saving.
  await insertPartialAssistantRow(aiMessageId, chat.id, {
    createdAt: new Date(),
    runStatus: 'running',
  });
}

/** Clear a headless chat's active-run markers, recording how the run ended. */
export async function closeHeadlessChat(
  chatId: string,
  end: Pick<ChatInsert, 'lastRunStatus' | 'lastRunViewed'>,
): Promise<void> {
  await db
    .update(chats)
    .set({ activeRunMessageId: null, activeRunStartedAt: null, ...end })
    .where(eq(chats.id, chatId))
    .execute();
}

/**
 * Persist a failed headless run's answer onto its assistant row, or as a new
 * row when the run failed before `openHeadlessChat` created it.
 */
export async function persistHeadlessFailure({
  chatId,
  aiMessageId,
  assistantRowReady,
  content,
}: {
  chatId: string;
  aiMessageId: string;
  assistantRowReady: boolean;
  content: string;
}): Promise<void> {
  if (assistantRowReady) {
    await updateAssistantRow(aiMessageId, {
      content,
      metadata: { createdAt: new Date() },
    });
    return;
  }
  await db
    .insert(messages)
    .values({
      content,
      sanitizedContent: computeSanitizedContent(content),
      chatId,
      messageId: aiMessageId,
      role: 'assistant',
      metadata: JSON.stringify({ createdAt: new Date() }),
    })
    .execute();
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
  extraTools,
}: {
  dependencies: Pick<AgentDependencies, 'chatLlm' | 'systemLlm' | 'embeddings'>;
  run: AgentRunConfig;
  query: string;
  history?: BaseMessage[];
  extraTools?: SearchAndAnswerCommand['extraTools'];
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

    agent.searchAndAnswer({
      query,
      history,
      ...(extraTools?.length && { extraTools }),
    });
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
