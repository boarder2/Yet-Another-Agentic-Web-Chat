import { AUTH_REQUIRED_HEADER } from './shared';

const PUBLIC_PATHS = new Set([
  '/login',
  '/embed/chat', // Its HTML carries no data; its API calls are gated.
  '/api/auth/session',
  '/api/auth/password',
  '/api/browser-extension/releases', // Firefox's updater sends no cookie.
  '/api/opensearch',
  // Browsers fetch the manifest and what it names without cookies.
  '/manifest.webmanifest',
  '/favicon.ico',
  '/icon.png',
  '/icon-50.png',
  '/icon-100.png',
  '/screenshots/p1.png',
  '/screenshots/p1_small.png',
  '/screenshots/p2.png',
  '/screenshots/p2_small.png',
]);

const PUBLIC_PREFIXES = [
  '/embed/chat/',
  '/api/browser-extension/releases/',
  '/_next/static/',
];

// Next decodes paths after this check, so an encoded dot, slash, backslash or
// percent sign could walk out of a public prefix. Chunk names use other escapes.
const UNSAFE_ENCODING = /%(2[ef5]|5c)/i;

/**
 * What a request without a session gets. `pathname` must be the raw one: an
 * encoded spelling of a public path is simply not public.
 */
export function accessWithoutSession(
  method: string,
  pathname: string,
): 'allow' | 'login' | 'refuse' {
  if (
    PUBLIC_PATHS.has(pathname) ||
    (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix)) &&
      !UNSAFE_ENCODING.test(pathname))
  ) {
    return 'allow';
  }
  const isPage =
    (method === 'GET' || method === 'HEAD') &&
    !/^\/(api|_next)(\/|$)/.test(pathname);
  return isPage ? 'login' : 'refuse';
}

export const authRequired = () =>
  Response.json(
    { error: 'Sign in required' },
    {
      status: 401,
      headers: {
        [AUTH_REQUIRED_HEADER]: 'required',
        'Cache-Control': 'no-store',
      },
    },
  );
