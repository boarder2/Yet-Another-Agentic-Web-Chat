/**
 * Runs a monitor's checks: each a headless turn in its own hidden check chat
 * (`runHeadlessTurn`), whose answer is copied into the main chat only when the
 * agent's outcome is `update`. One check per monitor at a time.
 */

import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import db from '@/lib/db';
import { chats, monitorChecks, monitors } from '@/lib/db/schema';
import { getChatMessages } from '@/lib/db/queries';
import { buildHistoryFromDb } from '@/lib/utils/buildHistory';
import { appendWidget, stripWidgets } from '@/lib/widgets/envelope';
import { clockInZone } from '@/lib/clock';
import { resolveChatAndEmbedding } from '@/lib/providers/resolveModels';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/models/presets';
import { createAgentRunConfig } from '@/lib/search/agentRunConfig';
import { buildWorkspaceSystemPromptSuffix } from '@/lib/workspaces/composeSystemPrompt';
import { fileTools, workspaceFamily } from '@/lib/tools/workspace';
import { buildMcpLangchainTools } from '@/lib/mcp/toolFactory';
import {
  closeHeadlessChat,
  headlessAnswerMetadata,
  openHeadlessChat,
  persistHeadlessFailure,
  runHeadlessTurn,
  titleTimestamp,
} from '@/lib/runs/headlessRun';
import {
  clearOneOffCheck,
  deferOneOffCheck,
  getMonitor,
  MonitorNotFoundError,
  type Monitor,
} from './service';
import { takeCheckOutcome } from './outcome';
import { postToMainChat } from './mainChat';

type Check = typeof monitorChecks.$inferSelect;
export type CheckTrigger = Check['trigger'];
/** How a finished check ended. */
export type CheckResult = Exclude<Check['status'], 'running'>;

/** A user-started check that cannot run now (API 409). */
export class MonitorCheckUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MonitorCheckUnavailableError';
  }
}

/**
 * Share of the chat model's context window the main chat's history may fill,
 * at compaction's ~4 characters per token. The rest stays free for the system
 * prompt, storage reads, and the check's own research.
 */
const HISTORY_SHARE = 0.25;

// Monitors with a check in flight in this process.
const running = new Set<string>();

/**
 * The main chat's most recent messages within the history budget. Rows with
 * nothing but widgets (notices, proposals) carry no text to replay.
 */
async function mainChatHistory(chatId: string, contextWindow: number) {
  const rows = (await getChatMessages(chatId)).filter((row) =>
    stripWidgets(row.content).trim(),
  );
  let budget = contextWindow * HISTORY_SHARE * 4;
  let start = rows.length;
  while (start > 0 && rows[start - 1].content.length <= budget) {
    budget -= rows[--start].content.length;
  }
  return buildHistoryFromDb(rows.slice(start));
}

/** Headless MCP tools within the monitor's scope: only the auto-run ones. */
async function headlessMcpTools(workspaceId: string | null) {
  try {
    return await buildMcpLangchainTools({ workspaceId, autoRunOnly: true });
  } catch (err) {
    console.warn('[monitors] MCP tools unavailable for this check:', err);
    return [];
  }
}

function finishCheck(
  monitorId: string,
  checkId: string,
  result: Partial<Check> & { status: CheckResult },
) {
  const finishedAt = new Date();
  db.transaction((tx) => {
    tx.update(monitorChecks)
      .set({ ...result, finishedAt })
      .where(eq(monitorChecks.id, checkId))
      .run();
    tx.update(monitors)
      .set({
        lastCheckAt: finishedAt,
        lastCheckStatus: result.status,
        lastCheckError: result.error ?? null,
        ...(result.status === 'update' && { lastUpdateAt: finishedAt }),
      })
      .where(eq(monitors.id, monitorId))
      .run();
  });
}

/**
 * Claim and record a check, synchronously so callers learn at once whether it
 * runs. Returns null when a scheduled fire (cron or one-off) has nothing to
 * do; throws for a refused user-started check. A one-off check that finds the
 * monitor busy is deferred rather than skipped: it waits for a specific event.
 */
function beginCheck(
  monitorId: string,
  trigger: CheckTrigger,
):
  | { monitor: Monitor; checkId: string; chatId: string }
  | { checkId: string; status: 'skipped' }
  | null {
  const once = trigger === 'once';
  const scheduled = once || trigger === 'cron';
  let monitor: Monitor;
  try {
    monitor = getMonitor(monitorId);
  } catch (err) {
    if (scheduled && err instanceof MonitorNotFoundError) return null;
    throw err;
  }
  if (monitor.status !== 'active') {
    if (scheduled) return null;
    throw new MonitorCheckUnavailableError(`The monitor is ${monitor.status}.`);
  }
  if (once && !monitor.nextCheckAt) return null;
  if (running.has(monitorId)) {
    if (once) deferOneOffCheck(monitorId);
    if (scheduled) return null;
    throw new MonitorCheckUnavailableError('A check is already running.');
  }

  const mainChat = db
    .select({ activeRunMessageId: chats.activeRunMessageId })
    .from(chats)
    .where(eq(chats.id, monitor.chatId))
    .get();
  if (mainChat?.activeRunMessageId) {
    if (once) {
      deferOneOffCheck(monitorId);
      return null;
    }
    const { id } = db
      .insert(monitorChecks)
      .values({
        monitorId,
        trigger,
        status: 'skipped',
        skipReason: 'main chat busy',
      })
      .returning({ id: monitorChecks.id })
      .get();
    finishCheck(monitorId, id, { status: 'skipped' });
    return { checkId: id, status: 'skipped' };
  }

  if (once) clearOneOffCheck(monitorId);
  const chatId = crypto.randomUUID();
  const { id } = db
    .insert(monitorChecks)
    .values({ monitorId, chatId, trigger, status: 'running' })
    .returning({ id: monitorChecks.id })
    .get();
  running.add(monitorId);
  return { monitor, checkId: id, chatId };
}

