'use client';

import { useEffect, useState } from 'react';
import ChatWindow from '@/components/ChatWindow';
import EmbedBridgeProvider from '@/lib/browserExtension/EmbedBridgeProvider';
import { useMarkChatSeen } from '@/lib/hooks/api/useActiveRuns';
import { SIGNED_OUT_EVENT } from '@/lib/api/client';
import { useSession } from '@/lib/hooks/api/useSession';
import { hydrateSettingsFromDb } from '@/lib/settings/persist';

/** The chat inside the browser extension's sidebar: no app chrome. */
export default function EmbedChat({
  chatId,
  allowAnyParentOrigin,
}: {
  chatId?: string;
  allowAnyParentOrigin: boolean;
}) {
  const markSeen = useMarkChatSeen();
  const { data: session } = useSession();
  const signedOut = session?.authenticated === false;

  // The bridge answers the shell before sign-in and queues what it sends. The
  // chat waits for the settings, which it reads as it mounts. It then
  // stays through a lost session, for the draft, but not through a sign-out.
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (signedOut) return;
    let active = true;
    void hydrateSettingsFromDb().then(() => active && setOpened(true));
    return () => {
      active = false;
    };
  }, [signedOut]);
  useEffect(() => {
    const close = () => setOpened(false);
    window.addEventListener(SIGNED_OUT_EVENT, close);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, close);
  }, []);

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
      {opened && <ChatWindow key={chatId ?? 'new'} id={chatId} />}
    </EmbedBridgeProvider>
  );
}
