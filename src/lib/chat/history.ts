import {
  BaseMessage,
  HumanMessage,
  SystemMessage,
} from '@langchain/core/messages';
import { getChatMessages, getCompactionRows } from '@/lib/db/queries';
import { buildHistoryFromDb } from '@/lib/utils/buildHistory';
import { stripWidgets } from '@/lib/widgets/envelope';

/**
 * A chat's history to replay: its latest compaction summary, if any, then the
 * messages after it. With `budgetChars`, rows with nothing but widgets are
 * dropped and only the newest messages that fit beside the summary are kept,
 * then as much of their tool evidence as still fits.
 */
export async function loadChatHistory(
  chatId: string,
  opts: { excludeMessageId?: string; budgetChars?: number } = {},
): Promise<BaseMessage[]> {
  const checkpoint = (await getCompactionRows(chatId)).at(-1);
  const compactedUpTo = checkpoint
    ? (JSON.parse((checkpoint.metadata as string) || '{}').compactedUpTo as
        number | undefined)
    : undefined;
  // compactedUpTo is the auto-increment id; legacy compactions stored a UUID
  // messageId, which would drop every row, so those are ignored.
  const summary =
    checkpoint?.content &&
    typeof compactedUpTo === 'number' &&
    compactedUpTo >= 0
      ? checkpoint.content
      : undefined;

  let rows = (await getChatMessages(chatId, { includeSystem: true })).filter(
    (m) =>
      m.messageId !== opts.excludeMessageId &&
      (summary === undefined || m.id > compactedUpTo!),
  );
  if (opts.budgetChars !== undefined) {
    let budget = opts.budgetChars - (summary?.length ?? 0);
    // A user row may be images alone; only assistant rows can be bare widgets.
    const turns = rows.filter(
      (m) =>
        m.role === 'user' ||
        (m.role === 'assistant' && stripWidgets(m.content).trim()),
    );
    let start = turns.length;
    while (start > 0 && turns[start - 1].content.length <= budget) {
      budget -= turns[--start].content.length;
    }
    const kept = new Set(turns.slice(start));
    const keptIds = new Set([...kept].map((m) => m.messageId));
    // Tool evidence (up to 64 KB a row) only fills what the conversation
    // leaves, newest first, so one large output cannot crowd out the turns.
    for (const m of rows.filter((r) => r.role === 'system').reverse()) {
      const { parentMessageId } = JSON.parse(
        (m.metadata as string) || '{}',
      ) as { parentMessageId?: string };
      if (
        parentMessageId &&
        keptIds.has(parentMessageId) &&
        m.content.length <= budget
      ) {
        budget -= m.content.length;
        kept.add(m);
      }
    }
    rows = rows.filter((m) => kept.has(m));
  }

  const history = buildHistoryFromDb(rows);
  // Monitor updates are assistant rows with no prompt, and the budget can drop
  // the question before an answer; some providers (Gemini) reject a
  // conversation that opens with the model.
  if (history.length && !HumanMessage.isInstance(history[0])) {
    history.unshift(new HumanMessage('[The conversation so far:]'));
  }
  return summary
    ? [
        new SystemMessage(
          `[Previous conversation summary — compressed older messages. The verbatim messages that follow are more recent and more authoritative. Prefer them when they conflict.]:\n${summary}`,
        ),
        ...history,
      ]
    : history;
}
