import {
  CURRENT_DATE_HEADER,
  TIMEZONE_HEADER,
  localClock,
  localIsoString,
} from '@/lib/clock';
import { AUTH_REQUIRED_HEADER } from '@/lib/auth/shared';

/** The password gate turned a request away; the sign-in modal listens. */
export const AUTH_REQUIRED_EVENT = 'yaawc:auth-required';
/** The session is known to be good; held requests go out again. */
export const SIGNED_IN_EVENT = 'yaawc:signed-in';
/** The user signed out on purpose, without leaving the page. */
export const SIGNED_OUT_EVENT = 'yaawc:signed-out';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const signedIn = (signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    window.addEventListener(SIGNED_IN_EVENT, () => resolve(), {
      once: true,
      signal: signal ?? undefined,
    });
    signal?.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    });
  });

/**
 * `fetch` carrying the browser's clock, so the server can tell an LLM the
 * user's date. Use it (or `apiFetch`, built on it) for any request that can
 * reach an LLM; headers the caller sets win, so tests can pin the clock.
 *
 * A request the password gate refuses never reached its route, so it is held
 * until the user signs in and then sent again.
 */
export async function clientFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  for (;;) {
    // Per send: a held request may go out days later.
    const headers = new Headers(init?.headers);
    const clock = localClock();
    if (!headers.has(CURRENT_DATE_HEADER)) {
      headers.set(CURRENT_DATE_HEADER, localIsoString(clock));
    }
    if (!headers.has(TIMEZONE_HEADER)) {
      headers.set(TIMEZONE_HEADER, clock.timeZone);
    }
    const res = await fetch(url, { ...init, headers });
    if (res.headers.get(AUTH_REQUIRED_HEADER) !== 'required') return res;

    const resumed = signedIn(init?.signal);
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
    await resumed;
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await clientFetch(url, init);
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      // Routes are split between `error` and `message` keys; accept either so
      // the server's reason reaches the user instead of a bare status code.
      const body = await res.json();
      const reason = body?.error ?? body?.message;
      if (typeof reason === 'string' && reason) message = reason;
    } catch {
      // ignore parse failure
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return res.json() as Promise<T>;
}
