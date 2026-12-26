import type { NextRequest } from 'next/server';

export type AuthEvent =
  | 'sign-in'
  | 'sign-out'
  | 'password-set'
  | 'password-reset'
  | 'password-change'
  | 'password-off'
  | 'blocked';

type Outcome = 'ok' | 'failed' | 'refused';

const MAX_IP_LENGTH = 64;
const MAX_PATH_LENGTH = 200;

/** Printable ASCII only, so a value cannot forge a line or control a terminal. */
const quote = (value: string) =>
  JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** `fields` are written as they are: pass client-controlled values quoted. */
export function audit(
  request: NextRequest,
  event: AuthEvent,
  outcome: Outcome,
  fields: Record<string, string | boolean> = {},
) {
  try {
    // Next fills this from the socket when no proxy sent it. The end is kept
    // because proxies append: a client could otherwise push its address out.
    const ip = request.headers.get('x-forwarded-for') || 'unknown';
    const line = [
      '[auth]',
      new Date().toISOString(),
      event,
      outcome,
      ...Object.entries(fields).map(([key, value]) => `${key}=${value}`),
      `ip=${quote(ip.slice(-MAX_IP_LENGTH))}`,
    ].join(' ');
    if (outcome === 'ok') console.log(line);
    else console.warn(line);
  } catch {
    // Logging must not change the answer.
  }
}

/** Never the query: `/?q=` holds what the user searched for. */
export const auditBlocked = (request: NextRequest) =>
  audit(request, 'blocked', 'refused', {
    method: quote(request.method.slice(0, 16)),
    path: quote(request.nextUrl.pathname.slice(0, MAX_PATH_LENGTH)),
  });
