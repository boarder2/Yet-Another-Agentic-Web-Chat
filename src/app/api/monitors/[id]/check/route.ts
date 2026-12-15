import { NextRequest } from 'next/server';
import { startMonitorCheck } from '@/lib/monitors/runner';
import { monitorErrorResponse } from '@/lib/monitors/http';

export const runtime = 'nodejs';

// Check now: starts a check without waiting for it (409 while one runs or the
// monitor is not active).
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    return Response.json(startMonitorCheck((await params).id, 'manual'));
  } catch (error) {
    return monitorErrorResponse(error);
  }
}
