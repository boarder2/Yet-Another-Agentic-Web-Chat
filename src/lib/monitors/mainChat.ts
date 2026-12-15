/**
 * Writer-authored entries in a monitor's main chat: updates, notices, and
 * proposals. Each is an assistant row with no prompt of its own, and each
 * marks the chat unread.
 */

import crypto from 'crypto';
import { eq, sql } from 'drizzle-orm';
import db from '@/lib/db';
import { chats, messages } from '@/lib/db/schema';
import { computeSanitizedContent } from '@/lib/db/sanitizedContent';
import {
  appendWidget,
  type MonitorNoticePayload,
} from '@/lib/widgets/envelope';
import type { Monitor } from './service';

/** Append an assistant row to a main chat and mark the chat unread. */
export function postToMainChat(
  chatId: string,
  content: string,
  metadata: Record<string, unknown> = {},
): string {
  const messageId = crypto.randomBytes(7).toString('hex');
  db.transaction((tx) => {
    tx.insert(messages)
      .values({
        content,
        sanitizedContent: computeSanitizedContent(content),
        chatId,
        messageId,
        role: 'assistant',
        metadata: JSON.stringify({ createdAt: new Date(), ...metadata }),
      })
      .run();
    // Unread needs a run status; a main chat nobody has talked in has none.
    tx.update(chats)
      .set({
        lastRunViewed: 0,
        lastRunStatus: sql`coalesce(${chats.lastRunStatus}, 'completed')`,
      })
      .where(eq(chats.id, chatId))
      .run();
  });
  return messageId;
}

/** Record a change applied without the user (agent or system) for them to review or undo. */
export function postMonitorNotice(
  monitor: Monitor,
  change: MonitorNoticePayload['change'],
  reason: string,
  checkId?: string,
): string {
  return postToMainChat(
    monitor.chatId,
    appendWidget<MonitorNoticePayload>('', 'monitor_notice', {
      id: `${monitor.id}:${monitor.revision}`,
      monitorId: monitor.id,
      revision: monitor.revision,
      change,
      reason,
      ...(checkId && { checkId }),
    }),
  );
}

/** Surface a proposal for the user to accept or decline. */
export function postMonitorProposal(
  monitor: Monitor,
  proposalId: string,
): string {
  return postToMainChat(
    monitor.chatId,
    appendWidget('', 'monitor_proposal', {
      id: proposalId,
      monitorId: monitor.id,
    }),
  );
}
