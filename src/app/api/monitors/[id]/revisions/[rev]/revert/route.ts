import { NextRequest } from 'next/server';
import {
  getMonitorView,
  MonitorValidationError,
  revertRevision,
} from '@/lib/monitors/service';
import { monitorErrorResponse } from '@/lib/monitors/http';

export const runtime = 'nodejs';

// Undo: restores the settings before revision `rev`, which must be the latest.
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; rev: string }> },
) {
  try {
    const { id, rev } = await params;
    const revision = Number(rev);
    if (!Number.isInteger(revision))
      throw new MonitorValidationError('Invalid revision.');
    revertRevision(id, revision);
    return Response.json({ monitor: getMonitorView(id) });
  } catch (error) {
    return monitorErrorResponse(error);
  }
}
