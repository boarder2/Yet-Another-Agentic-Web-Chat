import type { MonitorChangeApprovalPayload } from '@/lib/monitors/changes';
import { pageReadRequest } from '@/lib/browserExtension/protocol';
import type {
  PendingEditApproval,
  PendingExecution,
  PendingMcpApproval,
  PendingQuestion,
  PendingScheduleChangeApproval,
  PendingSkillEditApproval,
} from './chatState';
import type { ChatStreamState, LocalAction } from './reducer';

type SeedApprovals = Extract<LocalAction, { type: 'seed_approvals' }>;

/** One unresolved approval, as `/api/approvals/pending` returns it. */
export interface PendingApprovalRecord {
  approvalId: string;
  messageId: string;
  toolKind: string;
  payload: Record<string, unknown>;
}

/** Every approval the chat state holds, by id, with its status. */
export function approvalStatuses(state: ChatStreamState): Map<string, string> {
  return new Map<string, string>([
    ...Object.values(state.pendingQuestions)
      .flat()
      .map((q) => [q.questionId, q.status] as const),
    ...Object.values(state.pendingExecutions)
      .flat()
      .map((e) => [e.executionId, e.status] as const),
    ...[
      state.pendingEditApprovals,
      state.pendingSkillEditApprovals,
      state.pendingScheduleChangeApprovals,
      state.pendingMonitorChangeApprovals,
      state.pendingMcpApprovals,
    ]
      .flatMap((slice) => Object.values(slice).flat())
      .map((a) => [a.approvalId, a.status] as const),
    ...Object.entries(state.pageReads).map(
      ([approvalId, read]) => [approvalId, read.status] as const,
    ),
  ]);
}

/**
 * Restore prompts from the database, one action per message. The bucket key
 * MUST match the SSE-replay path, which keys by the running assistant message
 * id, not the user message id approval records carry: another key would put the
 * same approvals in a second bucket, defeating the reducer's dedup and
 * double-counting the queue.
 */
export function seedApprovalActions(
  pending: PendingApprovalRecord[],
  runningAssistantId: string | undefined,
): SeedApprovals[] {
  const seeds = new Map<string, SeedApprovals>();
  for (const { approvalId, messageId, toolKind, payload: p } of pending) {
    const key = runningAssistantId ?? messageId;
    const seed = seeds.get(key) ?? { type: 'seed_approvals', messageId: key };
    seeds.set(key, seed);
    // Payloads were written by the server as the matching pending shape.
    const restored = { ...p, status: 'pending' as const };
    switch (toolKind) {
      case 'ask_user':
        (seed.questions ??= []).push({
          ...(restored as unknown as PendingQuestion),
          questionId: approvalId,
        });
        break;
      case 'code_execution':
        (seed.executions ??= []).push({
          ...(restored as unknown as PendingExecution),
          executionId: approvalId,
        });
        break;
      case 'workspace_edit':
      case 'workspace_create':
        (seed.editApprovals ??= []).push({
          ...(restored as unknown as PendingEditApproval),
          approvalId,
        });
        break;
      case 'skill_edit':
        (seed.skillEditApprovals ??= []).push({
          ...(restored as unknown as PendingSkillEditApproval),
          approvalId,
        });
        break;
      case 'schedule_change':
        (seed.scheduleChangeApprovals ??= []).push({
          ...(restored as unknown as PendingScheduleChangeApproval),
          timezone: (p.timezone as string | null | undefined) ?? null,
          systemModel:
            (p.systemModel as PendingScheduleChangeApproval['systemModel']) ??
            null,
          approvalId,
        });
        break;
      case 'monitor_change':
        (seed.monitorChangeApprovals ??= []).push({
          ...(p as unknown as MonitorChangeApprovalPayload),
          approvalId,
          status: 'pending',
        });
        break;
      case 'mcp_tool':
        (seed.mcpApprovals ??= []).push({
          ...(restored as unknown as PendingMcpApproval),
          arguments: (p.arguments ?? {}) as Record<string, unknown>,
          approvalId,
        });
        break;
      case 'page_read':
        (seed.pageReads ??= []).push(pageReadRequest(approvalId, p));
        break;
    }
  }
  return [...seeds.values()];
}
