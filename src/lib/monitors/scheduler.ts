import db from '@/lib/db';
import { monitorChecks, monitors } from '@/lib/db/schema';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  registerCronJob,
  unregisterCronJob,
} from '@/lib/scheduledTasks/cronJobs';
import { runMonitorCheck } from './runner';

type Monitor = typeof monitors.$inferSelect;

const jobKey = (monitorId: string) => `monitor:${monitorId}`;
const oneOffKey = (monitorId: string) => `monitor-once:${monitorId}`;

/** (Re)start an active monitor's jobs; any other status stops them. */
export function registerMonitor(monitor: Monitor) {
  if (monitor.status !== 'active') return unregisterMonitor(monitor.id);
  registerCronJob(
    jobKey(monitor.id),
    monitor.cronExpression,
    monitor.timezone,
    'monitors',
    () => runMonitorCheck(monitor.id, 'cron'),
  );
  registerOneOffCheck(monitor);
}

/**
 * (Re)start the job for the monitor's pending one-off check, or stop it when
 * none is pending. One already due — missed while the server was down — runs
 * at once. `at` fires it at another time (a retry) without moving its
 * `nextCheckAt`.
 */
export function registerOneOffCheck(
  monitor: Monitor,
  at = monitor.nextCheckAt,
) {
  if (monitor.status !== 'active' || !at)
    return unregisterCronJob(oneOffKey(monitor.id));
  registerCronJob(
    oneOffKey(monitor.id),
    // The cron library refuses a Date in the past.
    new Date(Math.max(at.getTime(), Date.now() + 1000)),
    null,
    'monitors',
    () => runMonitorCheck(monitor.id, 'once'),
  );
}

export function unregisterMonitor(monitorId: string) {
  unregisterCronJob(jobKey(monitorId));
  unregisterCronJob(oneOffKey(monitorId));
}

const INTERRUPTED = 'interrupted by restart';

/**
 * Fail checks a previous process left running, and put an interrupted one-off
 * check back as pending (due at once) unless another took its place. Their
 * check chats carry the ordinary active-run markers, which the scheduler's
 * boot sweep has already cleared by the time this runs.
 */
export function sweepInterruptedChecks() {
  db.transaction((tx) => {
    const running = tx
      .update(monitorChecks)
      .set({ status: 'error', error: INTERRUPTED, finishedAt: new Date() })
      .where(eq(monitorChecks.status, 'running'))
      .returning()
      .all();
    if (running.length === 0) return;
    for (const check of running.filter((c) => c.trigger === 'once'))
      tx.update(monitors)
        .set({
          nextCheckAt: check.startedAt,
          nextCheckReason: check.oneOffReason,
        })
        .where(
          and(
            eq(monitors.id, check.monitorId),
            eq(monitors.status, 'active'),
            eq(monitors.oneOffChecks, true),
            isNull(monitors.nextCheckAt),
          ),
        )
        .run();
    tx.update(monitors)
      .set({ lastCheckStatus: 'error', lastCheckError: INTERRUPTED })
      .where(
        inArray(
          monitors.id,
          running.map((r) => r.monitorId),
        ),
      )
      .run();
    console.log(`[monitors] failed ${running.length} interrupted check(s)`);
  });
}

export async function initMonitorScheduler() {
  try {
    sweepInterruptedChecks();
  } catch (err) {
    console.error('[monitors] boot sweep failed:', err);
  }
  const rows = await db
    .select()
    .from(monitors)
    .where(eq(monitors.status, 'active'));
  for (const monitor of rows) registerMonitor(monitor);
  console.log(`[monitors] registered ${rows.length} monitors`);
}
