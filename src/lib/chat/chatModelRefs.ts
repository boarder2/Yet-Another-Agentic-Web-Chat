import { eq } from 'drizzle-orm';
import db from '@/lib/db';
import { chats } from '@/lib/db/schema';
import { decodeAgentRunConfig } from '@/lib/search/agentRunConfig';
import type { ModelRef } from '@/lib/providers/resolveModels';

/** The model refs of a chat's live run — what automations created from it inherit. */
export async function resolveChatModelRefs(
  chatId: string | undefined,
): Promise<{ chatModel: ModelRef; systemModel: ModelRef | null } | null> {
  if (!chatId) return null;
  const chat = await db.query.chats.findFirst({
    where: eq(chats.id, chatId),
  });
  if (!chat?.activeRunConfigSnapshot) return null;
  try {
    const config = decodeAgentRunConfig(chat.activeRunConfigSnapshot);
    return {
      chatModel: config.chatModelRef,
      systemModel: config.systemModelRef,
    };
  } catch {
    return null;
  }
}
