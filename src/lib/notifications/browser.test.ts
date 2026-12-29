import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ls = vi.hoisted(() => ({ store: new Map<string, string>() }));

vi.mock('@/lib/hooks/useLocalStorage', () => ({
  readLocalStorage: (key: string) => ls.store.get(key) ?? null,
  writeLocalStorage: (key: string, value: string | null) => {
    if (value === null) ls.store.delete(key);
    else ls.store.set(key, value);
  },
}));

import {
  NOTIFIED_UP_TO_KEY,
  closeAbsentBrowserNotifications,
  fireBrowserNotification,
  loadNotifiedUpTo,
  notificationTargetPath,
  saveNotifiedUpTo,
  shouldFireBrowserNotification,
} from './browser';
import { MIGRATED_SETTING_KEYS } from '@/lib/settings/keys';

/** What `new Notification(...)` produced on this test's window. */
interface ShownNotification {
  title: string;
  options: NotificationOptions;
  onclick: (() => void) | null;
  closed: boolean;
  close: () => void;
}

/** Minimal `window` stand-in for the `fireBrowserNotification` tests. */
interface FakeWindow {
  Notification?: new (
    title: string,
    options: NotificationOptions,
  ) => ShownNotification;
}

/** A fake window plus every notification constructed on it. */
function fakeWindow(): {
  win: FakeWindow;
  shown: ShownNotification[];
  Notification: new (
    title: string,
    options: NotificationOptions,
  ) => ShownNotification;
} {
  const shown: ShownNotification[] = [];
  class FakeNotification implements ShownNotification {
    title: string;
    options: NotificationOptions;
    onclick: (() => void) | null = null;
    closed = false;
    close(): void {
      this.closed = true;
    }
    constructor(title: string, options: NotificationOptions) {
      this.title = title;
      this.options = options;
      shown.push(this);
    }
  }
  return {
    win: { Notification: FakeNotification },
    shown,
    Notification: FakeNotification,
  };
}

/** Stand in for the browser: `window.Notification` and the bare global. */
function stubBrowser(fake: {
  win: FakeWindow;
  Notification: new (
    title: string,
    options: NotificationOptions,
  ) => ShownNotification;
}): void {
  vi.stubGlobal('window', fake.win);
  vi.stubGlobal('Notification', fake.Notification);
}

beforeEach(() => {
  ls.store.clear();
});

