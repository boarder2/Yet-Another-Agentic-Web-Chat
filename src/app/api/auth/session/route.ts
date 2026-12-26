import type { NextRequest } from 'next/server';
import { route } from '@/lib/api/route';
import { login, logout, readBody, sessionStatus } from '@/lib/auth/server';

export const GET = route(
  'Failed to read the session',
  async (request: NextRequest) =>
    Response.json(sessionStatus(request), {
      headers: { 'Cache-Control': 'no-store' },
    }),
);

export const POST = route('Failed to sign in', async (request: NextRequest) =>
  login(request, await readBody(request)),
);

export const DELETE = route(
  'Failed to sign out',
  async (request: NextRequest) => logout(request),
);
