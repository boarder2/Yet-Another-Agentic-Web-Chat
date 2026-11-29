'use client';

import ChatWindow from '@/components/ChatWindow';
import { useWideWidth } from '@/components/Layout';
import { cn } from '@/lib/utils';
import { workspaceTabTitle } from '@/lib/tabTitle';
import { useWorkspace } from '@/lib/hooks/api/useWorkspaces';
import { useEffect } from 'react';
import { useParams } from 'next/navigation';
import { useMarkChatSeen } from '@/lib/hooks/api/useActiveRuns';

export default function Page() {
  const params = useParams<{ id: string; chatId: string }>();
  const { id, chatId } = params;
  const wide = useWideWidth();
  const markSeen = useMarkChatSeen();
  // The workspace layout's own title, which the shell's query already caches:
  // switching chats changes no route tree, so this page hands the tab back.
  const { data: workspace } = useWorkspace(id);

  useEffect(() => {
    markSeen.mutate(chatId);
    // markSeen is stable; only re-run when the chat changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  return (
    // `--chat-ml` pins the column instead of centring it while an artifact
    // panel is docked, so its text doesn't slide as the panel is dragged.
    <div className={cn(!wide && 'max-w-5xl mx-4 lg:ml-(--chat-ml) lg:mr-auto')}>
      <ChatWindow
        key={chatId}
        id={chatId}
        workspaceId={id}
        tabTitle={
          workspace?.name ? workspaceTabTitle(workspace.name) : undefined
        }
      />
    </div>
  );
}
