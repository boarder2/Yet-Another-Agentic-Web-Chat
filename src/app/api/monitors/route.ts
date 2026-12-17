import { NextRequest } from 'next/server';
import { getRequestClock } from '@/lib/clock';
import { getWorkspace } from '@/lib/workspaces/service';
import {
  createMonitor,
  getMonitorView,
  listMonitors,
  MonitorValidationError,
} from '@/lib/monitors/service';
import { startMonitorCheck } from '@/lib/monitors/runner';
import {
  monitorErrorResponse,
  parseMonitorEdit,
  readBody,
} from '@/lib/monitors/http';

export const runtime = 'nodejs';

export async function GET() {
  try {
    return Response.json({ monitors: listMonitors() });
  } catch (error) {
    return monitorErrorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await readBody(req);
    const {
      title,
      prompt,
      cronExpression,
      timezone,
      oneOffChecks,
      chatModel,
      systemModel,
    } = parseMonitorEdit(body);
    if (
      title === undefined ||
      prompt === undefined ||
      cronExpression === undefined ||
      !chatModel
    ) {
      throw new MonitorValidationError(
        'title, prompt, cron, and chatModel are required.',
      );
    }
    const workspaceId = body.workspaceId ?? null;
    if (
      workspaceId !== null &&
      (typeof workspaceId !== 'string' || !(await getWorkspace(workspaceId)))
    ) {
      throw new MonitorValidationError('Workspace not found.');
    }

    const monitor = createMonitor({
      title,
      prompt,
      cronExpression,
      timezone: timezone ?? getRequestClock(req).timeZone,
      oneOffChecks,
      chatModel,
      systemModel: systemModel ?? null,
      workspaceId,
    });
    const check =
      body.runFirstCheck === false
        ? null
        : startMonitorCheck(monitor.id, 'create');
    return Response.json(
      { monitor: getMonitorView(monitor.id), check },
      { status: 201 },
    );
  } catch (error) {
    return monitorErrorResponse(error);
  }
}
