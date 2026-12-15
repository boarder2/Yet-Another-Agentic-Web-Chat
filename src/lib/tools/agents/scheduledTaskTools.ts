import { z } from 'zod';
import { ToolMessage } from '@langchain/core/messages';
import { Command, interrupt } from '@langchain/langgraph';
import { createHash } from 'crypto';
import { eq } from 'drizzle-orm';
import db from '@/lib/db';
import { chats, schedules, workflows } from '@/lib/db/schema';
import { defineTool } from '@/lib/tools/defineTool';
import { describeCronExpression } from '@/lib/scheduledTasks/presets';
import {
  fillSetMissing,
  isCronExpressionValid,
  isTimezoneValid,
  promptTemplateErrors,
} from '@/lib/scheduledTasks/validation';
import {
  createScheduledTask,
  deleteSchedule,
  deleteWorkflow,
  updateScheduleRow,
} from '@/lib/scheduledTasks/service';
import { startScheduleRun } from '@/lib/scheduledTasks/runner';
import { decodeAgentRunConfig } from '@/lib/search/agentRunConfig';
import type { ModelRef } from '@/lib/providers/resolveModels';

type ScheduleRow = typeof schedules.$inferSelect;
type WorkflowRow = typeof workflows.$inferSelect;

const ManageScheduledTasksSchema = z.object({
  action: z
    .enum(['list', 'create', 'update', 'delete', 'run_now'])
    .describe(
      'The operation: "list" existing scheduled tasks (no approval), or a mutating ' +
        'operation ("create", "update", "delete", "run_now") that requires user approval.',
    ),
  name: z
    .string()
    .optional()
    .describe(
      'Task name. Required for "create". For "update", renames the task.',
    ),
  prompt: z
    .string()
    .optional()
    .describe(
      'The full task prompt the agent runs on schedule. Required for "create". ' +
        'For "update", replaces the prompt.',
    ),
  cron: z
    .string()
    .optional()
    .describe(
      'Five-field cron expression, e.g. "0 9 * * 1-5" for weekdays at 09:00. ' +
        'Required for "create". For "update", reschedules the task.',
    ),
  timezone: z
    .string()
    .optional()
    .describe(
      'IANA timezone for the cron schedule, e.g. "Europe/Berlin". Defaults to ' +
        "the user's current timezone.",
    ),
  scheduleId: z
    .string()
    .optional()
    .describe(
      'The schedule id from "list". Required for "update", "delete", and "run_now".',
    ),
  enabled: z
    .boolean()
    .optional()
    .describe('For "update" only: enable or disable the schedule.'),
});

/** Fingerprint of the mutable state an approval's apply touches, for the
 *  stale-discriminator guard: the schedule row and its workflow's prompt.
 *  Exported so the run host's resume-time staleness check can recompute it. */
export function stateFingerprint(
  schedule: ScheduleRow,
  workflowPrompt: string,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        cron: schedule.cronExpression,
        timezone: schedule.timezone,
        enabled: schedule.enabled,
        label: schedule.label,
        inputValues: schedule.inputValues,
        workflowPrompt,
      }),
    )
    .digest('hex');
}

/** The launching chat's persisted model refs — what new workflows inherit. */
async function resolveChatModelRefs(
  chatId: string | undefined,
): Promise<{ chatModel: ModelRef; systemModel: ModelRef | null } | null> {
  if (!chatId) return null;
  const chat = await db.query.chats.findFirst({
    where: eq(chats.id, chatId),
  });
  if (!chat?.activeRunConfigSnapshot) return null;
  try {
    const config = decodeAgentRunConfig(chat.activeRunConfigSnapshot);
    return {
      chatModel: config.chatModelRef,
      systemModel: config.systemModelRef,
    };
  } catch {
    return null;
  }
}

