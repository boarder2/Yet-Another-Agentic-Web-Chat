import 'server-only';

import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { badRequest, conflict, HttpError } from '@/lib/api/route';
import { getEncryptionPassphrase } from '@/lib/config';
import db from '@/lib/db';
import { credentials } from '@/lib/db/schema';
import { deriveKey, isEncryptionConfigured } from '@/lib/encryption';
import { audit, type AuthEvent } from './audit';
import { hashPassword, secretsMatch, verifyPassword } from './password';
import {
  clearedSessionCookies,
  isHttps,
  isSessionTokenValid,
  sessionCookie,
  sessionCookieNames,
} from './session';
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  type SessionStatus,
} from './shared';
import { authThrottles } from './throttle';

// Deliberately outside src/lib/credentials.ts: that reads an undecryptable value
// as unset, which here would open the app after a passphrase change.
const PASSWORD_KEY = 'auth.password';

/** The stored hash, or undefined when no password is set. An empty row is set. */
const readPasswordHash = () =>
  db
    .select({ value: credentials.value })
    .from(credentials)
    .where(eq(credentials.key, PASSWORD_KEY))
    .get()?.value;

// Covers the stored hash, so changing either secret ends every session.
const sessionKey = (stored: string) => deriveKey(`session:${stored}`);

function hasSession(request: NextRequest, stored: string): boolean {
  if (!isEncryptionConfigured()) return false;
  const key = sessionKey(stored);
  return Object.values(sessionCookieNames(key)).some((name) =>
    isSessionTokenValid(request.cookies.get(name)?.value, key),
  );
}

/** Throws when the answer cannot be read; callers must refuse access then. */
export function isAuthenticated(request: NextRequest): boolean {
  const stored = readPasswordHash();
  return stored === undefined || hasSession(request, stored);
}

export function sessionStatus(request: NextRequest): SessionStatus {
  const stored = readPasswordHash();
  return {
    passwordSet: stored !== undefined,
    authenticated: stored === undefined || hasSession(request, stored),
    encryptionConfigured: isEncryptionConfigured(),
  };
}

export async function readBody(
  request: NextRequest,
): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') throw badRequest('Invalid JSON body');
  return body;
}

function requireSecret(value: unknown, name: string): string {
  if (typeof value !== 'string') throw badRequest(`${name} is required`);
  return value;
}

function requireNewPassword(value: unknown): string {
  const password = requireSecret(value, 'password');
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    throw badRequest(
      `The password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters long`,
    );
  }
  return password;
}

function requirePassphrase(): string {
  const passphrase = getEncryptionPassphrase();
  if (!passphrase) {
    throw new HttpError(
      503,
      'No encryption passphrase is configured on the server',
    );
  }
  return passphrase;
}

function requirePasswordHash(): string {
  const stored = readPasswordHash();
  if (stored === undefined) throw conflict('No password is set');
  return stored;
}

/** Runs a throttled check; returns the refusal, or null when it passed. */
async function refuseUnless(
  request: NextRequest,
  event: AuthEvent,
  secret: 'password' | 'passphrase',
  check: () => boolean | Promise<boolean>,
  wrongStatus: number,
): Promise<Response | null> {
  const throttle = authThrottles()[secret];
  const retryAfter = throttle.reserve();
  if (retryAfter) {
    if (throttle.isNewLockout()) {
      audit(request, event, 'refused', { reason: 'too-many-attempts' });
    }
    return Response.json(
      { error: `Too many attempts. Try again in ${retryAfter} seconds.` },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }
  if (!(await check())) {
    audit(request, event, 'failed', { reason: `wrong-${secret}` });
    throw new HttpError(wrongStatus, `Wrong ${secret}`);
  }
  throttle.reset();
  return null;
}

const refuseUnlessPassword = (
  request: NextRequest,
  event: AuthEvent,
  password: string,
  stored: string,
  wrongStatus: number,
) =>
  refuseUnless(
    request,
    event,
    'password',
    () => verifyPassword(password, stored),
    wrongStatus,
  );

function noContent(cookies: string[]): Response {
  const headers = new Headers();
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 204, headers });
}