afterEach(() => {
  // Drain the module-level fired-handle registry between tests.
  closeAbsentBrowserNotifications(new Set());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('shouldFireBrowserNotification', () => {
  it.each([
    // enabled × permission × focused → fires only granted + unfocused.
    [true, 'granted', false, true],
    [true, 'granted', true, false],
    [true, 'denied', false, false],
    [true, 'denied', true, false],
    [true, 'default', false, false],
    [true, 'default', true, false],
    [false, 'granted', false, false],
    [false, 'granted', true, false],
    [false, 'denied', false, false],
    [false, 'denied', true, false],
    [false, 'default', false, false],
    [false, 'default', true, false],
  ] as [boolean, NotificationPermission, boolean, boolean][])(
    'enabled=%s permission=%s focused=%s → %s',
    (enabled, permission, focused, expected) => {
      expect(
        shouldFireBrowserNotification({ enabled, permission, focused }),
      ).toBe(expected);
    },
  );
});

describe('notificationTargetPath', () => {
  it('opens the chat of a chat-bound notification', () => {
    expect(notificationTargetPath({ chatId: 'c-1' })).toBe('/c/c-1');
  });

  it('falls back to automations without a chat (monitor, schedule)', () => {
    expect(notificationTargetPath({ chatId: null })).toBe('/automations');
    expect(notificationTargetPath({ chatId: '' })).toBe('/automations');
  });
});

describe('notified-up-to mark', () => {
  it('starts at zero when nothing is stored', () => {
    expect(loadNotifiedUpTo()).toBe(0);
  });

  it.each(['not json', '', 'null', 'NaN'])('tolerates %j', (raw) => {
    ls.store.set(NOTIFIED_UP_TO_KEY, raw);
    expect(loadNotifiedUpTo()).toBe(0);
  });

  it('round-trips through the store', () => {
    saveNotifiedUpTo(1_800_000_000_123);
    expect(loadNotifiedUpTo()).toBe(1_800_000_000_123);
  });

  it('stays on this device: its key is not a synced setting', () => {
    expect(MIGRATED_SETTING_KEYS).not.toContain(NOTIFIED_UP_TO_KEY);
  });
});

describe('fireBrowserNotification', () => {
  it('does nothing without a window (server render)', () => {
    expect(() =>
      fireBrowserNotification(
        {
          id: 'n-1',
          title: 'T',
          body: 'B',
          chatId: null,
        },
        () => {},
      ),
    ).not.toThrow();
  });

  it('does nothing when the browser has no Notification constructor', () => {
    const fake = fakeWindow();
    delete fake.win.Notification;
    vi.stubGlobal('window', fake.win);
    // The bare global stays undefined (node default): the guard must hold.
    expect(() =>
      fireBrowserNotification(
        {
          id: 'n-1',
          title: 'T',
          body: 'B',
          chatId: null,
        },
        () => {},
      ),
    ).not.toThrow();
    expect(fake.shown).toHaveLength(0);
  });

  it('shows a titled, bodied notification and wires the click callback', () => {
    const fake = fakeWindow();
    const shown = fake.shown;
    stubBrowser(fake);
    const onActivate = vi.fn();
    fireBrowserNotification(
      {
        id: 'n-1',
        title: 'Run finished',
        body: 'My Chat',
        chatId: 'c-1',
      },
      onActivate,
    );

    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe('Run finished');
    expect(shown[0].options).toEqual({
      body: 'My Chat',
      tag: 'c-1',
    });
    expect(typeof shown[0].onclick).toBe('function');
    shown[0].onclick?.();
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('tags by row id when the notification has no chat', () => {
    const fake = fakeWindow();
    stubBrowser(fake);
    fireBrowserNotification(
      {
        id: 'n-2',
        title: 'T',
        body: 'B',
        chatId: null,
      },
      () => {},
    );

    expect(fake.shown[0].options.tag).toBe('n-2');
  });

  it('warns and drops when the platform throws from the constructor', () => {
    // Some platforms (e.g. Android Chrome) throw from `new Notification`
    // even when the global exists; the bridge has no error boundary.
    const fake = fakeWindow();
    vi.stubGlobal('window', fake.win);
    vi.stubGlobal(
      'Notification',
      class {
        constructor() {
          throw new Error('platform refused');
        }
      } as unknown as new (
        title: string,
        options: NotificationOptions,
      ) => ShownNotification,
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onActivate = vi.fn();

    expect(() =>
      fireBrowserNotification(
        {
          id: 'n-3',
          title: 'T',
          body: 'B',
          chatId: null,
        },
        onActivate,
      ),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      '[notifications] failed to show desktop notification:',
      expect.any(Error),
    );
    expect(fake.shown).toHaveLength(0);
    expect(onActivate).not.toHaveBeenCalled();
  });
});

describe('closeAbsentBrowserNotifications', () => {
  function fire(id: string): ShownNotification {
    const fake = fakeWindow();
    stubBrowser(fake);
    fireBrowserNotification(
      { id, title: 'T', body: 'B', chatId: null },
      () => {},
    );
    return fake.shown[0];
  }

  it('closes fired handles absent from the inbox and keeps present ones', () => {
    const a = fire('a');
    const b = fire('b');

    closeAbsentBrowserNotifications(new Set(['a']));

    expect(a.closed).toBe(false);
    expect(b.closed).toBe(true);
  });

  it('never closes the popup that replaced a stale one under the same tag', () => {
    const fake = fakeWindow();
    stubBrowser(fake);
    for (const id of ['old', 'new']) {
      fireBrowserNotification(
        { id, title: 'T', body: 'B', chatId: 'c-1' },
        () => {},
      );
    }

    closeAbsentBrowserNotifications(new Set(['new']));
    expect(fake.shown.map((n) => n.closed)).toEqual([false, false]);

    closeAbsentBrowserNotifications(new Set());
    expect(fake.shown[1].closed).toBe(true);
  });

  it('keeps chatless popups apart: closing one leaves the other', () => {
    const fake = fakeWindow();
    stubBrowser(fake);
    for (const id of ['a', 'b']) {
      fireBrowserNotification(
        { id, title: 'T', body: 'B', chatId: null },
        () => {},
      );
    }
    expect(fake.shown.map((n) => n.options.tag)).toEqual(['a', 'b']);

    closeAbsentBrowserNotifications(new Set(['b']));
    expect(fake.shown.map((n) => n.closed)).toEqual([true, false]);
  });

  it('drops closed handles so later polls do not re-close them', () => {
    const b = fire('b');
    closeAbsentBrowserNotifications(new Set());
    expect(b.closed).toBe(true);

    // Second poll with an empty inbox: no error, no double close.
    expect(() => closeAbsentBrowserNotifications(new Set())).not.toThrow();
  });
});
