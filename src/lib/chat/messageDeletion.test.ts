import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { asc, eq, inArray } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import * as schema from '@/lib/db/schema';

const mocks = vi.hoisted(() => ({
  run: undefined as { status: string } | undefined,
}));

const sqlite = new Database(':memory:');
sqlite.pragma('foreign_keys = ON');
const testDb = drizzle(sqlite, { schema });
const dataDir = mkdtempSync(join(tmpdir(), 'yaawc-message-deletion-'));

let chatSequence = 0;
let messageSequence = 0;

const insertChat = (options: { activeRunMessageId?: string } = {}) => {
  const chatId = `chat-${++chatSequence}`;
  testDb
    .insert(schema.chats)
    .values({
      id: chatId,
      title: chatId,
      createdAt: Date.now(),
      focusMode: 'webSearch',
      activeRunMessageId: options.activeRunMessageId ?? null,
    })
    .run();
  return chatId;
};

const insertMessage = (
  chatId: string,
  role: 'user' | 'assistant' | 'system' | 'compaction',
  content: string,
) => {
  const messageId = `msg-${++messageSequence}`;
  testDb
    .insert(schema.messages)
    .values({ content, chatId, messageId, role })
    .run();
  return messageId;
};

/** Versions are given oldest first, as the agent writes them. */
const insertArtifact = (options: {
  chatId: string;
  title: string;
  versions: Array<{ messageId: string }>;
  workspaceId?: string;
}) => {
  const id = `artifact-${options.title}`;
  testDb
    .insert(schema.artifacts)
    .values({
      id,
      chatId: options.chatId,
      workspaceId: options.workspaceId ?? null,
      title: options.title,
    })
    .run();
  options.versions.forEach(({ messageId }, index) => {
    testDb
      .insert(schema.artifactVersions)
      .values({
        id: `${id}-v${index + 1}`,
        artifactId: id,
        messageId,
        version: index + 1,
        content: `<html>${options.title} v${index + 1}</html>`,
      })
      .run();
  });
  return id;
};

const insertImage = (options: {
  id: string;
  chatId: string;
  assistantMessageId: string;
  prompt: string;
  workspaceId?: string;
}) => {
  testDb
    .insert(schema.generatedImages)
    .values({
      id: options.id,
      extension: 'png',
      mimeType: 'image/png',
      prompt: options.prompt,
      assistantMessageId: options.assistantMessageId,
      chatId: options.chatId,
      workspaceId: options.workspaceId ?? null,
    })
    .run();
};

const transcript = (chatId: string) =>
  testDb
    .select({
      messageId: schema.messages.messageId,
      role: schema.messages.role,
    })
    .from(schema.messages)
    .where(eq(schema.messages.chatId, chatId))
    .orderBy(asc(schema.messages.id))
    .all();

const idsIn = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

let messageDeletion: typeof import('./messageDeletion');

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dataDir);
  vi.doMock('@/lib/db', () => ({ default: testDb }));
  vi.doMock('@/lib/runs/runHub', () => ({
    getRunByChatId: () => mocks.run,
  }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  messageDeletion = await import('./messageDeletion');
});

afterAll(() => {
  sqlite.close();
  rmSync(dataDir, { recursive: true, force: true });
  vi.doUnmock('@/lib/db');
  vi.doUnmock('@/lib/runs/runHub');
  vi.unstubAllEnvs();
});

beforeEach(() => {
  mocks.run = undefined;
});

