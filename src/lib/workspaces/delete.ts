import db from '@/lib/db';
import {
  workspaces,
  workspaceSystemPrompts,
  mcpServerWorkspaces,
  chats,
  memories,
} from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { deleteScopeFiles } from './files';
import { deleteForWorkspace as deleteHistoryForWorkspace } from '@/lib/history/service';
import { detachWorkspaceMonitors } from '@/lib/monitors/service';
import { postMonitorNotice } from '@/lib/monitors/mainChat';

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  await db
    .delete(workspaceSystemPrompts)
    .where(eq(workspaceSystemPrompts.workspaceId, workspaceId))
    .execute();
  deleteScopeFiles({ kind: 'workspace', id: workspaceId });
  await db
    .delete(mcpServerWorkspaces)
    .where(eq(mcpServerWorkspaces.workspaceId, workspaceId))
    .execute();

  // Documents the workspace owns go with it — unlike the chats below, they have
  // no life outside it.
  deleteHistoryForWorkspace(workspaceId);

  // Detach chats from workspace (don't delete the chats themselves)
  await db
    .update(chats)
    .set({ workspaceId: null })
    .where(eq(chats.workspaceId, workspaceId))
    .execute();
  for (const monitor of detachWorkspaceMonitors(workspaceId)) {
    postMonitorNotice(
      monitor,
      { from: { status: 'active' }, to: { status: 'paused' } },
      monitor.statusReason ?? '',
    );
  }

  // Detach memories from workspace (don't delete them)
  await db
    .update(memories)
    .set({ workspaceId: null })
    .where(eq(memories.workspaceId, workspaceId))
    .execute();

  await db.delete(workspaces).where(eq(workspaces.id, workspaceId)).execute();
}
