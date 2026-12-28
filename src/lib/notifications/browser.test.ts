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
  SEEN_NOTIFICATION_IDS_KEY,
  fireBrowserNotification,
  loadSeenNotificationIds,
  notificationTargetPath,
  saveSeenNotificationIds,
  shouldFireBrowserNotification,
} from './browser';

/** What `new Notification(...)` produced on this test's window. */
interface ShownNotification {
  title: string;
  options: NotificationOptions;
  onclick: (() => void) | null;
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

describe('seen notification ids', () => {
  it('starts empty when nothing is stored', () => {
    expect(loadSeenNotificationIds()).toEqual([]);
  });

  it.each([
    ['foreign JSON', '{"a":1}'],
    ['malformed JSON', 'not json'],
    ['null', 'null'],
    ['a number', '42'],
  ])('tolerates %s', (_label, raw) => {
    ls.store.set(SEEN_NOTIFICATION_IDS_KEY, raw);
    expect(loadSeenNotificationIds()).toEqual([]);
  });

  it('keeps only the string entries of a stored array', () => {
    ls.store.set(
      SEEN_NOTIFICATION_IDS_KEY,
      JSON.stringify(['a', 1, null, 'b', { x: 1 }]),
    );
    expect(loadSeenNotificationIds()).toEqual(['a', 'b']);
  });

  it('round-trips through the store', () => {
    saveSeenNotificationIds(['a', 'b']);
    expect(loadSeenNotificationIds()).toEqual(['a', 'b']);
    expect(ls.store.get(SEEN_NOTIFICATION_IDS_KEY)).toBe(
      JSON.stringify(['a', 'b']),
    );
  });

  it('caps the stored list at the newest 200 ids', () => {
    const ids = Array.from({ length: 250 }, (_, i) => `id-${i}`);
    saveSeenNotificationIds(ids);
    const stored = JSON.parse(
      ls.store.get(SEEN_NOTIFICATION_IDS_KEY) as string,
    ) as string[];
    expect(stored).toHaveLength(200);
    expect(stored[0]).toBe('id-50');
    expect(stored[199]).toBe('id-249');
    expect(loadSeenNotificationIds()).toEqual(stored);
  });
});

describe('fireBrowserNotification', () => {
  it('does nothing without a window (server render)', () => {
    expect(() =>
      fireBrowserNotification({ title: 'T', body: 'B' }, () => {}),
    ).not.toThrow();
  });

  it('does nothing when the browser has no Notification constructor', () => {
    const fake = fakeWindow();
    delete fake.win.Notification;
    vi.stubGlobal('window', fake.win);
    // The bare global stays undefined (node default): the guard must hold.
    expect(() =>
      fireBrowserNotification({ title: 'T', body: 'B' }, () => {}),
    ).not.toThrow();
    expect(fake.shown).toHaveLength(0);
  });

  it('shows a titled, bodied notification and wires the click callback', () => {
    const fake = fakeWindow();
    const shown = fake.shown;
    stubBrowser(fake);
    const onActivate = vi.fn();
    fireBrowserNotification(
      { title: 'Run finished', body: 'My Chat' },
      onActivate,
    );

    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe('Run finished');
    expect(shown[0].options).toEqual({ body: 'My Chat' });
    expect(typeof shown[0].onclick).toBe('function');
    shown[0].onclick?.();
    expect(onActivate).toHaveBeenCalledTimes(1);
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
      fireBrowserNotification({ title: 'T', body: 'B' }, onActivate),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      '[notifications] failed to show desktop notification:',
      expect.any(Error),
    );
    expect(fake.shown).toHaveLength(0);
    expect(onActivate).not.toHaveBeenCalled();
  });
});
