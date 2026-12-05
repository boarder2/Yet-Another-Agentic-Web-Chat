'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';
import type { DeletionPreview } from '@/lib/chat/messageDeletion';

/** What deleting this message would remove — fetched only while the dialog is open. */
export function useMessageDeletionPreview(
  chatId: string,
  messageId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: qk.messageDeletionPreview(chatId, messageId),
    queryFn: () =>
      apiFetch<DeletionPreview>(
        `/api/chats/${chatId}/messages/${messageId}/preview`,
      ),
    enabled: enabled && !!chatId && !!messageId,
    // The list must reflect turns that finished after the dialog was last open.
    staleTime: 0,
  });
}

/** Truncates the conversation from a message onward, with its generated history. */
export function useDeleteMessageFrom() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      chatId,
      messageId,
    }: {
      chatId: string;
      messageId: string;
    }) =>
      apiFetch<{ artifactIds: string[] }>(
        `/api/chats/${chatId}/messages/${messageId}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.messagesRoot });
      qc.invalidateQueries({ queryKey: qk.artifactsRoot });
      // Message counts are rendered on every chat row.
      qc.invalidateQueries({ queryKey: qk.chatsInfiniteRoot });
      qc.invalidateQueries({ queryKey: qk.chatSearchRoot });
    },
  });
}
