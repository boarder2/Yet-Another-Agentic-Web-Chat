import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createArtifact = vi.fn(() => ({ artifactId: 'a1', version: 1 }));
vi.mock('@/lib/artifacts/service', () => ({
  createArtifact,
  editArtifact: vi.fn(),
  readArtifact: vi.fn(),
}));

const { createArtifactTool } = await import('./artifactTools');

const create = (context: Record<string, unknown>) =>
  (
    createArtifactTool as unknown as {
      invoke(input: unknown, config: unknown): Promise<unknown>;
    }
  ).invoke(
    {
      type: 'tool_call',
      name: 'create_artifact',
      id: 'call-1',
      args: { title: 'Report', content: '<!doctype html>' },
    },
    {
      context: {
        emitter: new EventEmitter(),
        isPrivate: false,
        assistantMessageId: 'msg-1',
        ...context,
      },
      toolCallId: 'call-1',
    },
  );

describe('create_artifact ownership', () => {
  beforeEach(() => createArtifact.mockClear());

  it('belongs to the chat the turn runs in', async () => {
    await create({ chatId: 'chat-1', workspaceId: null });
    expect(createArtifact).toHaveBeenCalledWith(
      { chatId: 'chat-1', workspaceId: null },
      'msg-1',
      'Report',
      '<!doctype html>',
    );
  });

  it("belongs to a monitor's main chat when made during a check", async () => {
    await create({
      chatId: 'check-chat',
      workspaceId: null,
      monitor: {
        id: 'm1',
        mainChatId: 'main-chat',
        mode: 'check',
        checkId: 'c1',
      },
    });
    expect(createArtifact).toHaveBeenCalledWith(
      { chatId: 'main-chat', workspaceId: null },
      'msg-1',
      'Report',
      '<!doctype html>',
    );
  });
});
