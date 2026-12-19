/**
 * The data shapes that make up the consolidated chat stream state. Defined in
 * the streaming module (not a component) so the pure reducer and the UI both
 * depend on the same source of truth — the reducer never imports from
 * `@/components`. `ModelStats`/`TokenUsage` live in {@link ./events} (the wire
 * vocabulary's single source of truth) and are re-exported here for convenience.
 */
import type { Document } from '@langchain/core/documents';
import type { ModelStats } from './events';
import type { AgentModelConfigAudit } from '@/lib/search/agentRunConfig';
import type { MonitorChangeApprovalPayload } from '@/lib/monitors/changes';

export type { ModelStats, TokenUsage } from './events';
export type { AgentModelConfigAudit } from '@/lib/search/agentRunConfig';

export interface File {
  fileName: string;
  fileExtension: string;
  fileId: string;
}

export interface ImageAttachment {
  imageId: string;
  fileName: string;
  mimeType: string;
}

export type CompactionData = {
  summary: string;
  compactedMessageCount: number;
  tokensBefore: number;
  tokensAfter: number;
  compactedAt: string;
};

export type Message = {
  messageId: string;
  chatId: string;
  createdAt: Date;
  content: string;
  role: 'user' | 'assistant' | 'compaction';
  suggestions?: string[];
  sources?: Document[];
  modelStats?: ModelStats;
  /** Effective Chat/System/panel model settings used for this completed turn. */
  modelConfig?: AgentModelConfigAudit;
  searchQuery?: string;
  searchUrl?: string;
  expandedThinkBoxes?: Set<string>;
  usedLocation?: boolean;
  usedPersonalization?: boolean;
  images?: ImageAttachment[];
  /** A browser page the user attached to this message. */
  pageCapture?: { url: string; title: string; truncated: boolean };
  compaction?: CompactionData;
  invokedSkills?: string[];
  /** Set when this row was written by an in-flight run. 'interrupted' means the
   *  server was restarted before the run completed. */
  runStatus?: 'running' | 'interrupted' | 'cancelled' | 'errored';
};

export type PendingExecution = {
  executionId: string;
  code: string;
  description?: string;
  toolCallId?: string;
  status: 'pending' | 'approved' | 'denied' | 'completed' | 'cancelled';
  result?: {
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    timedOut?: boolean;
    oomKilled?: boolean;
    denied?: boolean;
  };
};

export type PendingQuestion = {
  questionId: string;
  question: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
  allowFreeformInput?: boolean;
  context?: string;
  toolCallId?: string;
  createdAt?: number;
  status: 'pending' | 'answered' | 'skipped' | 'timed_out' | 'cancelled';
  response?: {
    selectedOptions?: string[];
    freeformText?: string;
  };
};

export type PendingEditApproval = {
  approvalId: string;
  toolCallId?: string;
  action: 'edit' | 'create';
  workspaceId: string;
  fileId?: string;
  file: string;
  oldString?: string;
  newString?: string;
  content?: string;
  replaceAll?: boolean;
  occurrences?: number;
  workspaceAutoAccept: boolean;
  fileAutoAccept: number | null;
  createdAt?: number;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
};

export type PendingSkillEditApproval = {
  approvalId: string;
  toolCallId?: string;
  action: 'create' | 'update' | 'delete';
  name: string;
  oldDescription: string;
  newDescription: string;
  oldContent: string;
  newContent: string;
  scope: 'global' | 'workspace';
  newScope?: 'global' | 'workspace';
  oldDisableModelInvocation?: boolean;
  disableModelInvocation?: boolean;
  workspaceId?: string | null;
  skillId?: string;
  createdAt?: number;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
};

export type PendingScheduleChangeApproval = {
  approvalId: string;
  toolCallId?: string;
  action: 'create' | 'update' | 'delete' | 'run_now';
  scheduleId: string;
  workflowId: string;
  name: string;
  prompt: string;
  cron: string;
  timezone?: string | null;
  scheduleSummary: string;
  chatModel: { provider: string; name: string };
  systemModel?: { provider: string; name: string } | null;
  enabled: boolean;
  createdAt?: number;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
};

export type PendingMonitorChangeApproval = MonitorChangeApprovalPayload & {
  approvalId: string;
  toolCallId?: string;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
};

export type PendingMcpApproval = {
  approvalId: string;
  toolCallId?: string;
  serverId?: string;
  serverName: string;
  toolName: string;
  namespacedName: string;
  description: string;
  arguments: Record<string, unknown>;
  createdAt?: number;
  status: 'pending' | 'approved' | 'denied' | 'cancelled';
};
