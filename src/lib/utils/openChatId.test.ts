import { describe, expect, it } from 'vitest';
import { openChatId } from './openChatId';

describe('openChatId', () => {
  it.each([
    ['/c/chat-1', 'chat-1'],
    ['/workspaces/ws-1/c/chat-1', 'chat-1'],
    ['/embed/chat/chat-1', 'chat-1'],
    ['/c/chat-1/', 'chat-1'],
    ['/c/chat-1?q=x#y', 'chat-1'],
  ])('reads the chat shown at %s', (pathname, expected) => {
    expect(openChatId(pathname)).toBe(expected);
  });

  it.each([
    '/',
    '/c',
    '/c/',
    '/embed/chat',
    '/history',
    '/docs/capabilities/chat-and-research',
    '/workspaces/ws-1',
    '/workspaces/ws-1/files/f-1',
    null,
  ])('finds no chat at %s', (pathname) => {
    expect(openChatId(pathname)).toBeUndefined();
  });
});
