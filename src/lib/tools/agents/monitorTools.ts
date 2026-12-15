import { z } from 'zod';
import { defineTool } from '@/lib/tools/defineTool';
import { fileTools, monitorFamily } from '@/lib/tools/workspace';
import {
  classifyMonitorChange,
  effectiveChanges,
  monitorChangeError,
  type MonitorChanges,
} from '@/lib/monitors/changes';
import {
  applyMonitorChange,
  createProposal,
  getMonitor,
  type Monitor,
} from '@/lib/monitors/service';
import { recordCheckOutcome } from '@/lib/monitors/outcome';
import type { AgentMonitorConfig } from '@/lib/search/agentRunConfig';
import {
  postMonitorNotice,
  postMonitorProposal,
} from '@/lib/monitors/mainChat';

export const setCheckOutcomeTool = defineTool(
  async ({ outcome, reason }, runtime): Promise<string> => {
    const checkId = runtime.context.monitor?.checkId;
    if (!checkId) {
      return 'Error: set_check_outcome is only available during a monitor check.';
    }
    if (!reason.trim()) return 'Error: give a reason for the outcome.';
    if (!recordCheckOutcome(checkId, { outcome, reason })) {
      return 'Error: this check already has an outcome; it can only be set once.';
    }
    return outcome === 'update'
      ? 'Outcome recorded: update. Your final answer will be posted to the monitor chat.'
      : 'Outcome recorded: silent. Nothing will be posted to the monitor chat.';
  },
  {
    name: 'set_check_outcome',
    description:
      'Decide what this monitor check reports. Call exactly once per check: "update" posts your final answer to the monitor chat; "silent" posts nothing.',
    schema: z.object({
      outcome: z
        .enum(['update', 'silent'])
        .describe(
          '"update" only for genuinely new, significant information; otherwise "silent".',
        ),
      reason: z
        .string()
        .describe('One sentence on why, shown in the check log.'),
    }),
  },
);

const pick = (monitor: Monitor, keys: string[]): MonitorChanges =>
  Object.fromEntries(
    keys.map((key) => [key, monitor[key as keyof MonitorChanges]]),
  );

export const changeMonitorTool = defineTool(
  async (input, runtime): Promise<string> => {
    const config = runtime.context.monitor;
    if (!config) {
      return 'Error: change_monitor is only available in a monitor chat or check.';
    }
    const changes: MonitorChanges = Object.fromEntries(
      Object.entries({
        prompt: input.prompt,
        cronExpression: input.cron?.trim(),
        timezone: input.timezone?.trim(),
        status: input.status,
      }).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(changes).length === 0) {
      return 'Error: specify at least one of prompt, cron, timezone, or status.';
    }
    if (!input.reason.trim()) return 'Error: give a reason for the change.';
    const invalid = monitorChangeError(changes);
    if (invalid) return `Error: ${invalid}`;

    let current: Monitor;
    try {
      current = getMonitor(config.id);
    } catch {
      return 'Error: this monitor no longer exists.';
    }
    const diff = effectiveChanges(current, changes);
    const kind = classifyMonitorChange(current, changes, new Date());
    if (kind === 'unchanged') {
      return 'Nothing changed: the monitor already has these settings.';
    }

    if (kind === 'reducing') {
      let updated: Monitor;
      try {
        updated = applyMonitorChange(config.id, diff, {
          actor: 'agent',
          source: config.mode === 'check' ? 'check_auto' : 'interactive_auto',
          reason: input.reason,
          checkId: config.checkId ?? null,
          expectedRevision: current.revision,
        });
      } catch (err) {
        return `Error: ${err instanceof Error ? err.message : String(err)}`;
      }
      postMonitorNotice(
        updated,
        { from: pick(current, Object.keys(diff)), to: diff },
        input.reason,
        config.checkId,
      );
      return `Applied: ${JSON.stringify(diff)}. The user has been notified and can undo it.`;
    }

    if (config.mode === 'interactive') {
      return 'This change needs the user to approve it, which is not available yet. Ask the user to make the change from the monitor settings.';
    }
    const proposal = createProposal(current, {
      checkId: config.checkId!,
      changes: diff,
      reason: input.reason,
    });
    postMonitorProposal(current, proposal.id);
    return 'Proposal created: it awaits the user in the monitor chat. Do not propose it again.';
  },
  {
    name: 'change_monitor',
    description:
      "Change this monitor's prompt, cadence, timezone, or status. Slowing the cadence (same timezone), pausing, or completing applies at once and notifies the user, who can undo it. Any other change needs the user's approval.",
    schema: z.object({
      prompt: z.string().optional().describe('The new monitor prompt.'),
      cron: z
        .string()
        .optional()
        .describe('New five-field cron expression, e.g. "0 9 * * *".'),
      timezone: z
        .string()
        .optional()
        .describe('New IANA timezone for the cadence, e.g. "Europe/Berlin".'),
      status: z
        .enum(['active', 'paused', 'completed'])
        .optional()
        .describe(
          '"paused" stops checks for now, "completed" when the monitor has served its purpose, "active" resumes.',
        ),
      reason: z.string().describe('Why, in one sentence; shown to the user.'),
    }),
  },
);

/** The tools of a turn that belongs to a monitor (`ToolContext.monitor`). */
export const monitorTools = (mode: AgentMonitorConfig['mode']) => [
  ...fileTools(
    monitorFamily((context) => context.monitor?.mainChatId),
    { visionCapable: false },
  ),
  ...(mode === 'check' ? [setCheckOutcomeTool] : []),
  changeMonitorTool,
];
