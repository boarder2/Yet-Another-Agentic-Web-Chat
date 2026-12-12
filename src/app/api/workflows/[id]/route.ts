import { NextRequest } from 'next/server';
import db from '@/lib/db';
import { schedules, workflows } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { unregisterSchedule } from '@/lib/scheduledTasks/scheduler';
import { deleteSchedule, deleteWorkflow } from '@/lib/scheduledTasks/service';
import {
  fillSetMissing,
  parseModelRef,
  promptTemplateErrors,
} from '@/lib/scheduledTasks/validation';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const workflow = await db.query.workflows.findFirst({
    where: eq(workflows.id, id),
  });
  if (!workflow) return Response.json({ error: 'Not found' }, { status: 404 });
  return Response.json(workflow);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = await req.json();

  const existing = await db.query.workflows.findFirst({
    where: eq(workflows.id, id),
  });
  if (!existing) return Response.json({ error: 'Not found' }, { status: 404 });

  if (body.chatModel !== undefined) {
    const chatModelParse = parseModelRef(body.chatModel);
    if (!chatModelParse.ok) {
      return Response.json({ error: chatModelParse.error }, { status: 400 });
    }
    body.chatModel = chatModelParse.value;
  }
  if (body.systemModel !== undefined && body.systemModel !== null) {
    const systemModelParse = parseModelRef(body.systemModel);
    if (!systemModelParse.ok) {
      return Response.json({ error: systemModelParse.error }, { status: 400 });
    }
    body.systemModel = systemModelParse.value;
  }

  if (body.prompt !== undefined) {
    const errors = promptTemplateErrors(body.prompt);
    if (errors.length > 0) {
      return Response.json(
        { error: 'Invalid prompt template', parseErrors: errors },
        { status: 400 },
      );
    }
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  const allowedFields = [
    'name',
    'description',
    'icon',
    'prompt',
    'focusMode',
    'chatModel',
    'systemModel',
    'selectedSystemPromptIds',
    'selectedMethodologyId',
  ];
  for (const field of allowedFields) {
    if (body[field] !== undefined) updates[field] = body[field];
  }

  await db.update(workflows).set(updates).where(eq(workflows.id, id)).execute();

  // Decision 18: a prompt edit that invalidates a child schedule's saved
  // fill-set auto-disables that schedule (never silently reconciled).
  if (body.prompt !== undefined) {
    const children = await db
      .select()
      .from(schedules)
      .where(eq(schedules.workflowId, id));
    for (const child of children) {
      const missing = fillSetMissing(body.prompt, child.inputValues ?? {});
      const shouldDisable = missing.length > 0;
      if (shouldDisable && child.enabled) {
        await db
          .update(schedules)
          .set({
            enabled: 0,
            disabledReason: `Auto-disabled: workflow edit left this schedule's fill-set invalid (${missing.join(', ')}).`,
            updatedAt: new Date(),
          })
          .where(eq(schedules.id, child.id))
          .execute();
        unregisterSchedule(child.id);
      }
    }
  }

  const updated = await db.query.workflows.findFirst({
    where: eq(workflows.id, id),
  });
  return Response.json(updated);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Cascade-delete schedules (Decision 19): stop each job and unlink its run
  // chats, then the workflow itself (chats carry no DB-level FK, so the
  // provenance link is nulled by hand and the chats survive).
  const children = await db
    .select({ id: schedules.id })
    .from(schedules)
    .where(eq(schedules.workflowId, id));
  for (const child of children) {
    await deleteSchedule(child.id);
  }
  await deleteWorkflow(id);

  return Response.json({
    success: true,
    deletedSchedules: children.length,
  });
}
