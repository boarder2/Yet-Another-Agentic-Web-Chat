import { NextResponse, type NextRequest } from 'next/server';
import { isRequestOriginAllowed } from '@/lib/api/requestOrigin';
import { auditBlocked } from '@/lib/auth/audit';
import { accessWithoutSession, authRequired } from '@/lib/auth/gate';

// Imported on demand: the config module opens the database.
const readBaseUrl = async () => (await import('@/lib/config')).getBaseUrl();

async function isAuthenticated(request: NextRequest): Promise<boolean> {
  try {
    return (await import('@/lib/auth/server')).isAuthenticated(request);
  } catch (err) {
    console.error('Refusing access: the password could not be read:', err);
    return false;
  }
}

// No matcher: the password gate denies by default, so it has to see every path.
export async function proxy(request: NextRequest) {
  if (!(await isRequestOriginAllowed(request, readBaseUrl))) {
    return NextResponse.json(
      {
        error:
          'Cross-site request refused. If YAAWC is behind a reverse proxy, set BASE_URL to its public address.',
      },
      { status: 403 },
    );
  }

  const { pathname, search } = request.nextUrl;
  const access = accessWithoutSession(request.method, pathname);
  if (access === 'allow' || (await isAuthenticated(request))) {
    return NextResponse.next();
  }
  auditBlocked(request);
  if (access === 'refuse') return authRequired();

  const login = new URL('/login', request.url);
  login.searchParams.set('next', pathname + search);
  return NextResponse.redirect(login);
}