describe('previewDeletion', () => {
  it('refuses the conversation’s opening message', () => {
    const chatId = insertChat();
    const first = insertMessage(chatId, 'user', 'Open');

    expect(messageDeletion.previewDeletion(chatId, first)).toEqual({
      ok: false,
      reason: 'first_message',
    });
  });

  it('refuses a missing message and one that is not the person’s own', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const assistant = insertMessage(chatId, 'assistant', 'Answer');

    expect(messageDeletion.previewDeletion('absent-chat', assistant)).toEqual({
      ok: false,
      reason: 'not_found',
    });
    expect(messageDeletion.previewDeletion(chatId, assistant)).toEqual({
      ok: false,
      reason: 'not_deletable',
    });
  });

  it('refuses while a run is live, paused, or recorded on the chat row', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const second = insertMessage(chatId, 'user', 'Follow-up');

    for (const status of ['running', 'awaiting_user']) {
      mocks.run = { status };
      expect(messageDeletion.previewDeletion(chatId, second)).toEqual({
        ok: false,
        reason: 'run_active',
      });
    }

    // A restart or an evicted paused run leaves the hub empty but the marker set.
    mocks.run = undefined;
    const parkedChat = insertChat({ activeRunMessageId: 'parked-run' });
    insertMessage(parkedChat, 'user', 'Open');
    const parked = insertMessage(parkedChat, 'user', 'Follow-up');
    expect(messageDeletion.previewDeletion(parkedChat, parked)).toEqual({
      ok: false,
      reason: 'run_active',
    });

    mocks.run = { status: 'completed' };
    expect(messageDeletion.previewDeletion(chatId, second).ok).toBe(true);
  });

  it('lists the artifacts and images first, then the messages', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Keep me');
    const target = insertMessage(chatId, 'user', 'Delete me\nsecond line');
    insertMessage(chatId, 'system', 'tool output');
    const assistant = insertMessage(chatId, 'assistant', 'Answer to delete');
    insertArtifact({
      chatId,
      title: 'Deleted page',
      versions: [{ messageId: assistant }],
    });
    insertImage({
      id: 'a'.repeat(32),
      chatId,
      assistantMessageId: assistant,
      prompt: 'Deleted skyline',
    });
    insertMessage(chatId, 'user', 'Last turn');

    const result = messageDeletion.previewDeletion(chatId, target);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.items.map((item) => item.kind)).toEqual([
      'artifact',
      'image',
      'message',
      'message',
      'message',
    ]);
    expect(result.preview.items[0]).toEqual({
      kind: 'artifact',
      id: 'artifact-Deleted page',
      label: 'Deleted page',
    });
    expect(result.preview).toMatchObject({ more: 0 });
    expect(result.preview.artifactIds).toEqual(['artifact-Deleted page']);
  });

  it('caps the list but never hides generated history behind it', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const target = insertMessage(chatId, 'user', 'Truncate here');
    for (let i = 0; i < 20; i++) {
      insertMessage(chatId, i % 2 === 0 ? 'assistant' : 'user', `Later ${i}`);
    }
    const last = insertMessage(chatId, 'assistant', 'The final answer');
    insertArtifact({
      chatId,
      title: 'Late page',
      versions: [{ messageId: last }],
    });

    const result = messageDeletion.previewDeletion(chatId, target);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.items[0]).toMatchObject({
      kind: 'artifact',
      label: 'Late page',
    });
    expect(result.preview.items).toHaveLength(8);
    // 22 messages and 1 artifact in range, 8 listed.
    expect(result.preview.more).toBe(15);
  });

  it('does not claim an artifact that survives on an earlier version', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const keptAnswer = insertMessage(chatId, 'assistant', 'First answer');
    const target = insertMessage(chatId, 'user', 'Second question');
    const droppedAnswer = insertMessage(chatId, 'assistant', 'Second answer');
    const artifactId = insertArtifact({
      chatId,
      title: 'Edited page',
      versions: [{ messageId: keptAnswer }, { messageId: droppedAnswer }],
    });

    const result = messageDeletion.previewDeletion(chatId, target);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.items.map((item) => item.label)).not.toContain(
      'Edited page',
    );
    expect(result.preview.artifactIds).toEqual([]);

    messageDeletion.deleteFrom(chatId, target);
    expect(
      testDb
        .select({ version: schema.artifactVersions.version })
        .from(schema.artifactVersions)
        .where(eq(schema.artifactVersions.artifactId, artifactId))
        .all(),
    ).toEqual([{ version: 1 }]);
  });

  it('labels messages with their sanitized content', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const target = insertMessage(chatId, 'user', 'Delete me');
    testDb
      .update(schema.messages)
      .set({ sanitizedContent: 'Delete me' })
      .where(eq(schema.messages.messageId, target))
      .run();
    // A widget-fence opening must not leak raw JSON into the dialog.
    const answer = insertMessage(
      chatId,
      'assistant',
      '```yaawc:tool_call\n{"secret":1}\n```Answer',
    );
    testDb
      .update(schema.messages)
      .set({ sanitizedContent: 'Answer' })
      .where(eq(schema.messages.messageId, answer))
      .run();

    const result = messageDeletion.previewDeletion(chatId, target);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.items.map((item) => item.label)).toEqual([
      'Delete me',
      'Answer',
    ]);
  });

  it('previews without deleting anything', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const target = insertMessage(chatId, 'user', 'Second');
    insertMessage(chatId, 'assistant', 'Answer');

    messageDeletion.previewDeletion(chatId, target);

    expect(transcript(chatId)).toHaveLength(3);
  });
});

