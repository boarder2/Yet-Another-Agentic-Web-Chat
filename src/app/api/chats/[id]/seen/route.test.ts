/**
 * The seen route's notification side effect: opening a chat clears its
 * run-finished and monitor-update notifications via the store, after the 404
 * check and unconditionally — unlike `lastRunViewed`, it is not deferred while
 * a run is in flight (the deferral lives inside the update's SQL CASE, which
 * this test's mocked db cannot express). The store helper itself is covered
 * in `src/lib/notifications/store.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  select: vi.fn(),
  clearChatNotifications: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  default: { update: mocks.update, select: mocks.select },
}));
vi.mock('@/lib/db/schema', () => ({
  chats: {
    id: 'chats.id',
    activeRunMessageId: 'chats.activeRunMessageId',
    lastRunViewed: 'chats.lastRunViewed',
    lastRunStatus: 'chats.lastRunStatus',
  },
}));
vi.mock('drizzle-orm', () => ({
  and: vi.fn(),
  count: vi.fn(),
  eq: vi.fn(),
  isNull: vi.fn(),
  isNotNull: vi.fn(),
  sql: vi.fn(() => 'sql'),
}));
vi.mock('@/lib/db/chatSearch', () => ({ notCheckChat: {} }));
vi.mock('@/lib/notifications/store', () => ({
  clearChatNotifications: mocks.clearChatNotifications,
}));

import { POST } from './route';

const post = (id: string) =>
  POST(new Request('http://localhost/api/chats/x/seen'), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.update.mockReturnValue({
    set: vi.fn(() => ({
      where: vi.fn(() => ({
        returning: vi.fn(async () => [{ id: 'c-1' }]),
      })),
    })),
  });
  mocks.select.mockReturnValue({
    from: vi.fn(() => ({ where: vi.fn(async () => [{ historyCount: 0 }]) })),
  });
});

describe('POST /api/chats/[id]/seen', () => {
  it('clears the chat notifications once the chat is found', async () => {
    const res = await post('c-1');
    expect(res.status).toBe(200);
    expect(mocks.clearChatNotifications).toHaveBeenCalledTimes(1);
    expect(mocks.clearChatNotifications).toHaveBeenCalledWith('c-1');
    // After the 404 check: the seen update runs before the clearing.
    expect(
      mocks.clearChatNotifications.mock.invocationCallOrder[0],
    ).toBeGreaterThan(mocks.update.mock.invocationCallOrder[0]);
  });

  it('does not clear notifications for an unknown chat', async () => {
    mocks.update.mockReturnValue({
      set: vi.fn(() => ({
        where: vi.fn(() => ({
          returning: vi.fn(async () => []),
        })),
      })),
    });

    const res = await post('missing');
    expect(res.status).toBe(404);
    expect(mocks.clearChatNotifications).not.toHaveBeenCalled();
  });
});
