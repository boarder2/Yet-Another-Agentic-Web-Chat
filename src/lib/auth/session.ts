import { createHmac } from 'crypto';
import { secretsMatch } from './password';

export const SESSION_SECONDS = 90 * 24 * 60 * 60;

const sign = (key: Buffer, value: string) =>
  createHmac('sha256', key).update(value).digest('base64url');

/**
 * Cookies ignore ports, so two instances on one host need different names. So
 * do Secure and plain ones: a browser holding the first refuses the second.
 */
export function sessionCookieNames(key: Buffer) {
  const plain = `yaawc_session_${createHmac('sha256', key).update('cookie-name').digest('hex').slice(0, 8)}`;
  return { plain, secure: `${plain}_secure` };
}

export function createSessionToken(key: Buffer, now = Date.now()): string {
  const expiry = String(Math.floor(now / 1000) + SESSION_SECONDS);
  return `${expiry}.${sign(key, expiry)}`;
}

export function isSessionTokenValid(
  token: string | undefined,
  key: Buffer,
  now = Date.now(),
): boolean {
  const match = /^(\d{1,12})\.([\w-]{43})$/.exec(token ?? '');
  if (!match) return false;
  const [, expiry, signature] = match;
  return (
    secretsMatch(signature, sign(key, expiry)) && Number(expiry) * 1000 > now
  );
}

export function isHttps(request: Pick<Request, 'headers' | 'url'>): boolean {
  const forwarded = request.headers.get('x-forwarded-proto');
  return forwarded
    ? forwarded.split(',')[0].trim().toLowerCase() === 'https'
    : new URL(request.url).protocol === 'https:';
}

type CookieContext = { https: boolean; embedded?: boolean };

function serialize(
  key: Buffer,
  value: string,
  maxAge: number,
  { https, embedded }: CookieContext,
) {
  const { plain, secure } = sessionCookieNames(key);
  return [
    `${https || embedded ? secure : plain}=${value}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    // The extension frames the embed from another site, where browsers accept
    // only this combination.
    ...(embedded
      ? ['SameSite=None', 'Secure', 'Partitioned']
      : ['SameSite=Lax', ...(https ? ['Secure'] : [])]),
  ].join('; ');
}

export const sessionCookie = (key: Buffer, context: CookieContext) =>
  serialize(key, createSessionToken(key), SESSION_SECONDS, context);

/**
 * One header per copy a browser may hold; partitioned ones are stored apart. All
 * always go out: browsers accept Secure cookies on plain-HTTP localhost too.
 */
export const clearedSessionCookies = (key: Buffer) =>
  [{ https: false }, { https: true }, { https: true, embedded: true }].map(
    (context) => serialize(key, '', 0, context),
  );
