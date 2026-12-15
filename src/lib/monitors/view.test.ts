import { describe, expect, it } from 'vitest';
import { compareMonitors, isChatUnread } from './view';

describe('isChatUnread', () => {
  const finished = {
    lastRunViewed: 0,
    lastRunStatus: 'completed',
    activeRunMessageId: null,
  };

  it('is unread after an unseen finished run', () => {
    expect(isChatUnread(finished)).toBe(true);
  });

  it('is read once viewed, while a run is live, or before any run', () => {
    expect(isChatUnread({ ...finished, lastRunViewed: 1 })).toBe(false);
    expect(isChatUnread({ ...finished, activeRunMessageId: 'm1' })).toBe(false);
    expect(isChatUnread({ ...finished, lastRunStatus: null })).toBe(false);
  });
});

describe('compareMonitors', () => {
  const at = (iso: string) => new Date(iso);

  it('puts unread first, then the latest update or creation', () => {
    const old = {
      id: 'old',
      unread: false,
      lastUpdateAt: null,
      createdAt: at('2026-01-01'),
    };
    const updated = {
      id: 'updated',
      unread: false,
      lastUpdateAt: at('2026-03-01'),
      createdAt: at('2025-12-01'),
    };
    const fresh = {
      id: 'fresh',
      unread: false,
      lastUpdateAt: null,
      createdAt: at('2026-02-01'),
    };
    const unread = {
      id: 'unread',
      unread: true,
      lastUpdateAt: null,
      createdAt: at('2025-01-01'),
    };
    expect(
      [old, updated, fresh, unread].sort(compareMonitors).map((m) => m.id),
    ).toEqual(['unread', 'updated', 'fresh', 'old']);
  });
});
