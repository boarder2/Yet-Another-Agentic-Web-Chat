import { NextResponse, type NextRequest } from 'next/server';
import { isRequestOriginAllowed } from '@/lib/api/requestOrigin';

// Imported on demand: the config module opens the database.
const readBaseUrl = async () => (await import('@/lib/config')).getBaseUrl();

export async function proxy(request: NextRequest) {
  if (await isRequestOriginAllowed(request, readBaseUrl)) {
    return NextResponse.next();
  }
  return NextResponse.json(
    {
      error:
        'Cross-site request refused. If YAAWC is behind a reverse proxy, set BASE_URL to its public address.',
    },
    { status: 403 },
  );
}

export const config = { matcher: '/api/:path*' };
