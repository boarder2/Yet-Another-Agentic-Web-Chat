'use client';

import { useEffect } from 'react';
import ChatWindow from '@/components/ChatWindow';
import EmbedBridgeProvider from '@/lib/browserExtension/EmbedBridgeProvider';
import { useMarkChatSeen } from '@/lib/hooks/api/useActiveRuns';

/** The chat inside the browser extension's sidebar: no app chrome. */
export default function EmbedChat({
  chatId,
  allowAnyParentOrigin,
}: {
  chatId?: string;
  allowAnyParentOrigin: boolean;
}) {
  const markSeen = useMarkChatSeen();

  useEffect(() => {
    if (chatId) markSeen.mutate(chatId);
    // markSeen is stable; only re-run when the chat changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  return (
    <EmbedBridgeProvider
      chatId={chatId}
      allowAnyParentOrigin={allowAnyParentOrigin}
    >
      <ChatWindow key={chatId ?? 'new'} id={chatId} />
    </EmbedBridgeProvider>
  );
}
