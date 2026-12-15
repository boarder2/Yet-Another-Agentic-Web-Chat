import { NextRequest } from 'next/server';
import {
  deleteMonitor,
  editMonitor,
  getMonitorView,
  MonitorValidationError,
} from '@/lib/monitors/service';
import {
  monitorErrorResponse,
  parseMonitorEdit,
  readBody,
} from '@/lib/monitors/http';

export const runtime = 'nodejs';

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Context) {
  try {
    return Response.json({ monitor: getMonitorView((await params).id) });
  } catch (error) {
    return monitorErrorResponse(error);
  }
}

/** A direct user edit; `expectedRevision` refuses it if the monitor moved on. */
export async function PATCH(req: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const body = await readBody(req);
    const { expectedRevision } = body;
    if (expectedRevision !== undefined && !Number.isInteger(expectedRevision))
      throw new MonitorValidationError('expectedRevision must be an integer.');
    editMonitor(id, parseMonitorEdit(body), expectedRevision as number);
    return Response.json({ monitor: getMonitorView(id) });
  } catch (error) {
    return monitorErrorResponse(error);
  }
}

export async function DELETE(_req: NextRequest, { params }: Context) {
  try {
    deleteMonitor((await params).id);
    return Response.json({ ok: true });
  } catch (error) {
    return monitorErrorResponse(error);
  }
}