async function executeCheck(
  monitor: Monitor,
  checkId: string,
  chatId: string,
): Promise<CheckResult> {
  const userMessageId = crypto.randomBytes(7).toString('hex');
  const aiMessageId = crypto.randomBytes(7).toString('hex');
  // The prompt lives in the monitor section, so edits apply without
  // rewriting this message.
  const query = `Run the scheduled check for monitor "${monitor.title}".`;
  let assistantRowReady = false;

  const { workspaceId } = monitor;

  try {
    await openHeadlessChat({
      chat: {
        id: chatId,
        title: `${monitor.title} — check ${titleTimestamp()}`,
        focusMode: 'webSearch',
        workspaceId,
        monitorId: monitor.id,
        monitorRole: 'check',
      },
      query,
      userMessageId,
      aiMessageId,
    });
    assistantRowReady = true;

    // Models resolve at fire time, so a check runs on what is available now.
    const resolved = await resolveChatAndEmbedding({
      chatModel: monitor.chatModel,
      systemModel: monitor.systemModel ?? undefined,
    });
    const workspaceSuffix = workspaceId
      ? await buildWorkspaceSystemPromptSuffix({ workspaceId })
      : '';
    const run = createAgentRunConfig({
      chatModelRef: resolved.chatModelRef,
      systemModelRef: resolved.systemModelRef,
      focusMode: 'webSearch',
      fileIds: [],
      personaInstructions: '',
      methodologyInstructions: '',
      userLocation: null,
      userProfile: null,
      workspaceId,
      isPrivate: false,
      chatId,
      messageId: userMessageId,
      aiMessageId,
      interactiveSession: false,
      workspaceSuffix,
      memoryEnabled: false,
      // No browser here: the LLM reads the fire time in the monitor's zone.
      clock: clockInZone(monitor.timezone),
      panel: null,
      monitor: {
        id: monitor.id,
        mainChatId: monitor.chatId,
        mode: 'check',
        checkId,
      },
    });
    const answer = await runHeadlessTurn({
      dependencies: {
        chatLlm: resolved.chatLlm,
        systemLlm: resolved.systemLlm,
        embeddings: resolved.embedding,
      },
      run,
      query,
      history: await mainChatHistory(
        monitor.chatId,
        resolved.chatModelRef.contextWindowSize ?? DEFAULT_CONTEXT_WINDOW,
      ),
      extraTools: [
        ...(workspaceId
          ? fileTools(workspaceFamily, { visionCapable: false })
          : []),
        ...(await headlessMcpTools(workspaceId)),
      ],
    });
    await closeHeadlessChat(chatId, { lastRunStatus: 'completed' });

    const outcome = takeCheckOutcome(checkId);
    const status = outcome?.outcome ?? 'silent';
    if (status === 'update') {
      postToMainChat(
        monitor.chatId,
        // The tool calls stay in the check transcript; the update is the answer.
        appendWidget(
          stripWidgets(answer.content, 'tool_call'),
          'monitor_check',
          { id: checkId, monitorId: monitor.id, checkChatId: chatId },
        ),
        headlessAnswerMetadata(answer, run),
      );
    }
    finishCheck(monitor.id, checkId, {
      status,
      outcomeReason: outcome?.reason ?? null,
      noOutcome: !outcome,
      modelStats: answer.modelStats ?? null,
      filesChanged: answer.filesChanged,
    });
    return status;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    try {
      await persistHeadlessFailure({
        chatId,
        aiMessageId,
        assistantRowReady,
        content: `**Monitor check failed:** ${error}`,
      });
    } catch {
      // Best-effort
    }
    try {
      await closeHeadlessChat(chatId, { lastRunStatus: 'errored' });
    } catch {
      // Best-effort
    }
    finishCheck(monitor.id, checkId, { status: 'error', error });
    return 'error';
  } finally {
    takeCheckOutcome(checkId);
    running.delete(monitor.id);
  }
}

/**
 * Run one check and wait for it (the scheduled path). A fire with nothing to
 * do returns null; a refused user-started check throws
 * `MonitorCheckUnavailableError` (or `MonitorNotFoundError`).
 */
export async function runMonitorCheck(
  monitorId: string,
  trigger: CheckTrigger,
): Promise<{ checkId: string; status: CheckResult } | null> {
  const begun = beginCheck(monitorId, trigger);
  if (!begun || !('monitor' in begun)) return begun;
  const status = await executeCheck(begun.monitor, begun.checkId, begun.chatId);
  return { checkId: begun.checkId, status };
}

/**
 * Start a check without waiting for it ("Check now", a new monitor's first
 * check). Refusals throw before anything runs, as for `runMonitorCheck`.
 */
export function startMonitorCheck(
  monitorId: string,
  trigger: Exclude<CheckTrigger, 'cron' | 'once'>,
): { checkId: string; status: 'running' | 'skipped' } {
  const begun = beginCheck(monitorId, trigger)!;
  if (!('monitor' in begun)) return begun;
  void executeCheck(begun.monitor, begun.checkId, begun.chatId).catch((err) =>
    console.error('[monitors] check failed outside its handler:', err),
  );
  return { checkId: begun.checkId, status: 'running' };
}
