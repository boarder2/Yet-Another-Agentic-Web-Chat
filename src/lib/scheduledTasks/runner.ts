/**
 * Headless runner for a schedule (one-shot report in run history).
 *
 * Known v1 limitations:
 * - Subagent events (subagent_started, subagent_data, etc.) are not collected.
 *   If a schedule triggers deep_research, the persisted message may have
 *   incomplete subagent markup.
 * - Code-execution and user-question events are ignored (headless, no human).
 * - Memory extraction is NOT run for scheduled runs to keep them deterministic.
 *
 * Config + prompt substitution are shared with the manual run path via
 * resolveWorkflowRun (§7.3); only this execution surface (headless persist vs
 * interactive stream) differs.
 */

import crypto from 'crypto';
import { EventEmitter } from 'stream';
import db from '@/lib/db';
import {
  chats,
  messages as messagesSchema,
  schedules,
  workflows,
} from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { computeSanitizedContent } from '@/lib/db/sanitizedContent';
import {
  insertPartialAssistantRow,
  updateAssistantRow,
} from '@/lib/db/queries';
import { resolveChatAndEmbedding } from '@/lib/providers/resolveModels';
import {
  getPersonaInstructionsOnly,
  getMethodologyInstructions,
} from '@/lib/utils/prompts';
import {
  appendWidget,
  appendChartWidget,
  updateWidget,
  neutralizeSpoofedFences,
  type ToolCallPayload,
} from '@/lib/widgets/envelope';
import { SimplifiedAgent } from '@/lib/search/simplifiedAgent';
import { createTurnTracker } from '@/lib/tokens/tracker';
import { onStreamEvent } from '@/lib/streaming/events';
import { resolveChartPlacement } from '@/lib/chart/placement';
import { ChartSpecSchema, type ChartSpec } from '@/lib/chart/chartSpec';
import { stripStreamedChartTags } from '@/lib/utils/contentStripping';
import { resolveWorkflowRun } from '@/lib/workflows/resolveWorkflowRun';
import { clockInZone } from '@/lib/clock';
import {
  buildAgentModelConfigAudit,
  createAgentRunConfig,
} from '@/lib/search/agentRunConfig';

type ScheduleRow = typeof schedules.$inferSelect;
type WorkflowRow = typeof workflows.$inferSelect;

async function resolveRunnableSchedule(
  scheduleId: string,
): Promise<
  | { ok: true; schedule: ScheduleRow; workflow: WorkflowRow }
  | { ok: false; error: string }
> {
  const schedule = await db.query.schedules.findFirst({
    where: eq(schedules.id, scheduleId),
  });

  if (!schedule || !schedule.enabled) {
    return { ok: false, error: 'Schedule not found or disabled' };
  }

  const workflow = await db.query.workflows.findFirst({
    where: eq(workflows.id, schedule.workflowId),
  });
  if (!workflow) {
    return { ok: false, error: 'Workflow not found' };
  }
  return { ok: true, schedule, workflow };
}

/** Run a schedule headlessly and wait for completion (cron path). */
export async function runSchedule(
  scheduleId: string,
): Promise<{ chatId: string; status: 'success' | 'error'; error?: string }> {
  const resolved = await resolveRunnableSchedule(scheduleId);
  if (!resolved.ok) {
    return { chatId: '', status: 'error', error: resolved.error };
  }
  return executeScheduleRun(resolved.schedule, resolved.workflow);
}

/** Start a headless run without waiting for it, returning the new run chat's
 *  id immediately (`manage_scheduled_tasks` run_now). Completion is persisted
 *  to that chat by the background execution, like any scheduled run. */
export async function startScheduleRun(
  scheduleId: string,
): Promise<{ chatId: string } | { error: string }> {
  const resolved = await resolveRunnableSchedule(scheduleId);
  if (!resolved.ok) return { error: resolved.error };
  const chatId = crypto.randomUUID();
  void executeScheduleRun(resolved.schedule, resolved.workflow, chatId).catch(
    (err: unknown) =>
      console.error(
        '[runSchedule] background run failed outside handler:',
        err,
      ),
  );
  return { chatId };
}

