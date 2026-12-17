/** Request parsing and error responses shared by the `/api/monitors` routes. */

import { parseModelRef } from '@/lib/scheduledTasks/validation';
import {
  MonitorConflictError,
  MonitorNotFoundError,
  MonitorValidationError,
  type MonitorEdit,
} from './service';
import { MonitorCheckUnavailableError } from './runner';

const STATUSES = ['active', 'paused', 'completed'] as const;

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new MonitorValidationError('Request body must be a JSON object.');
  return body as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string) {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string')
    throw new MonitorValidationError(`${key} must be a string.`);
  return value;
}

function model(value: unknown) {
  const parsed = parseModelRef(value);
  if (!parsed.ok) throw new MonitorValidationError(parsed.error);
  return parsed.value;
}

/** The monitor fields a create or edit body sets; absent fields stay unset. */
export function parseMonitorEdit(body: Record<string, unknown>): MonitorEdit {
  const status = body.status;
  if (
    status !== undefined &&
    !STATUSES.includes(status as (typeof STATUSES)[number])
  )
    throw new MonitorValidationError(`Invalid status: ${String(status)}`);
  const { oneOffChecks } = body;
  if (oneOffChecks !== undefined && typeof oneOffChecks !== 'boolean')
    throw new MonitorValidationError('oneOffChecks must be a boolean.');
  const edit: MonitorEdit = {
    title: optionalString(body, 'title'),
    prompt: optionalString(body, 'prompt'),
    cronExpression: optionalString(body, 'cron')?.trim(),
    timezone: optionalString(body, 'timezone')?.trim(),
    status: status as MonitorEdit['status'],
    oneOffChecks,
    chatModel: body.chatModel === undefined ? undefined : model(body.chatModel),
    systemModel:
      body.systemModel === undefined || body.systemModel === null
        ? (body.systemModel as null | undefined)
        : model(body.systemModel),
  };
  return Object.fromEntries(
    Object.entries(edit).filter(([, value]) => value !== undefined),
  );
}

/** The `/api/monitors` response for a failed request. */
export function monitorErrorResponse(error: unknown): Response {
  const status =
    error instanceof MonitorNotFoundError
      ? 404
      : error instanceof MonitorValidationError
        ? 400
        : error instanceof MonitorConflictError ||
            error instanceof MonitorCheckUnavailableError
          ? 409
          : 500;
  if (status === 500) {
    console.error('[/api/monitors] request failed:', error);
    return Response.json({ error: 'Internal server error' }, { status });
  }
  return Response.json({ error: (error as Error).message }, { status });
}
