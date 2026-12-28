/**
 * The /api/notifications payload shape: `unreadCount` counts unread rows of
 * the list the store returns — which `listNotifications` has already passed
 * through the A2 approval filter, so hidden approval records can never
 * inflate the count. The store's own behavior (including the filter) is
 * unit-tested in `src/lib/notifications/store.test.ts`; the full route
 * contract runs end-to-end in `e2e/serial/notifications.spec.ts`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  markRead: vi.fn(),
  clear: vi.fn(),
}));

vi.mock('@/lib/notifications/store', () => ({
  listNotifications: mocks.list,
  markNotificationsRead: mocks.markRead,
  clearNotifications: mocks.clear,
}));

import { DELETE, GET, POST } from './route';
import type { NotificationRecord } from '@/lib/notifications/types';

function record(overrides: Partial<NotificationRecord>): NotificationRecord {
  return {
    id: 'n',
    kind: 'run_finished',
    title: 'T',
    body: 'B',
    chatId: null,
    monitorId: null,
    refId: null,
    createdAt: 1,
    read: false,
    ...overrides,
  };
}

const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/notifications', () => {
  it('counts unread only among the listed (approval-filtered) rows', async () => {
    mocks.list.mockReturnValue([
      record({ id: 'a' }),
      record({ id: 'b', read: true }),
      record({ id: 'c' }),
    ]);

    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      notifications: NotificationRecord[];
      unreadCount: number;
    };
    expect(body.notifications.map((n) => n.id)).toEqual(['a', 'b', 'c']);
    expect(body.unreadCount).toBe(2);
  });

  it('reports zero unread for an empty filtered list', async () => {
    mocks.list.mockReturnValue([]);
    const body = (await (await GET()).json()) as { unreadCount: number };
    expect(body.unreadCount).toBe(0);
  });
});

describe('POST /api/notifications', () => {
  it('passes absent ids through as mark-all', async () => {
    mocks.markRead.mockReturnValue([]);
    await post({});
    expect(mocks.markRead).toHaveBeenCalledWith(undefined);
  });

  it('passes only the string ids through', async () => {
    mocks.markRead.mockReturnValue([]);
    await post({ ids: [7, 'a', null] });
    expect(mocks.markRead).toHaveBeenCalledWith(['a']);
  });

  it('returns the marked list with its unread count', async () => {
    mocks.markRead.mockReturnValue([
      record({ id: 'a', read: true }),
      record({ id: 'b' }),
    ]);
    const body = (await (await post({ ids: ['a'] })).json()) as {
      unreadCount: number;
    };
    expect(body.unreadCount).toBe(1);
  });
});

describe('DELETE /api/notifications', () => {
  it('clears the inbox', async () => {
    const res = await DELETE();
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ ok: true });
  });
});