async function executeScheduleRun(
  schedule: ScheduleRow,
  workflow: WorkflowRow,
  chatId: string = crypto.randomUUID(),
): Promise<{ chatId: string; status: 'success' | 'error'; error?: string }> {
  const userMessageId = crypto.randomBytes(7).toString('hex');
  const aiMessageId = crypto.randomBytes(7).toString('hex');
  let assistantRowReady = false;

  try {
    // No browser here: the LLM reads the fire time in the schedule's zone.
    const clock = clockInZone(schedule.timezone);
    const run = resolveWorkflowRun(workflow, schedule.inputValues ?? {}, clock);

    const resolved = await resolveChatAndEmbedding({
      chatModel: run.chatModel,
      systemModel: run.systemModel,
    });
    const { chatLlm, systemLlm, embedding } = resolved;
    const chatModelRef = resolved.chatModelRef;
    const systemModelRef = resolved.systemModelRef;

    const personaInstructionsContent = await getPersonaInstructionsOnly(
      run.selectedSystemPromptIds,
    );
    const methodologyInstructions = await getMethodologyInstructions(
      run.selectedMethodologyId,
    );

    const composedQuery = run.composedQuery;

    // Insert chat row. Mark it in-progress with the same activeRunMessageId/
    // activeRunStartedAt markers interactive runs use so the list can show
    // "running" and the unread badge stays suppressed until the run finishes.
    await db
      .insert(chats)
      .values({
        id: chatId,
        title: `${schedule.label} — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
        createdAt: Date.now(),
        focusMode: run.focusMode,
        files: [],
        isPrivate: 0,
        scheduleId: schedule.id,
        lastRunViewed: 0,
        activeRunMessageId: userMessageId,
        activeRunStartedAt: Date.now(),
      })
      .execute();

    await db
      .insert(messagesSchema)
      .values({
        content: composedQuery,
        sanitizedContent: computeSanitizedContent(composedQuery),
        chatId,
        messageId: userMessageId,
        role: 'user',
        metadata: JSON.stringify({ createdAt: new Date() }),
      })
      .execute();

    // Image generation validates the durable assistant provenance before saving.
    await insertPartialAssistantRow(aiMessageId, chatId, {
      createdAt: new Date(),
      runStatus: 'running',
    });
    assistantRowReady = true;

    const abortController = new AbortController();
    const emitter = new EventEmitter();
    const { tracker, chatRecorder, systemRecorder } = createTurnTracker(
      emitter,
      chatModelRef,
      systemModelRef,
    );
    const runConfig = createAgentRunConfig({
      chatModelRef,
      systemModelRef,
      focusMode: run.focusMode,
      fileIds: [],
      personaInstructions: personaInstructionsContent,
      methodologyInstructions,
      userLocation: null,
      userProfile: null,
      workspaceId: null,
      isPrivate: false,
      chatId,
      messageId: userMessageId,
      aiMessageId,
      interactiveSession: false,
      workspaceSuffix: '',
      memoryEnabled: false,
      clock,
      panel: null,
    });
    const agent = new SimplifiedAgent({
      dependencies: {
        chatLlm,
        systemLlm,
        embeddings: embedding,
        emitter,
        tokenTracking: { tracker, chatRecorder, systemRecorder },
      },
      run: runConfig,
      context: {
        signal: abortController.signal,
        retrievalSignal: abortController.signal,
        memorySection: '',
        invokedSkillNames: [],
      },
    });

    let receivedMessage = '';
    let sources: Array<Record<string, unknown>> = [];
    let searchQuery = '';
    let searchUrl = '';
    let modelStats: Record<string, unknown> | undefined;
    const chartSpecs: Record<string, ChartSpec> = {};
    const shownChartIds = new Set<string>();
    const startTime = Date.now();

    await new Promise<void>((resolve, reject) => {
      onStreamEvent(emitter, (event) => {
        if (event.type === 'response') {
          receivedMessage = stripStreamedChartTags(
            receivedMessage + neutralizeSpoofedFences(event.data),
          );
        } else if (event.type === 'sources' || event.type === 'sources_added') {
          sources = event.data as unknown as Array<Record<string, unknown>>;
          if (event.searchQuery) searchQuery = event.searchQuery;
          if (event.searchUrl) searchUrl = event.searchUrl;
        } else if (event.type === 'tool_call_started') {
          receivedMessage = appendWidget<ToolCallPayload>(
            receivedMessage,
            'tool_call',
            {
              id: event.data.toolCallId,
              type: event.data.toolType,
              status: event.data.status,
              ...event.data.attrs,
            },
          );
        } else if (event.type === 'tool_call_success') {
          receivedMessage = updateWidget<ToolCallPayload>(
            receivedMessage,
            'tool_call',
            event.data.toolCallId,
            { status: event.data.status, ...event.data.extra },
          );
        } else if (event.type === 'tool_call_error') {
          receivedMessage = updateWidget<ToolCallPayload>(
            receivedMessage,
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
            receivedMessage = appendChartWidget(receivedMessage, payload);
          }
        } else if (event.type === 'model_stats') {
          modelStats = event.data as unknown as Record<string, unknown>;
        } else if (event.type === 'agent_end') {
          resolve();
        } else if (event.type === 'agent_error') {
          reject(new Error(event.data));
        }
      });

      agent.searchAndAnswer({
        query: composedQuery,
        history: [],
      });
    });

    if (modelStats) {
      modelStats = { ...modelStats, responseTime: Date.now() - startTime };
    }

    await updateAssistantRow(aiMessageId, {
      content: receivedMessage,
      metadata: {
        createdAt: new Date(),
        ...(sources.length > 0 && { sources }),
        ...(searchQuery && { searchQuery }),
        ...(searchUrl && { searchUrl }),
        ...(modelStats && { modelStats }),
        modelConfig: buildAgentModelConfigAudit(runConfig),
        ...(shownChartIds.size > 0 && {
          chartSpecs: Object.fromEntries(
            [...shownChartIds]
              .filter((id) => chartSpecs[id])
              .map((id) => [id, chartSpecs[id]]),
          ),
        }),
      },
    });

    // Mirror runHost's terminate: stamp the chat-level run state so the run
    // shows up as an ordinary unread run in History (headless, so never viewed).
    await db
      .update(chats)
      .set({
        activeRunMessageId: null,
        activeRunStartedAt: null,
        lastRunStatus: 'completed',
        lastRunViewed: 0,
      })
      .where(eq(chats.id, chatId))
      .execute();

    await db
      .update(schedules)
      .set({
        lastRunAt: new Date(),
        lastRunStatus: 'success',
        lastRunError: null,
        lastRunChatId: chatId,
        updatedAt: new Date(),
      })
      .where(eq(schedules.id, schedule.id))
      .execute();

    return { chatId, status: 'success' };
  } catch (err) {
    const errorMsg =
      err instanceof Error ? err.message : 'Unknown error during scheduled run';

    try {
      const failureContent = `**Scheduled run failed:** ${errorMsg}`;
      if (assistantRowReady) {
        await updateAssistantRow(aiMessageId, {
          content: failureContent,
          metadata: { createdAt: new Date() },
        });
      } else {
        await db
          .insert(messagesSchema)
          .values({
            content: failureContent,
            sanitizedContent: computeSanitizedContent(failureContent),
            chatId,
            messageId: aiMessageId,
            role: 'assistant',
            metadata: JSON.stringify({ createdAt: new Date() }),
          })
          .execute();
      }
    } catch {
      // Best-effort
    }

    try {
      await db
        .update(chats)
        .set({
          activeRunMessageId: null,
          activeRunStartedAt: null,
          lastRunStatus: 'errored',
          lastRunViewed: 0,
        })
        .where(eq(chats.id, chatId))
        .execute();
    } catch {
      // Best-effort
    }

    try {
      await db
        .update(schedules)
        .set({
          lastRunAt: new Date(),
          lastRunStatus: 'error',
          lastRunError: errorMsg,
          lastRunChatId: chatId,
          updatedAt: new Date(),
        })
        .where(eq(schedules.id, schedule.id))
        .execute();
    } catch {
      // Best-effort
    }

    return { chatId, status: 'error', error: errorMsg };
  }
}
