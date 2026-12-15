import { CronTime } from 'cron';
import {
  isCronExpressionValid,
  isTimezoneValid,
} from '@/lib/scheduledTasks/validation';

export interface Cadence {
  cron: string;
  tz: string;
}

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
// Enumeration is ~0.2ms a fire, so an every-minute cron cannot walk all 30 days.
const MAX_FIRES = 1000;

/** Fire times (epoch ms) after `from` and before `until`, at most MAX_FIRES;
 *  null when the cadence is invalid or never fires. */
function fireTimes(
  { cron, tz }: Cadence,
  from: Date,
  until: number,
): number[] | null {
  if (!isCronExpressionValid(cron) || !isTimezoneValid(tz)) return null;
  try {
    const time = new CronTime(cron, tz);
    const fires: number[] = [];
    let cursor = from;
    while (fires.length < MAX_FIRES) {
      const next = time.getNextDateFrom(cursor, tz).toMillis();
      if (next >= until) break;
      fires.push(next);
      cursor = new Date(next);
    }
    return fires;
  } catch {
    // CronError: no fire within the library's search horizon (e.g. Feb 30).
    return null;
  }
}

function minGap(fires: number[]): number {
  let gap = Infinity;
  for (let i = 1; i < fires.length; i++)
    gap = Math.min(gap, fires[i] - fires[i - 1]);
  return gap;
}

/**
 * Whether `next` is strictly less frequent than `old` over the next 30 days:
 * fewer fires and no tighter spacing. A capped enumeration shortens the window
 * for both sides' counts to where it stopped, so they stay comparable.
 */
export function isCadenceReduction(
  old: Cadence,
  next: Cadence,
  now: Date,
): { ok: true } | { ok: false; reason: string } {
  if (old.tz !== next.tz) {
    return { ok: false, reason: 'A timezone change is never a reduction.' };
  }
  const end = now.getTime() + WINDOW_MS;
  const before = fireTimes(old, now, end);
  const after = fireTimes(next, now, end);
  if (!before || !after) {
    return { ok: false, reason: 'Invalid cron expression or timezone.' };
  }
  const capEnd = (fires: number[]) =>
    fires.length === MAX_FIRES ? fires[fires.length - 1] + 1 : end;
  const horizon = Math.min(capEnd(before), capEnd(after));
  const oldFires = before.filter((t) => t < horizon);
  const nextFires = after.filter((t) => t < horizon);

  if (nextFires.length >= oldFires.length) {
    return {
      ok: false,
      reason: 'The new cadence does not fire less often than the current one.',
    };
  }
  // Spacing uses every enumerated fire, so a burst past the horizon still counts.
  if (minGap(after) < minGap(before)) {
    return {
      ok: false,
      reason: 'The new cadence fires closer together than the current one.',
    };
  }
  return { ok: true };
}
