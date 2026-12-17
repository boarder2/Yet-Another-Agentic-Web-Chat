import { loadChatHistory } from '@/lib/chat/history';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/models/presets';

/**
 * Share of the chat model's context window a monitor main chat's history may
 * fill, at compaction's ~4 characters per token. Updates grow the chat with no
 * one there to compact it, and storage holds the long-term state.
 */
const HISTORY_SHARE = 0.25;

/**
 * History for any turn that reads a monitor's main chat — a check or the
 * user's own turn — so both see the same bounded window.
 */
export function monitorChatHistory(
  chatId: string,
  contextWindowSize: number | undefined,
  excludeMessageId?: string,
) {
  return loadChatHistory(chatId, {
    excludeMessageId,
    budgetChars:
      (contextWindowSize ?? DEFAULT_CONTEXT_WINDOW) * HISTORY_SHARE * 4,
  });
}
