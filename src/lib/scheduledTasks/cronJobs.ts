import { CronJob, validateCronExpression } from 'cron';

type Registry = {
  jobs: Map<string, CronJob>;
  privateCleanupJob?: CronJob;
};

declare global {
  var __scheduledTaskRegistry: Registry | undefined;
}

/** The process-wide job registry, kept on `globalThis` to survive HMR. */
export function getCronRegistry(): Registry {
  if (!globalThis.__scheduledTaskRegistry) {
    globalThis.__scheduledTaskRegistry = {
      jobs: new Map(),
    };
  }
  return globalThis.__scheduledTaskRegistry;
}

/** Start (or replace) the timezone-aware job under `key`. `label` prefixes its logs. */
export function registerCronJob(
  key: string,
  cronExpression: string,
  timezone: string | null,
  label: string,
  run: () => Promise<unknown>,
) {
  const reg = getCronRegistry();
  if (!validateCronExpression(cronExpression).valid) {
    console.error(`[${label}] invalid cron for ${key}: ${cronExpression}`);
    return;
  }
  reg.jobs.get(key)?.stop();

  const job = CronJob.from({
    cronTime: cronExpression,
    onTick: async () => {
      try {
        await run();
      } catch (err) {
        console.error(`[${label}] run failed for ${key}:`, err);
      }
    },
    start: true,
    timeZone: timezone ?? undefined,
    waitForCompletion: true,
  });
  reg.jobs.set(key, job);
}

export function unregisterCronJob(key: string) {
  const reg = getCronRegistry();
  reg.jobs.get(key)?.stop();
  reg.jobs.delete(key);
}