export const manageScheduledTasksTool = defineTool(
  async (input: z.infer<typeof ManageScheduledTasksSchema>, runtime) => {
    const { interactiveSession, emitter, clock, chatId } = runtime.context;
    const toolCallId = runtime.toolCallId;

    const reply = (content: string) =>
      new Command({
        update: {
          messages: [new ToolMessage({ content, tool_call_id: toolCallId })],
        },
      });

    const { action } = input;

    // Every action — including the read-only list — needs an interactive
    // session: the toolset getters also inject this into panel executors and
    // headless scheduled runs, which must not read or mutate the task list.
    if (!interactiveSession || !emitter) {
      return reply(
        'Managing scheduled tasks requires an interactive session. It is unavailable in subagents, panels, and scheduled runs.',
      );
    }

    if (action === 'list') {
      const [scheduleRows, workflowRows] = await Promise.all([
        db.query.schedules.findMany(),
        db.query.workflows.findMany(),
      ]);
      const workflowById = new Map(workflowRows.map((w) => [w.id, w]));
      const tasks = scheduleRows.map((s) => {
        const workflow = workflowById.get(s.workflowId);
        return {
          id: s.id,
          workflowId: s.workflowId,
          name: workflow?.name ?? null,
          prompt: workflow?.prompt ?? null,
          cronExpression: s.cronExpression,
          timezone: s.timezone,
          enabled: s.enabled === 1,
          disabledReason: s.disabledReason,
          lastRunStatus: s.lastRunStatus,
          lastRunAt: s.lastRunAt?.toISOString() ?? null,
          lastRunError: s.lastRunError,
        };
      });
      return reply(
        tasks.length === 0
          ? 'No scheduled tasks exist yet.'
          : JSON.stringify(tasks, null, 2),
      );
    }

    // Load the target rows for every mutation except create.
    let schedule: ScheduleRow | undefined;
    let workflow: WorkflowRow | undefined;
    if (action !== 'create') {
      if (!input.scheduleId) {
        return reply(
          'Error: scheduleId is required for this action. Use action "list" to find it.',
        );
      }
      schedule = await db.query.schedules.findFirst({
        where: eq(schedules.id, input.scheduleId),
      });
      if (!schedule) {
        return reply(
          `Error: no scheduled task with id "${input.scheduleId}". Use action "list" to see existing tasks.`,
        );
      }
      workflow = await db.query.workflows.findFirst({
        where: eq(workflows.id, schedule.workflowId),
      });
      if (!workflow) {
        return reply(
          `Error: the workflow behind scheduled task "${input.scheduleId}" is missing; it cannot be modified.`,
        );
      }
      if (action === 'run_now' && schedule.enabled !== 1) {
        return reply(
          `Error: scheduled task "${schedule.label}" is disabled. Enable it (action "update" with enabled: true) before running it now.`,
        );
      }
    }

    // Merge the proposal over the current state, validating as we go. Errors
    // are returned as tool results so the model can fix them and retry.
    const name =
      action === 'create'
        ? (input.name ?? '').trim()
        : input.name?.trim() || schedule!.label;
    const prompt =
      action === 'create'
        ? (input.prompt ?? '')
        : (input.prompt ?? workflow!.prompt);
    const cron =
      action === 'create'
        ? (input.cron ?? '').trim()
        : input.cron?.trim() || schedule!.cronExpression;
    // On update an omitted timezone keeps the stored value (null = server
    // default); the run clock's zone is only the create default.
    const timezone =
      action === 'create'
        ? (input.timezone ?? clock.timeZone)
        : (input.timezone ?? schedule!.timezone);
    const enabled =
      action === 'create' ? true : (input.enabled ?? schedule!.enabled === 1);

    if (action === 'create' && (!name || !input.prompt || !input.cron)) {
      return reply('Error: name, prompt, and cron are required for create.');
    }
    if (!name) {
      return reply('Error: the task name must not be empty.');
    }
    if (!isCronExpressionValid(cron)) {
      return reply(
        `Error: "${cron}" is not a valid five-field cron expression (minute hour day-of-month month day-of-week). Fix it and try again.`,
      );
    }
    if (timezone && !isTimezoneValid(timezone)) {
      return reply(`Error: "${timezone}" is not a valid IANA timezone.`);
    }
    const templateErrors = promptTemplateErrors(prompt);
    if (templateErrors.length > 0) {
      return reply(
        `Error: the prompt template is invalid: ${templateErrors
          .map((e) => e.message)
          .join('; ')}`,
      );
    }
    if (
      enabled &&
      fillSetMissing(prompt, schedule?.inputValues ?? {}).length > 0
    ) {
      return reply(
        "Error: the schedule's stored input values no longer satisfy the prompt template.",
      );
    }

    // Model refs: inherited from the launching chat on create, otherwise the
    // workflow's existing refs (shown in the approval, never edited here).
    let chatModel: ModelRef;
    let systemModel: ModelRef | null;
    if (action === 'create') {
      const refs = await resolveChatModelRefs(chatId);
      if (!refs) {
        return reply(
          "Error: could not determine this chat's models to run the scheduled task with. Ask the user to create the task from the Automations page instead.",
        );
      }
      chatModel = refs.chatModel;
      systemModel = refs.systemModel;
    } else {
      chatModel = workflow!.chatModel;
      systemModel = workflow!.systemModel;
    }

    const workflowId =
      action === 'create' ? crypto.randomUUID() : schedule!.workflowId;
    const scheduleId = action === 'create' ? crypto.randomUUID() : schedule!.id;

    // Stale-state snapshot for resume validation (mirrors edit_skill).
    const snapshot = {
      scheduleExists: !!schedule,
      fingerprint:
        schedule && workflow
          ? stateFingerprint(schedule, workflow.prompt)
          : null,
    };

    const response: unknown = interrupt({
      kind: 'schedule_change',
      toolCallId,
      // Correlation key popped by the run host to close this tool's widget;
      // must match what the stream driver pushed at tool start.
      markupKey: input.scheduleId || input.name,
      payload: {
        action,
        scheduleId,
        workflowId,
        name,
        prompt,
        cron,
        timezone,
        scheduleSummary: describeCronExpression(cron),
        chatModel,
        systemModel,
        enabled,
        createdAt: Date.now(),
      },
      snapshot,
    });

    if (response && (response as Record<string, unknown>).__cancelled) {
      return reply('Scheduled task change cancelled by user.');
    }

    if (response && (response as Record<string, unknown>).__stale) {
      const reason = (response as { reason?: string }).reason;
      return reply(
        `${reason ?? 'The scheduled task changed since this change was proposed.'} Re-read it with action "list" and propose the change again.`,
      );
    }

    const result = response as {
      decision: 'accept' | 'reject';
      freeformText?: string;
    };
    if (result.decision === 'reject') {
      const reason = result.freeformText ? `: ${result.freeformText}` : '';
      return reply(`Scheduled task change rejected${reason}.`);
    }

    try {
      if (action === 'create') {
        await createScheduledTask({
          workflowId,
          scheduleId,
          name,
          prompt,
          cronExpression: cron,
          timezone,
          chatModel,
          systemModel,
        });
        return reply(
          `Scheduled task "${name}" created (${cron}${timezone ? ` ${timezone}` : ''}, user approval granted).`,
        );
      }

      if (action === 'update') {
        if (name !== schedule!.label || prompt !== workflow!.prompt) {
          await db
            .update(workflows)
            .set({
              name: name !== schedule!.label ? name : undefined,
              prompt: prompt !== workflow!.prompt ? prompt : undefined,
              updatedAt: new Date(),
            })
            .where(eq(workflows.id, schedule!.workflowId))
            .execute();
        }
        const scheduleUpdates: Record<string, unknown> = {};
        // Keep the schedule label in sync so the Scheduled Tasks page and
        // run-chat titles don't show a stale name.
        if (name !== schedule!.label) scheduleUpdates.label = name;
        if (cron !== schedule!.cronExpression)
          scheduleUpdates.cronExpression = cron;
        if (timezone !== schedule!.timezone)
          scheduleUpdates.timezone = timezone;
        if (enabled !== (schedule!.enabled === 1)) {
          scheduleUpdates.enabled = enabled ? 1 : 0;
          // Re-enabling clears a prior auto-disable, as the PATCH route does.
          if (enabled) scheduleUpdates.disabledReason = null;
        }
        await updateScheduleRow(schedule!.id, scheduleUpdates);
        return reply(`Scheduled task "${name}" updated successfully.`);
      }

      if (action === 'delete') {
        await deleteSchedule(schedule!.id);
        // Delete the workflow only when no other schedule references it.
        const remaining = await db.query.schedules.findMany({
          where: eq(schedules.workflowId, schedule!.workflowId),
        });
        if (remaining.length === 0) {
          await deleteWorkflow(schedule!.workflowId);
        }
        return reply(`Scheduled task "${name}" deleted successfully.`);
      }

      // run_now: fire-and-forget; the run chat fills in as it completes.
      const started = await startScheduleRun(schedule!.id);
      if ('error' in started) {
        return reply(`Scheduled task "${name}" run failed: ${started.error}`);
      }
      return reply(
        `Scheduled task "${name}" started a run (run chat: ${started.chatId}). It runs headlessly in the background and appears in History when it finishes.`,
      );
    } catch (err) {
      console.error('[scheduledTaskTools] Error applying change:', err);
      return reply(
        `Error applying scheduled task change: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  },
  {
    name: 'manage_scheduled_tasks',
    description:
      'Manage scheduled tasks (cron-scheduled agentic runs). Actions: "list" (read-only), ' +
      '"create", "update", "delete", "run_now" (each requires explicit user approval before it applies). ' +
      'Usage rules: always call "list" first to see existing tasks and get schedule ids before ' +
      '"update"/"delete"/"run_now"; confirm the user\'s intent before proposing a change; for "create", ' +
      'write the five-field cron expression yourself (minute hour day-of-month month day-of-week, ' +
      'e.g. "0 9 * * 1-5" for weekdays at 09:00) based on the user\'s stated schedule; pass the ' +
      "timezone explicitly (create defaults to the user's current timezone); " +
      "the new task inherits this chat's models and runs headlessly with web search.",
    schema: ManageScheduledTasksSchema,
  },
);
