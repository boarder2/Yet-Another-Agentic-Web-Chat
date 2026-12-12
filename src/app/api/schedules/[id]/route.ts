import { NextRequest } from 'next/server';
import db from '@/lib/db';
import { schedules, workflows } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import {
  fillSetMissing,
  isCronExpressionValid,
  isTimezoneValid,
} from '@/lib/scheduledTasks/validation';
import {
  deleteSchedule,
  updateScheduleRow,
} from '@/lib/scheduledTasks/service';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const schedule = await db.query.schedules.findFirst({
    where: eq(schedules.id, id),
  });
  if (!schedule) return Response.json({ error: 'Not found' }, { status: 404 });
  return Response.json(schedule);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = await req.json();

  const existing = await db.query.schedules.findFirst({
    where: eq(schedules.id, id),
  });
  if (!existing) return Response.json({ error: 'Not found' }, { status: 404 });

  if (body.cronExpression && !isCronExpressionValid(body.cronExpression)) {
    return Response.json({ error: 'Invalid cron expression' }, { status: 400 });
  }
  if (body.timezone && !isTimezoneValid(body.timezone)) {
    return Response.json({ error: 'Invalid timezone' }, { status: 400 });
  }

  // Re-validate the fill-set (whichever is in play after this edit) against the
  // workflow's current params (Decision 7).
  if (body.inputValues !== undefined || body.enabled) {
    const workflow = await db.query.workflows.findFirst({
      where: eq(workflows.id, existing.workflowId),
    });
    if (workflow) {
      const values = (body.inputValues ?? existing.inputValues ?? {}) as Record<
        string,
        string | string[]
      >;
      const missing = fillSetMissing(workflow.prompt, values);
      if (missing.length > 0) {
        return Response.json(
          { error: 'Incomplete fill-set', missing },
          { status: 400 },
        );
      }
    }
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  const allowedFields = [
    'label',
    'inputValues',
    'cronExpression',
    'timezone',
    'enabled',
    'retentionMode',
    'retentionValue',
  ];
  for (const field of allowedFields) {
    if (body[field] !== undefined) {
      updates[field] =
        field === 'enabled' ? (body[field] ? 1 : 0) : body[field];
    }
  }
  // Re-enabling (or editing a re-validated schedule) clears the auto-disable flag.
  if (body.enabled) updates.disabledReason = null;
  if ('retentionMode' in body && body.retentionMode === null) {
    updates.retentionMode = null;
    updates.retentionValue = null;
  }

  await updateScheduleRow(id, updates);

  const updated = await db.query.schedules.findFirst({
    where: eq(schedules.id, id),
  });

  return Response.json(updated);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  await deleteSchedule(id);
  return Response.json({ success: true });
}
