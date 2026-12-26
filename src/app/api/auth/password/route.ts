import type { NextRequest } from 'next/server';
import { route } from '@/lib/api/route';
import { auditBlocked } from '@/lib/auth/audit';
import { authRequired } from '@/lib/auth/gate';
import {
  changePassword,
  isAuthenticated,
  readBody,
  removePassword,
  setPassword,
} from '@/lib/auth/server';

export const POST = route(
  'Failed to set the password',
  async (request: NextRequest) => setPassword(request, await readBody(request)),
);

// The gate lets this path through for POST, so these check the session here.
const withSession =
  (
    handler: (
      request: NextRequest,
      body: Record<string, unknown>,
    ) => Promise<Response>,
  ) =>
  async (request: NextRequest) => {
    if (isAuthenticated(request)) {
      return handler(request, await readBody(request));
    }
    auditBlocked(request);
    return authRequired();
  };

export const PATCH = route(
  'Failed to change the password',
  withSession(changePassword),
);

export const DELETE = route(
  'Failed to remove the password',
  withSession(removePassword),
);
