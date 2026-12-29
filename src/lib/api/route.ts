/**
 * Server-side route plumbing: one try/catch, one log, one error shape.
 *
 * Handlers throw `HttpError` for expected failures and let anything else
 * bubble — `route` maps the former to its status and the latter to a logged
 * 500. Bodies are always `{ error }`, which is what `apiFetch` reads.
 */
import { z } from 'zod';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string, extra?: Record<string, unknown>) =>
  new HttpError(400, message, extra);

export const notFound = (message = 'Not found') => new HttpError(404, message);

export const conflict = (message: string) => new HttpError(409, message);

/**
 * Wraps a route handler. `fallback` is the 500 message and doubles as the log
 * label, so each route still names its own failure.
 */
export function route<A extends unknown[]>(
  fallback: string,
  handler: (...args: A) => Promise<Response>,
): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (err) {
      if (err instanceof HttpError) {
        return Response.json(
          { error: err.message, ...err.extra },
          { status: err.status },
        );
      }
      console.error(`${fallback}:`, err);
      return Response.json({ error: fallback }, { status: 500 });
    }
  };
}

/** The request's JSON body, validated; malformed or invalid input is a 400. */
export async function parseBody<T>(
  req: Request,
  schema: z.ZodType<T>,
): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw badRequest('Invalid JSON');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw badRequest(z.prettifyError(parsed.error));
  return parsed.data;
}
