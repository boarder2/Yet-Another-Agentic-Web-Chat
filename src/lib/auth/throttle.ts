const FREE_ATTEMPTS = 5;
const INTERVAL_MS = 30_000;
const QUIET_MS = 15 * 60_000;

/**
 * Slows guessing at one secret. Deliberately not per client: the only client
 * address available is X-Forwarded-For, which the client can choose.
 */
export class Throttle {
  private attempts = 0;
  private lastAt = 0;
  private lockoutSeen = false;

  /**
   * Takes an attempt, or returns the seconds until one is available. Call it
   * before verifying: an attempt counts as failed until `reset`, so parallel
   * guesses cannot all pass while the first is still being hashed.
   */
  reserve(now = Date.now()): number {
    const elapsed = now - this.lastAt;
    if (elapsed >= QUIET_MS) this.reset();
    if (this.attempts >= FREE_ATTEMPTS && elapsed < INTERVAL_MS) {
      return Math.ceil((INTERVAL_MS - elapsed) / 1000);
    }
    this.attempts++;
    this.lastAt = now;
    return 0;
  }

  reset() {
    this.attempts = 0;
    this.lockoutSeen = false;
  }

  /** True once per lockout, so that refusals cannot flood the log. */
  isNewLockout(): boolean {
    const isNew = !this.lockoutSeen;
    this.lockoutSeen = true;
    return isNew;
  }
}

declare global {
  var __authThrottles: { password: Throttle; passphrase: Throttle } | undefined;
}

/** On globalThis because each route bundle has its own copy of this module. */
export const authThrottles = () =>
  (globalThis.__authThrottles ??= {
    password: new Throttle(),
    passphrase: new Throttle(),
  });
