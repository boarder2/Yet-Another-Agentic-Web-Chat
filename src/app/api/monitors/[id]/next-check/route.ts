import { NextRequest } from 'next/server';
import { clearOneOffCheck, getMonitorView } from '@/lib/monitors/service';
import { monitorErrorResponse } from '@/lib/monitors/http';

export const runtime = 'nodejs';

// Cancel the pending one-off check, if any.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    clearOneOffCheck(id);
    return Response.json({ monitor: getMonitorView(id) });
  } catch (error) {
    return monitorErrorResponse(error);
  }
}
