import type { ToolContext } from '@/lib/tools/toolContext';
import type { FileScope } from '@/lib/workspaces/types';

/**
 * One family of file tools (`<prefix>_ls`, `<prefix>_read`, ...) over one file
 * scope. Every family shares the same tool code; workspace files go through the
 * workspace's approval policy and need an interactive session, while chat-owned
 * files (monitor storage) are always auto-accepted.
 */
export interface FileToolFamily {
  prefix: 'workspace' | 'monitor';
  /** The scope a tool call reads and writes; null when the run has none. */
  scope: (context: ToolContext) => FileScope | null;
  /** Adds `<prefix>_delete_file`; listings then carry each file's sha, its CAS token. */
  deletable: boolean;
}

export const workspaceFamily: FileToolFamily = {
  prefix: 'workspace',
  scope: ({ workspaceId }) =>
    workspaceId ? { kind: 'workspace', id: workspaceId } : null,
  deletable: false,
};

/** Monitor storage: files owned by the chat `chatId` resolves for the call. */
export function monitorFamily(
  chatId: (context: ToolContext) => string | null | undefined,
): FileToolFamily {
  return {
    prefix: 'monitor',
    scope: (context) => {
      const id = chatId(context);
      return id ? { kind: 'chat', id } : null;
    },
    deletable: true,
  };
}
