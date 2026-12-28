/**
 * Headless runner for a schedule (one-shot report in run history).
 *
 * Event folding and answer persistence are shared with other headless runs
 * (`runHeadlessTurn`); subagent output is therefore incomplete when a schedule
 * triggers deep_research. Memory extraction is NOT run for scheduled runs to
 * keep them deterministic.
 *
 * Config + prompt substitution are shared with the manual run path via
 * resolveWorkflowRun (§7.3); only this execution surface (headless persist vs
 * interactive stream) differs.
 */

import crypto from 'crypto';
import db from '@/lib/db';
import { schedules, workflows } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { resolveChatAndEmbedding } from '@/lib/providers/resolveModels';
import {
  getPersonaInstructionsOnly,
  getMethodologyInstructions,
} from '@/lib/utils/prompts';
import { resolveWorkflowRun } from '@/lib/workflows/resolveWorkflowRun';
import { clockInZone } from '@/lib/clock';
import { createAgentRunConfig } from '@/lib/search/agentRunConfig';
import {
  closeHeadlessChat,
  openHeadlessChat,
  persistHeadlessFailure,
  runHeadlessTurn,
  titleTimestamp,
} from '@/lib/runs/headlessRun';
import {
  mapScheduledRunFinished,
  recordNotification,
} from '@/lib/notifications/store';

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

    await openHeadlessChat({
      chat: {
        id: chatId,
        title: `${schedule.label} — ${titleTimestamp()}`,
        focusMode: run.focusMode,
        isPrivate: 0,
        scheduleId: schedule.id,
        lastRunViewed: 0,
      },
      query: composedQuery,
      userMessageId,
      aiMessageId,
    });
    assistantRowReady = true;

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
    await runHeadlessTurn({
      dependencies: { chatLlm, systemLlm, embeddings: embedding },
      run: runConfig,
      query: composedQuery,
    });

    // Mirror runHost's terminate: stamp the chat-level run state so the run
    // shows up as an ordinary unread run in History (headless, so never viewed).
    await closeHeadlessChat(chatId, {
      lastRunStatus: 'completed',
      lastRunViewed: 0,
    });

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

    recordNotification(
      mapScheduledRunFinished({
        scheduleLabel: schedule.label,
        status: 'success',
        chatId,
      }),
    );

    return { chatId, status: 'success' };
  } catch (err) {
    const errorMsg =
      err instanceof Error ? err.message : 'Unknown error during scheduled run';

    try {
      await persistHeadlessFailure({
        chatId,
        aiMessageId,
        assistantRowReady,
        content: `**Scheduled run failed:** ${errorMsg}`,
      });
    } catch {
      // Best-effort
    }

    try {
      await closeHeadlessChat(chatId, {
        lastRunStatus: 'errored',
        lastRunViewed: 0,
      });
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

    recordNotification(
      mapScheduledRunFinished({
        scheduleLabel: schedule.label,
        status: 'error',
        // The chat row only exists once `openHeadlessChat` succeeded (which is
        // what `assistantRowReady` tracks). A pre-chat failure has no chat to
        // link; a null chatId falls back to /automations, where the error shows.
        chatId: assistantRowReady ? chatId : null,
      }),
    );

    return { chatId, status: 'error', error: errorMsg };
  }
}
