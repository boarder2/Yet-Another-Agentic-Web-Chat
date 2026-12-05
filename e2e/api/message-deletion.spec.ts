import { test, expect } from '../fixtures/api';
import type { APIRequestContext } from '../fixtures/api';
import {
  cancelAwaitingRun,
  seedAwaitingApproval,
  seedChat,
} from '../utils/seed';

type ChatMessage = { messageId: string; role: string; content: string };

const transcript = async (
  request: APIRequestContext,
  chatId: string,
): Promise<ChatMessage[]> => {
  const res = await request.get(`/api/chats/${chatId}`);
  expect(res.status()).toBe(200);
  return (await res.json()).messages as ChatMessage[];
};

/** A chat with two completed turns, so a delete has something to truncate. */
const seedTwoTurns = async (
  request: APIRequestContext,
  first: string,
  second: string,
) => {
  const chatId = await seedChat(request, { content: first });
  await seedChat(request, { chatId, content: second });
  return chatId;
};

test.describe('DELETE /api/chats/[id]/messages/[messageId]', () => {
  test('removes the message and everything after it', async ({ request }) => {
    const chatId = await seedTwoTurns(
      request,
      'keep-this-opening-turn',
      'drop-this-turn',
    );
    const before = await transcript(request, chatId);
    const target = before.filter((message) => message.role === 'user')[1];

    const res = await request.delete(
      `/api/chats/${chatId}/messages/${target.messageId}`,
    );
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ artifactIds: [] });

    const after = await transcript(request, chatId);
    expect(after.map((message) => message.messageId)).toEqual(
      before.slice(0, 2).map((message) => message.messageId),
    );
  });

  test('refuses the conversation’s opening message', async ({ request }) => {
    const chatId = await seedChat(request, {
      content: 'undeletable-opening-turn',
    });
    const [opening] = await transcript(request, chatId);

    const res = await request.delete(
      `/api/chats/${chatId}/messages/${opening.messageId}`,
    );
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain('first message');
    expect(await transcript(request, chatId)).toHaveLength(2);
  });

  test('refuses a message that is not the person’s own', async ({
    request,
  }) => {
    const chatId = await seedTwoTurns(
      request,
      'assistant-not-deletable-a',
      'assistant-not-deletable-b',
    );
    const messages = await transcript(request, chatId);
    const answer = messages.filter(
      (message) => message.role === 'assistant',
    )[1];

    const res = await request.delete(
      `/api/chats/${chatId}/messages/${answer.messageId}`,
    );
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain('your own messages');
    expect(await transcript(request, chatId)).toHaveLength(messages.length);
  });

  test('404s a message that is not in the chat', async ({ request }) => {
    const chatId = await seedTwoTurns(
      request,
      'cross-chat-delete-a',
      'cross-chat-delete-b',
    );
    const otherChatId = await seedChat(request, {
      content: 'cross-chat-owner',
    });
    const [foreign] = await transcript(request, otherChatId);

    const res = await request.delete(
      `/api/chats/${chatId}/messages/${foreign.messageId}`,
    );
    expect(res.status()).toBe(404);
    expect(await transcript(request, chatId)).toHaveLength(4);
  });

  test('refuses while the chat’s run is parked awaiting approval', async ({
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'guard-opening-turn' });
    const awaiting = await seedAwaitingApproval({
      chatId,
      content: 'guard-awaiting-turn',
    });
    try {
      const before = await transcript(request, chatId);
      const res = await request.delete(
        `/api/chats/${chatId}/messages/${awaiting.messageId}`,
      );
      expect(res.status()).toBe(409);
      expect((await res.json()).error).toContain('running');
      expect(await transcript(request, chatId)).toHaveLength(before.length);
    } finally {
      await cancelAwaitingRun(request, awaiting);
    }
  });
});

test.describe('GET /api/chats/[id]/messages/[messageId]/preview', () => {
  test('lists what the delete would remove, removing nothing', async ({
    request,
  }) => {
    const chatId = await seedTwoTurns(
      request,
      'preview-keep-turn',
      'preview-drop-turn',
    );
    const before = await transcript(request, chatId);
    const target = before.filter((message) => message.role === 'user')[1];

    const res = await request.get(
      `/api/chats/${chatId}/messages/${target.messageId}/preview`,
    );
    expect(res.status()).toBe(200);
    const preview = await res.json();
    expect(preview.items).toEqual([
      { kind: 'message', id: target.messageId, label: 'preview-drop-turn' },
      {
        kind: 'message',
        id: before[before.length - 1].messageId,
        label: expect.any(String),
      },
    ]);
    expect(preview).toMatchObject({ more: 0, artifactIds: [] });

    expect(await transcript(request, chatId)).toHaveLength(before.length);
  });

  test('refuses the opening message with the same contract as the delete', async ({
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'preview-opening-turn' });
    const [opening] = await transcript(request, chatId);

    const res = await request.get(
      `/api/chats/${chatId}/messages/${opening.messageId}/preview`,
    );
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toContain('first message');
  });
});
