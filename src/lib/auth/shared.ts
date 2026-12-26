/** Set on the gate's own 401s, so clients can tell them from an upstream 401. */
export const AUTH_REQUIRED_HEADER = 'X-YAAWC-Auth';
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 1024;

export type SessionStatus = {
  passwordSet: boolean;
  /** True when no password is set. */
  authenticated: boolean;
  encryptionConfigured: boolean;
};

/** A post-login destination, or '/' unless it is a path on this origin. */
export function safeNextPath(next: string | null | undefined): string {
  // Browsers read `\` as `/` and drop control characters, so `/\host` and
  // `/<tab>/host` would both leave the origin.
  if (!next || !/^\/(?![/\\])/.test(next) || /[\u0000-\u001f\u007f]/.test(next))
    return '/';
  return next;
}
