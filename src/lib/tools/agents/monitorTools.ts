import { z } from 'zod';
import { interrupt } from '@langchain/langgraph';
import { defineTool } from '@/lib/tools/defineTool';
import { fileTools, monitorFamily } from '@/lib/tools/workspace';
import {
  classifyMonitorChange,
  effectiveChanges,
  monitorChangeError,
  type MonitorChangeApprovalPayload,
  type MonitorChanges,
} from '@/lib/monitors/changes';
import { describeCronExpression } from '@/lib/scheduledTasks/presets';
import {
  applyMonitorChange,
  createMonitor,
  createProposal,
  getMonitor,
  listMonitors,
  type Monitor,
} from '@/lib/monitors/service';
import { startMonitorCheck } from '@/lib/monitors/runner';
import { monitorChatHref } from '@/lib/monitors/display';
import { resolveChatModelRefs } from '@/lib/chat/chatModelRefs';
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

/**
 * Pause the turn for the user's decision on `payload`. Returns null once they
 * accept, otherwise the tool result to give. The run host answers `__stale`
 * when the snapshotted monitor moved meanwhile.
 */
function awaitApproval(
  payload: MonitorChangeApprovalPayload,
  // Correlation key the stream driver pushed at tool start.
  markupKey: string,
  snapshot: { revision: number } | null,
  toolCallId: string,
): string | null {
  const response = interrupt({
    kind: 'monitor_change',
    toolCallId,
    markupKey,
    payload,
    snapshot,
  }) as {
    decision?: string;
    freeformText?: string;
    __stale?: boolean;
    reason?: string;
  } | null;

  if (response?.__stale) {
    return `${response.reason ?? 'The monitor changed since this change was proposed.'} Nothing was applied; check its current settings and propose the change again if it still applies.`;
  }
  if (response?.decision !== 'accept') {
    const why = response?.freeformText ? `: ${response.freeformText}` : '';
    return `The user declined the ${payload.op === 'create' ? 'new monitor' : 'change'}${why}. Nothing was applied.`;
  }
  return null;
}

/** Ask the user to approve `diff`, then apply it as theirs. */
function applyWithApproval(
  current: Monitor,
  diff: MonitorChanges,
  reason: string,
  toolCallId: string,
): string {
  const refused = awaitApproval(
    {
      op: 'change',
      monitorId: current.id,
      title: current.title,
      reason,
      change: { from: pick(current, Object.keys(diff)), to: diff },
      ...(diff.cronExpression && {
        cadence: {
          from: describeCronExpression(current.cronExpression),
          to: describeCronExpression(diff.cronExpression),
        },
      }),
      createdAt: Date.now(),
    },
    reason,
    { revision: current.revision },
    toolCallId,
  );
  if (refused) return refused;
  try {
    applyMonitorChange(current.id, diff, {
      actor: 'user',
      source: 'chat_approval',
      reason,
      checkId: null,
      expectedRevision: current.revision,
    });
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
  return `Applied with the user's approval: ${JSON.stringify(diff)}.`;
}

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
      return applyWithApproval(current, diff, input.reason, runtime.toolCallId);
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

export const manageMonitorsTool = defineTool(
  async (input, runtime): Promise<string> => {
    const {
      interactiveSession,
      emitter,
      isPrivate,
      clock,
      chatId,
      workspaceId = null,
    } = runtime.context;
    // The toolset getters also serve panels and headless runs (checks,
    // scheduled runs), which must neither read nor create monitors.
    if (!interactiveSession || !emitter) {
      return 'Managing monitors requires an interactive session. It is unavailable in subagents, panels, scheduled runs, and monitor checks.';
    }
    if (isPrivate) {
      return 'Monitors are unavailable in private chats, which keep nothing on disk.';
    }

    if (input.action === 'list') {
      const monitors = listMonitors().map((m) => ({
        id: m.id,
        title: m.title,
        prompt: m.prompt,
        cron: m.cronExpression,
        cadence: m.cadence,
        timezone: m.timezone,
        status: m.status,
        workspace: m.workspace?.name ?? null,
        lastCheckAt: m.lastCheckAt?.toISOString() ?? null,
        lastCheckStatus: m.lastCheckStatus,
        lastUpdateAt: m.lastUpdateAt?.toISOString() ?? null,
        chat: monitorChatHref(m.chatId, m.workspaceId),
      }));
      return monitors.length === 0
        ? 'No monitors exist yet.'
        : JSON.stringify(monitors, null, 2);
    }

    // Validation errors are tool results, so the model can fix and retry.
    const title = input.title?.trim() ?? '';
    const prompt = input.prompt ?? '';
    const cronExpression = input.cron?.trim() ?? '';
    const timezone = input.timezone?.trim() || clock.timeZone;
    if (!title || !prompt.trim() || !cronExpression) {
      return 'Error: title, prompt, and cron are required for create.';
    }
    const invalid = monitorChangeError({ prompt, cronExpression, timezone });
    if (invalid) return `Error: ${invalid}`;
    const models = await resolveChatModelRefs(chatId);
    if (!models) {
      return "Error: could not determine this chat's models to run the monitor with. Ask the user to create it from the Monitors page instead.";
    }

    const settings = {
      title,
      prompt,
      cronExpression,
      timezone,
      ...models,
      workspaceId,
    };
    const refused = awaitApproval(
      {
        op: 'create',
        ...settings,
        cadence: describeCronExpression(cronExpression),
        createdAt: Date.now(),
      },
      input.title!,
      null,
      runtime.toolCallId,
    );
    if (refused) return refused;

    let monitor: Monitor;
    try {
      monitor = createMonitor(settings);
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
    startMonitorCheck(monitor.id, 'create');
    return `Monitor "${title}" created with the user's approval (id ${monitor.id}); its first check is running now. Link the user to its chat, where updates will appear.\nMonitor chat: ${monitorChatHref(monitor.chatId, monitor.workspaceId)}`;
  },
  {
    name: 'manage_monitors',
    description:
      'Create or list monitors: standing prompts that research a topic headlessly on a cron cadence and post to their own chat only when something new and significant turns up. ' +
      'Use when the user wants to keep an eye on, watch, or track something over time. ' +
      'Actions: "list" (read-only; call it first to avoid duplicates) and "create" (applies only after the user approves). ' +
      'For "create", write a self-contained prompt saying what to watch and what is worth reporting, and the five-field cron expression yourself ' +
      '(e.g. "0 9 * * *" for daily at 09:00); the timezone defaults to the user\'s current one. ' +
      "The monitor inherits this chat's models and workspace and runs its first check right away. " +
      "In a monitor's own chat, change that monitor with change_monitor instead.",
    schema: z.object({
      action: z
        .enum(['list', 'create'])
        .describe('"list" existing monitors, or "create" one.'),
      title: z
        .string()
        .optional()
        .describe('Short monitor name. Required for "create".'),
      prompt: z
        .string()
        .optional()
        .describe(
          'What each check researches and when it is worth an update. Required for "create".',
        ),
      cron: z
        .string()
        .optional()
        .describe(
          'Five-field cron cadence, e.g. "0 */6 * * *". Required for "create".',
        ),
      timezone: z
        .string()
        .optional()
        .describe(
          'IANA timezone for the cadence, e.g. "Europe/Berlin". Defaults to the user\'s current timezone.',
        ),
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
