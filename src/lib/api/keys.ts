import type { ChatsFilter } from '@/lib/hooks/api/useChats';
import type { HistoryType } from '@/lib/history/service';
import type { FileScope } from '@/lib/workspaces/types';

type ChatsSearchFilter = Omit<ChatsFilter, 'pinned' | 'scheduled'>;

// Namespace roots — scoped key factories build on these so reads and
// invalidations share a single source of truth.
const SKILLS_NS = ['skills'] as const;
const MEMORIES_NS = ['memories'] as const;
const ARTIFACTS_NS = ['artifacts'] as const;
const MESSAGES_NS = ['messages'] as const;

// Under the owner's key, so invalidating a workspace refreshes its files too.
const filesKey = (scope: FileScope) =>
  [
    scope.kind === 'workspace' ? 'workspaces' : 'chats',
    scope.id,
    'files',
  ] as const;

export const qk = {
  session: ['session'] as const,
  config: ['config'] as const,
  settings: ['settings'] as const,
  models: ['models'] as const,
  openAICompatibleProviders: ['openai-compatible-providers'] as const,
  openAICompatibleProvider: (id: string) =>
    ['openai-compatible-providers', id] as const,
  tools: ['tools'] as const,
  voices: ['tts', 'voices'] as const,
  extensionRelease: ['browser-extension', 'release'] as const,
  workspaces: (archived?: boolean) => ['workspaces', { archived }] as const,
  workspace: (id: string) => ['workspaces', id] as const,
  files: filesKey,
  fileContent: (scope: FileScope, fileId: string) =>
    [...filesKey(scope), fileId, 'content'] as const,
  workspaceMemory: (id: string) => ['workspaces', id, 'memory'] as const,
  workspaceSysPrompts: (id: string) =>
    ['workspaces', id, 'system-prompts'] as const,
  systemPrompts: ['system-prompts'] as const,
  skillsRoot: SKILLS_NS,
  skills: (workspaceId?: string | null, enabledOnly?: boolean) =>
    [...SKILLS_NS, { workspaceId, enabledOnly }] as const,
  memoriesRoot: MEMORIES_NS,
  memories: (workspaceId?: string | null) =>
    [...MEMORIES_NS, { workspaceId }] as const,
  mcpServers: ['mcp-servers'] as const,
  mcpServer: (id: string) => ['mcp-servers', id] as const,
  mcpServerTools: (id: string) => ['mcp-servers', id, 'tools'] as const,
  mcpServerWorkspaces: (id: string) =>
    ['mcp-servers', id, 'workspaces'] as const,
  workflows: ['workflows'] as const,
  workflow: (id: string) => ['workflows', id] as const,
  workflowSchedules: (id: string) => ['workflows', id, 'schedules'] as const,
  schedules: ['schedules'] as const,
  schedule: (id: string) => ['schedules', id] as const,
  monitorsRoot: ['monitors'] as const,
  monitors: ['monitors', 'list'] as const,
  // Under the monitor's key, so invalidating a monitor refreshes them too.
  monitor: (id: string) => ['monitors', id] as const,
  monitorChecks: (id: string) => ['monitors', id, 'checks'] as const,
  monitorRevisions: (id: string) => ['monitors', id, 'revisions'] as const,
  monitorProposal: (id: string, proposalId: string) =>
    ['monitors', id, 'proposals', proposalId] as const,
  chatsRoot: ['chats'] as const,
  chatsInfiniteRoot: ['chats', 'infinite'] as const,
  chatsInfinite: (filter: ChatsFilter) =>
    ['chats', 'infinite', filter] as const,
  chatSearchRoot: ['chats', 'search'] as const,
  chatSearch: (q: string, filter: ChatsSearchFilter) =>
    ['chats', 'search', q, filter] as const,
  chatLlmSearch: (query: string, filter: ChatsSearchFilter) =>
    ['chats', 'search', 'llm', query, filter] as const,
  messagesRoot: MESSAGES_NS,
  message: (id: string) => [...MESSAGES_NS, id] as const,
  messageDeletionPreview: (chatId: string, messageId: string) =>
    [...MESSAGES_NS, 'deletion-preview', chatId, messageId] as const,
  activeRuns: ['active-runs'] as const,
  notifications: ['notifications'] as const,
  widgets: ['widgets'] as const,
  // Mutation keys: what this page is changing or refreshing right now.
  widgetChanges: ['widgets', 'change'] as const,
  widgetRefreshes: ['widgets', 'refresh'] as const,
  artifactsRoot: ARTIFACTS_NS,
  artifacts: (chatId: string) => [...ARTIFACTS_NS, { chatId }] as const,
  workspaceArtifacts: (workspaceId: string) =>
    [...ARTIFACTS_NS, { workspaceId }] as const,
  allArtifacts: (filter: { workspaceIds?: string[]; type?: HistoryType }) =>
    [...ARTIFACTS_NS, { all: true, filter }] as const,
  artifact: (id: string) => [...ARTIFACTS_NS, id] as const,
  artifactSource: (id: string, version?: number) =>
    [...ARTIFACTS_NS, id, 'source', version] as const,
};
