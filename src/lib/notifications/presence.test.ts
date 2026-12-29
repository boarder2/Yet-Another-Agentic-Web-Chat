import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerPresenceQueries,
  isPageVisible,
  queryPresence,
} from './presence';

interface FakePage {
  focused: boolean;
  visibility: DocumentVisibilityState;
  width: number;
  pathname: string;
}

const fakePage = (overrides: Partial<FakePage> = {}): FakePage => ({
  focused: false,
  visibility: 'visible',
  width: 1280,
  pathname: '/',
  ...overrides,
});

/** The page whose `document` and `window` the code under test sees. */
let current: FakePage;

function on<T>(page: FakePage, fn: () => T): T {
  const previous = current;
  current = page;
  try {
    return fn();
  } finally {
    current = previous;
  }
}

/** Delivers to every other open channel, each handler running on its own page. */
class FakeBroadcastChannel {
  static open = new Set<FakeBroadcastChannel>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  private page = current;

  constructor(private name: string) {
    FakeBroadcastChannel.open.add(this);
  }
  postMessage(data: unknown): void {
    for (const other of [...FakeBroadcastChannel.open]) {
      if (other === this || other.name !== this.name) continue;
      on(other.page, () => other.onmessage?.({ data }));
    }
  }
  close(): void {
    FakeBroadcastChannel.open.delete(this);
  }
}

/** Ask from the current page and let the reply wait elapse. */
async function ask() {
  const pages = queryPresence();
  await vi.runAllTimersAsync();
  return pages;
}

beforeEach(() => {
  vi.useFakeTimers();
  current = fakePage();
  FakeBroadcastChannel.open.clear();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  vi.stubGlobal('document', {
    hasFocus: () => current.focused,
    get visibilityState() {
      return current.visibility;
    },
  });
  vi.stubGlobal('window', {
    get innerWidth() {
      return current.width;
    },
    location: {
      get pathname() {
        return current.pathname;
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('isPageVisible', () => {
  it.each([
    ['a visible page', {}, true],
    ['a hidden page', { visibility: 'hidden' }, false],
    ['a display:none iframe', { width: 0 }, false],
  ] as [string, Partial<FakePage>, boolean][])(
    '%s → %s',
    (_label, state, expected) => {
      current = fakePage(state);
      expect(isPageVisible()).toBe(expected);
    },
  );
});

describe('queryPresence', () => {
  it('reports another page and this one', async () => {
    const other = fakePage({ focused: true, pathname: '/c/chat-1' });
    on(other, answerPresenceQueries);

    expect(await ask()).toEqual([
      { focused: true, visibleChatId: 'chat-1' },
      { focused: false, visibleChatId: undefined },
    ]);
  });

  it.each([
    ['hidden', { visibility: 'hidden' }],
    ['zero-width', { width: 0 }],
  ] as [string, Partial<FakePage>][])(
    'reports no chat for a %s page',
    async (_label, state) => {
      on(fakePage({ pathname: '/c/chat-1', ...state }), answerPresenceQueries);

      const pages = await ask();
      expect(pages).toHaveLength(2);
      expect(pages.map((p) => p.visibleChatId)).toEqual([undefined, undefined]);
    },
  );

  it('reads this page after the wait, not before it', async () => {
    const pages = queryPresence();
    current.focused = true;
    current.pathname = '/c/chat-2';
    await vi.runAllTimersAsync();

    expect(await pages).toEqual([{ focused: true, visibleChatId: 'chat-2' }]);
  });

  it('gets no answer from a page that stopped answering', async () => {
    const stop = on(fakePage({ focused: true }), answerPresenceQueries);
    stop();

    expect(await ask()).toEqual([{ focused: false, visibleChatId: undefined }]);
  });

  it('leaves no channel of its own open', async () => {
    await ask();
    expect(FakeBroadcastChannel.open.size).toBe(0);
  });

  it.each([
    ['is missing', undefined],
    [
      'refuses to open',
      class {
        constructor() {
          throw new Error('storage blocked');
        }
      },
    ],
  ])(
    'knows only this page when BroadcastChannel %s',
    async (_label, channel) => {
      vi.stubGlobal('BroadcastChannel', channel);
      current = fakePage({ focused: true, pathname: '/c/chat-1' });

      const stop = answerPresenceQueries();
      expect(await queryPresence()).toEqual([
        { focused: true, visibleChatId: 'chat-1' },
      ]);
      expect(stop).not.toThrow();
    },
  );
});