describe('deleteFrom', () => {
  it('truncates the message and everything after it', () => {
    const chatId = insertChat();
    const user = insertMessage(chatId, 'user', 'Open');
    const answer = insertMessage(chatId, 'assistant', 'First answer');
    const target = insertMessage(chatId, 'user', 'Second question');
    insertMessage(chatId, 'system', 'tool output');
    insertMessage(chatId, 'assistant', 'Second answer');

    const result = messageDeletion.deleteFrom(chatId, target);

    expect(result.ok).toBe(true);
    expect(transcript(chatId)).toEqual([
      { messageId: user, role: 'user' },
      { messageId: answer, role: 'assistant' },
    ]);
  });

  it('takes the dropped turns’ run events, cached narration, and approvals with them', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const keptAnswer = insertMessage(chatId, 'assistant', 'First answer');
    const target = insertMessage(chatId, 'user', 'Second question');
    const droppedAnswer = insertMessage(chatId, 'assistant', 'Second answer');

    for (const [messageId, seq] of [
      [keptAnswer, 1],
      [droppedAnswer, 1],
      [droppedAnswer, 2],
    ] as const) {
      testDb
        .insert(schema.runEvents)
        .values({
          chatId,
          messageId,
          seq,
          type: 'message',
          data: { text: messageId },
          createdAt: Date.now(),
        })
        .run();
    }
    testDb
      .insert(schema.ttsNarrations)
      .values({
        messageId: droppedAnswer,
        contentHash: 'hash',
        narration: 'Spoken version of the dropped answer',
      })
      .run();
    testDb
      .insert(schema.approvalRequests)
      .values({
        id: 'approval-dropped',
        chatId,
        messageId: droppedAnswer,
        threadId: 'thread-1',
        toolCallId: 'call-1',
        toolKind: 'ask_user',
        payload: { question: 'Which one?' },
        response: { answer: 'The typed answer' },
        createdAt: Date.now(),
      })
      .run();

    messageDeletion.deleteFrom(chatId, target);

    expect(
      testDb
        .select({ seq: schema.runEvents.seq })
        .from(schema.runEvents)
        .where(inArray(schema.runEvents.messageId, [keptAnswer, droppedAnswer]))
        .all(),
    ).toEqual([{ seq: 1 }]);
    expect(
      testDb
        .select({ messageId: schema.ttsNarrations.messageId })
        .from(schema.ttsNarrations)
        .all(),
    ).toEqual([]);
    expect(
      testDb
        .select({ id: schema.approvalRequests.id })
        .from(schema.approvalRequests)
        .all(),
    ).toEqual([]);
  });

  it('deletes chat-scoped history anchored to dropped turns and keeps workspace-owned history', () => {
    const chatId = insertChat();
    insertMessage(chatId, 'user', 'Open');
    const keptAnswer = insertMessage(chatId, 'assistant', 'First answer');
    const target = insertMessage(chatId, 'user', 'Second question');
    const droppedAnswer = insertMessage(chatId, 'assistant', 'Second answer');

    const keptArtifact = insertArtifact({
      chatId,
      title: 'Kept page',
      versions: [{ messageId: keptAnswer }],
    });
    const droppedArtifact = insertArtifact({
      chatId,
      title: 'Dropped page',
      versions: [{ messageId: droppedAnswer }],
    });
    const sharedArtifact = insertArtifact({
      chatId,
      title: 'Workspace page',
      workspaceId: 'workspace-1',
      versions: [{ messageId: droppedAnswer }],
    });
    insertImage({
      id: 'b'.repeat(32),
      chatId,
      assistantMessageId: droppedAnswer,
      prompt: 'Dropped skyline',
    });
    insertImage({
      id: 'c'.repeat(32),
      chatId,
      assistantMessageId: droppedAnswer,
      prompt: 'Workspace skyline',
      workspaceId: 'workspace-1',
    });

    const result = messageDeletion.deleteFrom(chatId, target);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.artifactIds).toEqual([droppedArtifact]);

    const survivingArtifacts = idsIn(
      testDb.select({ id: schema.artifacts.id }).from(schema.artifacts).all(),
    );
    expect(survivingArtifacts).toContain(keptArtifact);
    expect(survivingArtifacts).toContain(sharedArtifact);
    expect(survivingArtifacts).not.toContain(droppedArtifact);

    const survivingImages = testDb
      .select({ id: schema.generatedImages.id })
      .from(schema.generatedImages)
      .where(eq(schema.generatedImages.chatId, chatId))
      .all()
      .map((row) => row.id);
    expect(survivingImages).toEqual(['c'.repeat(32)]);
  });
});
