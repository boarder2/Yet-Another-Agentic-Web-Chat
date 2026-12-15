import { NextRequest } from 'next/server';
import {
  getProposalView,
  MonitorValidationError,
  resolveProposal,
} from '@/lib/monitors/service';
import { monitorErrorResponse, readBody } from '@/lib/monitors/http';

export const runtime = 'nodejs';

type Context = { params: Promise<{ id: string; pid: string }> };

export async function GET(_req: NextRequest, { params }: Context) {
  try {
    const { id, pid } = await params;
    return Response.json(getProposalView(id, pid));
  } catch (error) {
    return monitorErrorResponse(error);
  }
}

/** `{ decision: 'accept' | 'decline' }`; accepting a stale proposal is a 409. */
export async function POST(req: NextRequest, { params }: Context) {
  try {
    const { id, pid } = await params;
    const { decision } = await readBody(req);
    if (decision !== 'accept' && decision !== 'decline')
      throw new MonitorValidationError(
        "decision must be 'accept' or 'decline'.",
      );
    resolveProposal(id, pid, decision);
    return Response.json(getProposalView(id, pid));
  } catch (error) {
    return monitorErrorResponse(error);
  }
}
