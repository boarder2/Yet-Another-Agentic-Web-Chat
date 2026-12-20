import { describe, expect, it } from 'vitest';
import {
  embedPath,
  isFreshChat,
  keepsFrame,
  removeTab,
  setChat,
  setLive,
  tabChat,
} from './tabChats.ts';

describe('tab ↔ chat map', () => {
  it('starts each tab on a new chat and binds it once created', () => {
    let map = {};
    expect(embedPath(map, 1)).toBe('/embed/chat');
    map = setChat(map, 1, 'chat-a');
    expect(embedPath(map, 1)).toBe('/embed/chat/chat-a');
    expect(embedPath(map, 2)).toBe('/embed/chat');
  });

  it('keeps a tab’s frame while shown or while its run is live', () => {
    let map = setChat({}, 1, 'chat-a');
    expect(keepsFrame(map, 1, true)).toBe(true);
    expect(keepsFrame(map, 1, false)).toBe(false);
    map = setLive(map, 1, true);
    expect(keepsFrame(map, 1, false)).toBe(true);
    map = setLive(map, 1, false);
    expect(keepsFrame(map, 1, false)).toBe(false);
    expect(tabChat(map, 1).chatId).toBe('chat-a');
  });

  it('New chat unbinds the tab; closing it forgets the tab', () => {
    let map = setLive(setChat({}, 1, 'chat-a'), 1, true);
    map = setChat(setLive(map, 1, false), 1, null);
    expect(tabChat(map, 1)).toEqual({ chatId: null, live: false });
    map = removeTab(setChat(map, 1, 'chat-b'), 1);
    expect(map).toEqual({});
  });

  it('a tab is on a fresh chat until it has one or a run is live', () => {
    expect(isFreshChat({}, 1)).toBe(true);
    expect(isFreshChat(setLive({}, 1, true), 1)).toBe(false);
    expect(isFreshChat(setChat({}, 1, 'chat-a'), 1)).toBe(false);
  });
});
