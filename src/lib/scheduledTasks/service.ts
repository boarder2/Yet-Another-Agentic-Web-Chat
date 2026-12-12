/**
 * Write mechanics shared by the automation API routes and the
 * `manage_scheduled_tasks` agent tool, so apply-time behavior (provenance
 * unlinking, cascade deletes, reschedule gating) cannot drift between them.
 * Validation stays in validation.ts; callers own request/response shapes.
 */

import db from '@/lib/db';
import { chats, schedules, workflows } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import {
  registerSchedule,
  rescheduleSchedule,
  unregisterSchedule,
} from '@/lib/scheduledTasks/scheduler';
import type { ModelRef } from '@/lib/providers/resolveModels';

/** Insert a task's dedicated workflow + schedule as one pair and start its
 *  cron job. Ids are supplied so an approval proposal can name them up front. */
export async function createScheduledTask(input: {
  workflowId: string;
  scheduleId: string;
  name: string;
  prompt: string;
  cronExpression: string;
  timezone: string | null;
  chatModel: ModelRef;
  systemModel: ModelRef | null;
}): Promise<void> {
  const now = new Date();
  db.transaction((tx) => {
    tx.insert(workflows)
      .values({
        id: input.workflowId,
        name: input.name,
        description: null,
        icon: null,
        prompt: input.prompt,
        focusMode: 'webSearch',
        chatModel: input.chatModel,
        systemModel: input.systemModel,
        selectedSystemPromptIds: [],
        selectedMethodologyId: null,
        createdAt: now,
        updatedAt: now,
      })
      .execute();
    tx.insert(schedules)
      .values({
        id: input.scheduleId,
        workflowId: input.workflowId,
        label: input.name,
        inputValues: {},
        cronExpression: input.cronExpression,
        timezone: input.timezone,
        enabled: 1,
        disabledReason: null,
        createdAt: now,
        updatedAt: now,
      })
      .execute();
  });
  const inserted = await db.query.schedules.findFirst({
    where: eq(schedules.id, input.scheduleId),
  });
  if (inserted) registerSchedule(inserted);
}

/** Persist schedule row changes and restart the job when timing or the
 *  enabled flag is among them. */
export async function updateScheduleRow(
  scheduleId: string,
  updates: Record<string, unknown>,
): Promise<void> {
  await db
    .update(schedules)
    .set({ ...updates, updatedAt: new Date() })
    .where(eq(schedules.id, scheduleId))
    .execute();
  const updated = await db.query.schedules.findFirst({
    where: eq(schedules.id, scheduleId),
  });
  if (
    updated &&
    (updates.cronExpression !== undefined ||
      updates.timezone !== undefined ||
      updates.enabled !== undefined)
  ) {
    rescheduleSchedule(updated);
  }
}

/** Stop a schedule's job, drop its run-history links, and delete the row.
 *  Past run chats survive (Decision 19). */
export async function deleteSchedule(scheduleId: string): Promise<void> {
  unregisterSchedule(scheduleId);
  await db
    .update(chats)
    .set({ scheduleId: null })
    .where(eq(chats.scheduleId, scheduleId))
    .execute();
  await db.delete(schedules).where(eq(schedules.id, scheduleId)).execute();
}

/** Delete a workflow row, nulling the provenance link on chats that keep it. */
export async function deleteWorkflow(workflowId: string): Promise<void> {
  await db
    .update(chats)
    .set({ workflowId: null })
    .where(eq(chats.workflowId, workflowId))
    .execute();
  await db.delete(workflows).where(eq(workflows.id, workflowId)).execute();
}
