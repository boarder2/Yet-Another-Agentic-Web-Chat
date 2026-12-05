import db from '@/lib/db';
import { chats, messages } from '@/lib/db/schema';
import { and, asc, eq, gte, lt } from 'drizzle-orm';
import { listForMessages as listArtifactsForMessages } from '@/lib/artifacts/service';
import { listForMessages as listImagesForMessages } from '@/lib/generatedImages/service';
import { getRunByChatId } from '@/lib/runs/runHub';
import { truncateFrom } from './truncate';

/** Entries the confirmation dialog lists before collapsing the remainder. */
const PREVIEW_LIMIT = 8;

export type DeletionItem = {
  kind: 'message' | 'artifact' | 'image';
  id: string;
  label: string;
};

export interface DeletionPreview {
  items: DeletionItem[];
  /** How many deletable entries the cap hid. */
  more: number;
  /** The chat-scoped artifacts the delete destroys outright. */
  artifactIds: string[];
}

export type DeletionRejection =
  /** No such message, or no such chat. */
  | 'not_found'
  /** Only the person's own messages are deletable. */
  | 'not_deletable'
  /** The conversation's opening message — delete the chat instead. */
  | 'first_message'
  /** A run is live or paused for this chat. */
  | 'run_active';

export type DeletionOutcome =
  | { ok: true; preview: DeletionPreview }
  | { ok: false; reason: DeletionRejection };

/** The HTTP contract every route exposing a rejection shares. */
export const DELETION_REJECTIONS: Record<
  DeletionRejection,
  { status: number; error: string }
> = {
  not_found: { status: 404, error: 'Message not found' },
  not_deletable: {
    status: 400,
    error: 'Only your own messages can be deleted',
  },
  first_message: {
    status: 400,
    error:
      'The first message cannot be deleted — delete the conversation instead',
  },
  run_active: {
    status: 409,
    error: 'A response is still running — stop it first',
  },
};

type Row = typeof messages.$inferSelect;

const snippet = (content: string): string => {
  const line = content.trim().split('\n')[0]?.trim() ?? '';
  if (!line) return '(empty message)';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
};

/**
 * Deleting a message truncates it and everything after it, exactly like editing
 * one, so no turn survives detached from the context it was built on.
 */
function resolveTarget(
  chatId: string,
  messageId: string,
): Row | DeletionRejection {
  const chat = db
    .select({ activeRunMessageId: chats.activeRunMessageId })
    .from(chats)
    .where(eq(chats.id, chatId))
    .get();
  if (!chat) return 'not_found';

  const target = db
    .select()
    .from(messages)
    .where(and(eq(messages.chatId, chatId), eq(messages.messageId, messageId)))
    .get();
  if (!target) return 'not_found';
  if (target.role !== 'user') return 'not_deletable';

  const earlier = db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.chatId, chatId),
        eq(messages.role, 'user'),
        lt(messages.id, target.id),
      ),
    )
    .get();
  if (!earlier) return 'first_message';

  // The durable marker is what refuses compaction for the same class of
  // mutation; the process-local hub alone would miss a run that outlived a
  // restart or an eviction, and truncating under one strands its resume.
  const run = getRunByChatId(chatId);
  const hubRunLive =
    run && (run.status === 'running' || run.status === 'awaiting_user');
  if (chat.activeRunMessageId || hubRunLive) return 'run_active';

  return target;
}

const rowsFrom = (chatId: string, fromId: number): Row[] =>
  db
    .select()
    .from(messages)
    .where(and(eq(messages.chatId, chatId), gte(messages.id, fromId)))
    .orderBy(asc(messages.id))
    .all();

function previewOf(rows: Row[]): DeletionPreview {
  const ids = rows.map((row) => row.messageId);
  const artifacts = listArtifactsForMessages(ids);
  const images = listImagesForMessages(ids);
  // Tool context and compaction summaries go with the truncation but are not
  // part of the conversation the person reads, so the dialog does not list them.
  const conversation = rows.filter(
    (row) => row.role === 'user' || row.role === 'assistant',
  );

  // The generated history leads: losing a page or an image is the surprising
  // part of deleting a message, so the cap must never hide it.
  const items: DeletionItem[] = [
    ...artifacts.map((artifact) => ({
      kind: 'artifact' as const,
      id: artifact.id,
      label: artifact.title,
    })),
    ...images.map((image) => ({
      kind: 'image' as const,
      id: image.id,
      label: image.prompt,
    })),
    ...conversation.map((row) => ({
      kind: 'message' as const,
      id: row.messageId,
      // Sanitized so a widget-fence opening never shows raw JSON; the column
      // is nullable on pre-migration rows.
      label: snippet(row.sanitizedContent ?? row.content),
    })),
  ];

  return {
    items: items.slice(0, PREVIEW_LIMIT),
    more: Math.max(0, items.length - PREVIEW_LIMIT),
    artifactIds: artifacts.map((artifact) => artifact.id),
  };
}

/** What deleting this message would remove, removing nothing. */
export function previewDeletion(
  chatId: string,
  messageId: string,
): DeletionOutcome {
  const target = resolveTarget(chatId, messageId);
  if (typeof target === 'string') return { ok: false, reason: target };
  return { ok: true, preview: previewOf(rowsFrom(chatId, target.id)) };
}

/**
 * Truncate the conversation from this user message onward, taking the turns'
 * chat-scoped artifacts and generated images with it.
 */
export function deleteFrom(chatId: string, messageId: string): DeletionOutcome {
  const target = resolveTarget(chatId, messageId);
  if (typeof target === 'string') return { ok: false, reason: target };

  const preview = previewOf(rowsFrom(chatId, target.id));
  truncateFrom(chatId, target.id);
  return { ok: true, preview };
}
