import db from '@/lib/db';
import {
  approvalRequests,
  messages,
  runEvents,
  ttsNarrations,
} from '@/lib/db/schema';
import { and, eq, gte, inArray } from 'drizzle-orm';
import { deleteForMessages as deleteHistoryForMessages } from '@/lib/history/service';

/**
 * Delete every row of this chat at `fromId` onward — editing a message and
 * deleting one both truncate through here, so neither can drift from the other.
 * The per-message records those turns produced go with them: persisted run
 * events, cached narration, approval requests (including their typed
 * responses), and the chat-scoped artifacts and generated images anchored to
 * their assistant rows.
 *
 * The history cleanup opens its own transactions, so it runs after this one
 * rather than nesting inside it.
 */
export function truncateFrom(chatId: string, fromId: number): void {
  const dropped = db.transaction((tx) => {
    const rows = tx
      .delete(messages)
      .where(and(eq(messages.chatId, chatId), gte(messages.id, fromId)))
      .returning({ messageId: messages.messageId })
      .all();

    const ids = rows.map((row) => row.messageId);
    if (ids.length > 0) {
      tx.delete(runEvents).where(inArray(runEvents.messageId, ids)).run();
      tx.delete(ttsNarrations)
        .where(inArray(ttsNarrations.messageId, ids))
        .run();
      tx.delete(approvalRequests)
        .where(inArray(approvalRequests.messageId, ids))
        .run();
    }
    return ids;
  });

  deleteHistoryForMessages(dropped);
}