const newSessionCookie = (
  request: NextRequest,
  stored: string,
  body: Record<string, unknown>,
) =>
  sessionCookie(sessionKey(stored), {
    https: isHttps(request),
    embedded: body.embedded === true,
  });

/** Empty without a passphrase: the cookie's name cannot be derived, nor is it valid. */
const endedSessionCookies = (stored: string) =>
  isEncryptionConfigured() ? clearedSessionCookies(sessionKey(stored)) : [];

export async function login(
  request: NextRequest,
  body: Record<string, unknown>,
): Promise<Response> {
  const password = requireSecret(body.password, 'password');
  const stored = requirePasswordHash();
  requirePassphrase();
  const refused = await refuseUnlessPassword(
    request,
    'sign-in',
    password,
    stored,
    401,
  );
  if (refused) return refused;

  const cookie = newSessionCookie(request, stored, body);
  audit(request, 'sign-in', 'ok', { sidebar: body.embedded === true });
  return noContent([cookie]);
}

export function logout(request: NextRequest): Response {
  const stored = readPasswordHash();
  if (stored === undefined) return noContent([]);
  // Anyone may call this; only ending a real session is worth a line.
  if (hasSession(request, stored)) audit(request, 'sign-out', 'ok');
  return noContent(endedSessionCookies(stored));
}

/** Only names the event. An unreadable password counts as set, as in the gate. */
function setOrReset(): AuthEvent {
  try {
    return readPasswordHash() === undefined ? 'password-set' : 'password-reset';
  } catch {
    return 'password-reset';
  }
}

/** First-time set and reset alike: the passphrase proves the operator. */
export async function setPassword(
  request: NextRequest,
  body: Record<string, unknown>,
): Promise<Response> {
  const passphrase = requirePassphrase();
  const given = requireSecret(body.passphrase, 'passphrase');
  const password = requireNewPassword(body.password);
  const refused = await refuseUnless(
    request,
    setOrReset(),
    'passphrase',
    () => secretsMatch(given, passphrase),
    403,
  );
  if (refused) return refused;

  const value = await hashPassword(password);
  const updatedAt = new Date();
  const event = setOrReset();
  db.insert(credentials)
    .values({ key: PASSWORD_KEY, value, updatedAt })
    .onConflictDoUpdate({ target: credentials.key, set: { value, updatedAt } })
    .run();
  audit(request, event, 'ok');
  authThrottles().password.reset();
  return noContent([newSessionCookie(request, value, body)]);
}

// Verifying takes a while; a write must not undo a reset that landed meanwhile.
const rowHolding = (stored: string) =>
  and(eq(credentials.key, PASSWORD_KEY), eq(credentials.value, stored));

function requireChanged({ changes }: { changes: number }) {
  if (!changes) throw conflict('The password was changed elsewhere');
}

export async function changePassword(
  request: NextRequest,
  body: Record<string, unknown>,
): Promise<Response> {
  const current = requireSecret(body.currentPassword, 'currentPassword');
  const password = requireNewPassword(body.password);
  const stored = requirePasswordHash();
  requirePassphrase();
  const refused = await refuseUnlessPassword(
    request,
    'password-change',
    current,
    stored,
    403,
  );
  if (refused) return refused;

  const value = await hashPassword(password);
  requireChanged(
    db
      .update(credentials)
      .set({ value, updatedAt: new Date() })
      .where(rowHolding(stored))
      .run(),
  );
  audit(request, 'password-change', 'ok');
  return noContent([
    ...endedSessionCookies(stored),
    newSessionCookie(request, value, body),
  ]);
}

export async function removePassword(
  request: NextRequest,
  body: Record<string, unknown>,
): Promise<Response> {
  const current = requireSecret(body.currentPassword, 'currentPassword');
  const stored = requirePasswordHash();
  const refused = await refuseUnlessPassword(
    request,
    'password-off',
    current,
    stored,
    403,
  );
  if (refused) return refused;

  requireChanged(db.delete(credentials).where(rowHolding(stored)).run());
  audit(request, 'password-off', 'ok');
  return noContent(endedSessionCookies(stored));
}
