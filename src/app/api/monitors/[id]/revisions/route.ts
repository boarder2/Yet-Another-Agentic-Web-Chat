import { NextRequest } from 'next/server';
import { listRevisions } from '@/lib/monitors/service';
import { monitorErrorResponse } from '@/lib/monitors/http';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    return Response.json({ revisions: listRevisions((await params).id) });
  } catch (error) {
    return monitorErrorResponse(error);
  }
}
