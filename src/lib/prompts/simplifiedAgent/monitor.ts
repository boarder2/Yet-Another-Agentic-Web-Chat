import { localIsoString, type RunClock } from '@/lib/clock';
import { describeCronExpression } from '@/lib/scheduledTasks/presets';
import type { AgentMonitorConfig } from '@/lib/search/agentRunConfig';

/** The monitor state its prompt section renders. */
export interface MonitorPromptState {
  title: string;
  prompt: string;
  cronExpression: string;
  timezone: string;
  lastCheckAt: Date | null;
  lastUpdateAt: Date | null;
  oneOffChecks: boolean;
  nextCheckAt: Date | null;
  nextCheckReason: string | null;
  files: Array<{ name: string; size: number; updatedAt: Date }>;
}

const readAt = (date: Date | null, clock: RunClock) =>
  date
    ? localIsoString({ now: date.toISOString(), timeZone: clock.timeZone })
    : 'never';

const CHECK_GUIDANCE = `### This check
This is a scheduled check running without the user present. Nothing you write reaches them unless the outcome is \`update\`.
1. Read storage first: it holds what earlier checks found and reported.
2. Research per the monitor's prompt. Compare what you find against storage and the earlier updates in this conversation.
3. Keep storage current — for example a summary of the current state and the items already reported — so the next check can tell what is new.
4. Use \`change_monitor\` when the monitor should slow down, pause, or complete (for example, the awaited event happened). Those apply at once and the user can undo them. Any other change — a faster or re-timed cadence, a new timezone or prompt, resuming — becomes a proposal the user must accept.
5. Once all other work is done, including storage, \`change_monitor\`, and scheduling any one-off check, call \`set_check_outcome\` exactly once: \`update\` only for genuinely new, significant information per the prompt, otherwise \`silent\`. A check that never calls it is silent.
6. Then write your final answer. When the outcome is \`update\`, only what you write after \`set_check_outcome\` is posted: write the complete update for the user, concise and cited, without narrating your work or relying on anything you wrote earlier. When silent, briefly note what you checked; it stays in the check log.`;

const FIRST_CHECK_GUIDANCE =
  'This is the first check: establish a baseline in storage and post a concise "current state" update.';

const INTERACTIVE_GUIDANCE = `### This conversation
The user is talking to the monitor in its chat. Answer them, using storage and research as needed. Change the monitor's prompt, cadence, timezone, or status only through \`change_monitor\`: slowing down, pausing, or completing apply at once; any other change needs the user's approval.
Silent, skipped, and failed checks do not appear in this conversation. Before explaining what a check did or why, look it up with \`monitor_checks\`; do not guess. If the check was purged, say so.
Only the recent part of this chat is replayed to you or to checks. When the user states a lasting preference (for example what to report or ignore), propose it as a prompt change through \`change_monitor\`, or record it in storage, so it outlasts the conversation.`;

const oneOffGuidance = (timezone: string) => `### One-off checks
Besides the cadence, \`schedule_one_off_check\` runs one check at a set time. Use it when what the monitor waits for happens at a known time, for example shortly after a scheduled event should have ended, rather than changing the cadence. One is pending at a time; scheduling replaces it. Keep the times you rely on (such as the event schedule) in storage, and once a check has handled an event, schedule the next one. Give \`at\` with an offset, or it is read in ${timezone}.`;

/** Prompt section for a turn that belongs to a monitor. */
export function buildMonitorSection(
  state: MonitorPromptState,
  mode: AgentMonitorConfig['mode'],
  clock: RunClock,
): string {
  const storage =
    state.files.length === 0
      ? 'Empty.'
      : state.files
          .map(
            (f) =>
              `- \`${f.name}\` — ${f.size} bytes, updated ${readAt(f.updatedAt, clock)}`,
          )
          .join('\n');
  const guidance = [
    ...(mode === 'check'
      ? [CHECK_GUIDANCE, ...(state.lastCheckAt ? [] : [FIRST_CHECK_GUIDANCE])]
      : [INTERACTIVE_GUIDANCE]),
    ...(state.oneOffChecks ? [oneOffGuidance(state.timezone)] : []),
  ];
  const oneOff = !state.oneOffChecks
    ? 'off'
    : state.nextCheckAt
      ? `on; next at ${readAt(state.nextCheckAt, clock)} (${state.nextCheckReason})`
      : 'on; none pending';

  return [
    `## Monitor\n\nYou are the topic monitor "${state.title}". Its prompt:\n\n<monitor_prompt>\n${state.prompt}\n</monitor_prompt>`,
    [
      `- Cadence: \`${state.cronExpression}\` (${describeCronExpression(state.cronExpression)}) in ${state.timezone}`,
      `- Now: ${localIsoString(clock)}`,
      `- Last check: ${readAt(state.lastCheckAt, clock)}`,
      `- Last update posted: ${readAt(state.lastUpdateAt, clock)}`,
      `- One-off checks: ${oneOff}`,
    ].join('\n'),
    `### Storage\nThe monitor's own files, kept across checks and conversations (\`monitor_ls\`, \`monitor_read\`, \`monitor_grep\`, \`monitor_create_file\`, \`monitor_edit\`, \`monitor_delete_file\`). Writes take the sha256 you last saw and fail if the file changed since.\n\n${storage}`,
    ...guidance,
  ].join('\n\n');
}
