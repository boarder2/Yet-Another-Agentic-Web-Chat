const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * Whether a request may reach the API: writes a browser sends from another site
 * may not. Hosts compare without the scheme, since TLS often ends upstream.
 * `readBaseUrl` runs only when no request header matches the Origin.
 */
export async function isRequestOriginAllowed(
  request: Pick<Request, 'method' | 'headers'>,
  readBaseUrl: () => Promise<string | undefined>,
): Promise<boolean> {
  if (SAFE_METHODS.has(request.method)) return true;

  const header = request.headers.get('origin');
  if (header === null) return true;

  const origin = parseUrl(header);
  if (!origin || !/^https?:$/.test(origin.protocol)) return false;

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0];
  for (const host of [request.headers.get('host'), forwardedHost]) {
    // Parsed under the Origin's scheme so an explicit default port still matches.
    if (
      host &&
      parseUrl(`${origin.protocol}//${host.trim()}`)?.host === origin.host
    ) {
      return true;
    }
  }

  try {
    return parseUrl((await readBaseUrl()) ?? '')?.host === origin.host;
  } catch {
    return false;
  }
}
