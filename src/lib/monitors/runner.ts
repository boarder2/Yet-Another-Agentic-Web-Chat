import type { monitorChecks } from '@/lib/db/schema';

export type CheckTrigger = (typeof monitorChecks.$inferSelect)['trigger'];

/** Run one check of a monitor headlessly. */
export async function runMonitorCheck(
  monitorId: string,
  trigger: CheckTrigger,
): Promise<void> {
  console.log(`[monitors] check ${trigger} for ${monitorId} (not implemented)`);
}
