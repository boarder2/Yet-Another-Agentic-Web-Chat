import {
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from 'crypto';

const N = 32768;
const R = 8;
const P = 3;
const SALT_LENGTH = 16;
const KEY_LENGTH = 32;
// Above what N and R need, and a bound on what a damaged row can ask for.
const MAX_MEMORY = 64 * 1024 * 1024;

// Exact lengths: a truncated key must never compare equal to a truncated hash.
const HASH_PATTERN =
  /^scrypt\$(\d{1,8})\$(\d{1,3})\$(\d{1,3})\$([\w-]{22})\$([\w-]{43})$/;

// Never the sync variant: it would stall every stream the server is sending.
const derive = (password: string, salt: Buffer, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      KEY_LENGTH,
      { ...options, maxmem: MAX_MEMORY },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );

/** Returns `scrypt$N$r$p$salt$key`, so the cost can change without a migration. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await derive(password, salt, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Throws when `stored` is not a hash this module wrote. */
export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const match = HASH_PATTERN.exec(stored);
  if (!match) throw new Error('The stored password hash is malformed');
  const [, n, r, p, salt, key] = match;
  const actual = await derive(password, Buffer.from(salt, 'base64url'), {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return timingSafeEqual(actual, Buffer.from(key, 'base64url'));
}

/** Constant-time comparison that does not leak the expected length either. */
export function secretsMatch(given: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}
