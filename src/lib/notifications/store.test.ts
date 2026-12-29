/**
 * Unit tests for the table-backed notification inbox store: the pure record
 * mappers, the query-time deletion of dead approval rows in
 * `listNotifications`, the list/mark/clear operations, `recordNotification`'s
 * fail-closed gating and never-throw contract, and `notifyRunFinished`'s
 * private-chat fallback.
 *
 * The DB is a mocked drizzle chain over in-memory rows; drizzle condition
 * builders are replaced with marker objects the mock evaluates, so the
 * approval-cleanup's real query shape (in-array ids + is-null resolvedAt) is
 * exercised.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type { ToolKind } from '@/lib/streaming/events';
import type { NotificationInput } from './types';

type Row = Record<string, unknown>;

const t = vi.hoisted(() => {
  // Drizzle condition markers — the mock DB below evaluates these against
  // in-memory rows, so the store's real where/orderBy calls are exercised.
  const and = (...conds: unknown[]) => ({ __and: conds });
  const eq = (column: unknown, value: unknown) => ({
    __eq: { column, value },
  });
  const inArray = (column: unknown, values: unknown[]) => ({
    __in: { column, values },
  });
  const isNull = (column: unknown) => ({ __isNull: { column } });
  const desc = (column: unknown) => ({ __desc: column });
  const lt = (column: unknown, value: unknown) => ({ __lt: { column, value } });

  const state = {
    notifications: [] as Row[],
    approvals: [] as Row[],
    chats: [] as Row[],
    enabled: true,
    enabledThrows: false,
    insertThrows: false,
    chatLookupThrows: false,
    deleteThrows: false,
  };

  // Drizzle column/table objects → their in-memory row key/array (rows use
  // the camelCase TS keys, not the snake_case SQL names).
  const columnKeys = new Map<unknown, string>();
  const tableRows = new Map<unknown, Row[]>();

  function register(
    tables: {
      notifications: unknown;
      approvalRequests: unknown;
      chats: unknown;
    },
    columns: [unknown, string][],
  ): void {
    tableRows.set(tables.notifications, state.notifications);
    tableRows.set(tables.approvalRequests, state.approvals);
    tableRows.set(tables.chats, state.chats);
    for (const [column, key] of columns) {
      columnKeys.set(column, key);
    }
  }

  function keyOf(column: unknown): string {
    const key = columnKeys.get(column);
    if (key === undefined) {
      throw new Error('test double: unregistered drizzle column');
    }
    return key;
  }

  function rowsOf(table: unknown): Row[] {
    const rows = tableRows.get(table);
    if (!rows) throw new Error('test double: unregistered drizzle table');
    return rows;
  }

  type Marker =
    | { __and: unknown[] }
    | { __in: { column: unknown; values: unknown[] } }
    | { __isNull: { column: unknown } }
    | { __eq: { column: unknown; value: unknown } }
    | { __lt: { column: unknown; value: unknown } };

  function matches(cond: unknown, row: Row): boolean {
    if (typeof cond !== 'object' || cond === null) return true;
    const c = cond as Marker;
    if ('__and' in c) return c.__and.every((sub) => matches(sub, row));
    if ('__in' in c) return c.__in.values.includes(row[keyOf(c.__in.column)]);
    if ('__isNull' in c) return row[keyOf(c.__isNull.column)] === null;
    if ('__eq' in c) return row[keyOf(c.__eq.column)] === c.__eq.value;
    if ('__lt' in c) {
      return (row[keyOf(c.__lt.column)] as number) < (c.__lt.value as number);
    }
    throw new Error('test double: unknown condition marker');
  }

  /** Apply a delete to the table's rows; a null condition deletes all. */
  function applyDelete(table: unknown, cond: unknown): void {
    if (state.deleteThrows) throw new Error('delete failed');
    const rows = rowsOf(table);
    if (cond === null) {
      rows.length = 0;
      return;
    }
    for (let i = rows.length - 1; i >= 0; i--) {
      if (matches(cond, rows[i])) rows.splice(i, 1);
    }
  }

  /** One select chain: from(table).orderBy?.().where?.().limit?.() → all/get. */
  function select(table: unknown) {
    const q = {
      _order: null as null | { __desc: unknown },
      _limit: Number.POSITIVE_INFINITY,
      _where: null as unknown,
      orderBy(cond: { __desc: unknown }) {
        q._order = cond;
        return q;
      },
      limit(n: number) {
        q._limit = n;
        return q;
      },
      where(cond: unknown) {
        q._where = cond;
        return q;
      },
      all(): Row[] {
        const rows = rowsOf(table);
        if (tableRows.get(table) === state.chats && state.chatLookupThrows) {
          throw new Error('chat lookup failed');
        }
        let result = [...rows];
        if (q._where !== null) {
          result = result.filter((row) => matches(q._where, row));
        }
        if (q._order !== null) {
          const key = keyOf(q._order.__desc);
          result.sort((a, b) => (b[key] as number) - (a[key] as number));
        }
        return result.slice(0, q._limit);
      },
      get(): Row | undefined {
        return q.all()[0];
      },
    };
    return q;
  }

  function applyUpdate(table: unknown, patch: Row, cond: unknown): void {
    for (const row of rowsOf(table)) {
      if (cond === null || matches(cond, row)) {
        Object.assign(row, patch);
      }
    }
  }

  return {
    and,
    desc,
    eq,
    inArray,
    isNull,
    lt,
    state,
    register,
    select,
    applyUpdate,
    applyDelete,
    rowsOf,
  };
});

vi.mock('drizzle-orm', () => ({
  and: t.and,
  desc: t.desc,
  eq: t.eq,
  inArray: t.inArray,
  isNull: t.isNull,
  lt: t.lt,
  // schema.ts imports `sql` as a template tag; the stub is enough.
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings,
    values,
  }),
}));

vi.mock('@/lib/db', async () => {
  // vi.mock factories are hoisted above the test file's static imports, so
  // the real schema can only be imported from inside the factory.
  const schema = await import('@/lib/db/schema');
  t.register(schema, [
    [schema.notifications.id, 'id'],
    [schema.notifications.kind, 'kind'],
    [schema.notifications.chatId, 'chatId'],
    [schema.notifications.createdAt, 'createdAt'],
    [schema.notifications.read, 'read'],
    [schema.approvalRequests.id, 'id'],
    [schema.approvalRequests.resolvedAt, 'resolvedAt'],
    [schema.chats.id, 'id'],
  ]);
  return {
    default: {
      select: () => ({
        from: (table: unknown) => t.select(table),
      }),
      insert: (table: unknown) => ({
        values: (row: Row) => ({
          run: () => {
            if (t.state.insertThrows) throw new Error('insert failed');
            t.rowsOf(table).push({ ...row });
          },
        }),
      }),
      update: (table: unknown) => ({
        set: (patch: Row) => ({
          where: (cond: unknown) => ({
            run: () => t.applyUpdate(table, patch, cond),
          }),
          run: () => t.applyUpdate(table, patch, null),
        }),
      }),
      delete: (table: unknown) => ({
        where: (cond: unknown) => ({
          run: () => t.applyDelete(table, cond),
        }),
        run: () => t.applyDelete(table, null),
      }),
    },
  };
});

vi.mock('@/lib/settings/server', () => ({
  getNotificationsEnabled: () => {
    if (t.state.enabledThrows) throw new Error('settings read failed');
    return t.state.enabled;
  },
}));

import {
  clearChatNotifications,
  clearNotifications,
  listNotifications,
  mapApprovalNeeded,
  mapMonitorUpdate,
  mapRunFinished,
  mapScheduledRunFinished,
  markNotificationsRead,
  normalizeNotification,
  notifyRunFinished,
  pruneOldReadNotifications,
  recordNotification,
} from './store';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SEEDED_AT = Date.now();

/**
 * Push one raw inbox row into the mock table. Each default `createdAt` is 1 ms
 * older than the row before it, so rows list in the order they were seeded.
 */
function seedRow(overrides: Row): void {
  t.state.notifications.push({
    id: 'n',
    kind: 'run_finished',
    title: 'T',
    body: 'B',
    chatId: null,
    monitorId: null,
    refId: null,
    createdAt: SEEDED_AT - t.state.notifications.length,
    read: false,
    ...overrides,
  });
}

function seedApproval(id: string, resolvedAt: number | null = null): void {
  t.state.approvals.push({ id, resolvedAt });
}

function seedChat(id: string, title: string, isPrivate: 0 | 1): void {
  t.state.chats.push({ id, title, isPrivate });
}

let warn: MockInstance;

beforeEach(() => {
  // Truncate in place: the mock DB captured these array references.
  t.state.notifications.length = 0;
  t.state.approvals.length = 0;
  t.state.chats.length = 0;
  t.state.enabled = true;
  t.state.enabledThrows = false;
  t.state.insertThrows = false;
  t.state.chatLookupThrows = false;
  t.state.deleteThrows = false;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('normalizeNotification', () => {
  it('assigns a uuid id, an epoch-ms timestamp, and the unread default', () => {
    const before = Date.now();
    const record = normalizeNotification({
      kind: 'run_finished',
      title: 'My Chat',
      body: 'Run finished',
    });
    const after = Date.now();

    expect(record.id).toMatch(UUID_RE);
    expect(record.createdAt).toBeGreaterThanOrEqual(before);
    expect(record.createdAt).toBeLessThanOrEqual(after);
    expect(record.read).toBe(false);
    expect(record.chatId).toBeNull();
    expect(record.monitorId).toBeNull();
    expect(record.refId).toBeNull();
    expect(record.kind).toBe('run_finished');
  });

  it('trims whitespace then caps the title at 120 and the body at 200', () => {
    const record = normalizeNotification({
      kind: 'run_finished',
      title: `   ${'a'.repeat(150)}   `,
      body: `  ${'b'.repeat(250)}  `,
    });
    expect(record.title).toBe('a'.repeat(120));
    expect(record.body).toBe('b'.repeat(200));
  });

  it('keeps refs that were given and coerces absent ones to null', () => {
    const record = normalizeNotification({
      kind: 'approval_needed',
      title: 'T',
      body: 'B',
      chatId: 'c-1',
      monitorId: 'm-1',
      refId: 'ap-1',
    });
    expect(record.chatId).toBe('c-1');
    expect(record.monitorId).toBe('m-1');
    expect(record.refId).toBe('ap-1');

    const explicit = normalizeNotification({
      kind: 'run_finished',
      title: 'T',
      body: 'B',
      chatId: null,
      monitorId: null,
      refId: null,
    });
    expect(explicit.chatId).toBeNull();
    expect(explicit.monitorId).toBeNull();
    expect(explicit.refId).toBeNull();
  });
});

describe('mapRunFinished', () => {
  it.each([
    ['completed', 'Run finished'],
    ['errored', 'Run failed'],
  ] as const)('maps a %s run to %j', (status, body) => {
    const input = mapRunFinished({ chatTitle: 'My Chat', status, chatId: 'c' });
    expect(input.kind).toBe('run_finished');
    expect(input.title).toBe('My Chat');
    expect(input.body).toBe(body);
    expect(input.chatId).toBe('c');
  });

  it.each([
    ['an empty title', ''],
    ['a whitespace title', '   '],
    ['a null title', null],
    ['a missing title', undefined],
  ])('falls back to the generic title for %s', (_label, chatTitle) => {
    const input = mapRunFinished({
      chatTitle,
      status: 'completed',
      chatId: 'c',
    });
    expect(input.title).toBe('Chat');
  });

  it('trims a padded title', () => {
    const input = mapRunFinished({
      chatTitle: '  My Chat  ',
      status: 'completed',
      chatId: 'c',
    });
    expect(input.title).toBe('My Chat');
  });
});

describe('mapScheduledRunFinished', () => {
  it.each([
    ['success', 'Scheduled run finished'],
    ['error', 'Scheduled run failed'],
  ] as const)('maps a %s scheduled run to %j', (status, body) => {
    const input = mapScheduledRunFinished({
      scheduleLabel: 'Daily digest',
      status,
      chatId: 'c',
    });
    expect(input.kind).toBe('run_finished');
    expect(input.title).toBe('Daily digest');
    expect(input.body).toBe(body);
    expect(input.chatId).toBe('c');
  });

  it('passes a null chatId through (run failed before its chat existed)', () => {
    const input = mapScheduledRunFinished({
      scheduleLabel: 'Daily digest',
      status: 'error',
      chatId: null,
    });
    expect(input.chatId).toBeNull();
  });
});

describe('mapApprovalNeeded', () => {
  it.each([
    ['ask_user', 'a question'],
    ['code_execution', 'code execution'],
    ['workspace_edit', 'a workspace edit'],
    ['workspace_create', 'a workspace file creation'],
    ['skill_edit', 'a skill edit'],
    ['schedule_change', 'a schedule change'],
    ['monitor_change', 'a monitor change'],
    ['mcp_tool', 'an MCP tool call'],
    ['page_read', 'a page read'],
  ] as [ToolKind, string][])('labels the %s kind as %j', (toolKind, label) => {
    const input = mapApprovalNeeded({
      approvalId: 'ap-1',
      toolKind,
      chatId: 'c',
    });
    expect(input.kind).toBe('approval_needed');
    expect(input.title).toBe(`Approval needed: ${label}`);
    expect(input.body).toBe('A run is waiting for your answer.');
    expect(input.chatId).toBe('c');
    expect(input.refId).toBe('ap-1');
  });

  it('falls back to a generic label for an unknown tool kind', () => {
    const input = mapApprovalNeeded({
      approvalId: 'ap-1',
      toolKind: 'some_future_kind' as ToolKind,
      chatId: 'c',
    });
    expect(input.title).toBe('Approval needed: an approval');
  });
});

describe('mapMonitorUpdate', () => {
  it('titles the update after the monitor and points at its chat', () => {
    const input = mapMonitorUpdate({
      monitorId: 'm-1',
      monitorTitle: 'AI regulation monitor',
      chatId: 'c-1',
    });
    expect(input.kind).toBe('monitor_update');
    expect(input.title).toBe('AI regulation monitor posted an update');
    expect(input.body).toBe('Open the monitor chat to read it.');
    expect(input.chatId).toBe('c-1');
    expect(input.monitorId).toBe('m-1');
  });
});

describe('listNotifications — dead approval cleanup', () => {
  it('deletes approval rows whose approval is resolved or gone', () => {
    seedApproval('ap-open');
    seedApproval('ap-resolved', 123);
    // 'ap-gone' has no approval row at all.
    seedRow({ id: 'n-open', kind: 'approval_needed', refId: 'ap-open' });
    seedRow({
      id: 'n-resolved',
      kind: 'approval_needed',
      refId: 'ap-resolved',
    });
    seedRow({ id: 'n-gone', kind: 'approval_needed', refId: 'ap-gone' });
    seedRow({ id: 'n-noref', kind: 'approval_needed', refId: null });

    expect(listNotifications().map((n) => n.id)).toEqual(['n-open']);
    // The dead rows are gone from the table, not merely hidden.
    expect(t.state.notifications.map((n) => n.id)).toEqual(['n-open']);
  });

  it('self-heals: resolving the approval later removes the notification', () => {
    seedApproval('ap-1');
    seedRow({ id: 'n-1', kind: 'approval_needed', refId: 'ap-1' });
    expect(listNotifications().map((n) => n.id)).toEqual(['n-1']);

    t.state.approvals[0].resolvedAt = Date.now();
    expect(listNotifications()).toEqual([]);
    expect(t.state.notifications).toEqual([]);
  });

  it('dead approval rows do not eat inbox slots under the cap', () => {
    // 60 dead rows plus 3 live ones: after the cleanup the 50-row cap counts
    // only live rows.
    for (let i = 0; i < 60; i++) {
      seedRow({
        id: `n-dead-${i}`,
        kind: 'approval_needed',
        refId: `ap-gone-${i}`,
        createdAt: 1000 + i,
      });
    }
    for (let i = 0; i < 3; i++) {
      seedRow({ id: `n-live-${i}`, createdAt: i + 1 });
    }

    expect(listNotifications().map((n) => n.id)).toEqual([
      'n-live-2',
      'n-live-1',
      'n-live-0',
    ]);
    expect(t.state.notifications).toHaveLength(3);
  });

  it('does not touch non-approval kinds', () => {
    seedRow({ id: 'n-run', kind: 'run_finished', refId: 'ap-gone' });
    seedRow({ id: 'n-run-noref', kind: 'run_finished', refId: null });
    seedRow({ id: 'n-monitor', kind: 'monitor_update', refId: null });

    expect(
      listNotifications()
        .map((n) => n.id)
        .sort(),
    ).toEqual(['n-monitor', 'n-run', 'n-run-noref']);
  });

  it('lists newest first and caps the inbox at 50 rows', () => {
    for (let i = 1; i <= 60; i++) {
      seedRow({ id: `n-${i}`, createdAt: i });
    }
    const listed = listNotifications();
    expect(listed).toHaveLength(50);
    expect(listed[0].createdAt).toBe(60);
    expect(listed[49].createdAt).toBe(11);
  });
});

describe('markNotificationsRead', () => {
  it('marks every row without ids and returns the list', () => {
    seedRow({ id: 'n-1' });
    seedRow({ id: 'n-2', read: true });
    seedRow({ id: 'n-dead', kind: 'approval_needed', refId: 'ap-gone' });

    const listed = markNotificationsRead();
    // Mark-all updates every row present at that moment; the returned list
    // drops the dead approval row, which the cleanup deletes outright.
    expect(t.state.notifications.map((n) => [n.id, n.read])).toEqual([
      ['n-1', true],
      ['n-2', true],
    ]);
    expect(listed.map((n) => n.id)).toEqual(['n-1', 'n-2']);
    expect(listed.every((n) => n.read)).toBe(true);
  });

  it('marks only the given ids', () => {
    seedRow({ id: 'n-1' });
    seedRow({ id: 'n-2' });

    markNotificationsRead(['n-1']);
    expect(t.state.notifications.map((n) => [n.id, n.read])).toEqual([
      ['n-1', true],
      ['n-2', false],
    ]);
  });

  it('treats an empty id list as mark-all (the route contract)', () => {
    seedRow({ id: 'n-1' });
    seedRow({ id: 'n-2' });

    markNotificationsRead([]);
    expect(t.state.notifications.every((n) => n.read)).toBe(true);
  });

  it('ignores ids that match no row', () => {
    seedRow({ id: 'n-1' });

    markNotificationsRead(['nope']);
    expect(t.state.notifications[0].read).toBe(false);
  });
});

describe('clearChatNotifications', () => {
  it("deletes the chat's run_finished and monitor_update rows only", () => {
    seedRow({ id: 'n-run', kind: 'run_finished', chatId: 'c-1' });
    seedRow({ id: 'n-mon', kind: 'monitor_update', chatId: 'c-1' });
    seedRow({ id: 'n-ap', kind: 'approval_needed', chatId: 'c-1' });
    seedRow({ id: 'n-other', kind: 'run_finished', chatId: 'c-2' });
    seedRow({ id: 'n-null', kind: 'run_finished', chatId: null });

    clearChatNotifications('c-1');

    expect(t.state.notifications.map((n) => n.id)).toEqual([
      'n-ap',
      'n-other',
      'n-null',
    ]);
  });
});

describe('clearNotifications', () => {
  it('empties the inbox', () => {
    seedRow({ id: 'n-1' });
    seedRow({ id: 'n-2' });

    clearNotifications();
    expect(t.state.notifications).toEqual([]);
  });
});

describe('recordNotification gating and never-throw', () => {
  const input: NotificationInput = {
    kind: 'run_finished',
    title: 'My Chat',
    body: 'Run finished',
    chatId: 'c-1',
  };

  it('records a normalized row while enabled', () => {
    t.state.enabled = true;
    recordNotification(input);

    expect(t.state.notifications).toHaveLength(1);
    const row = t.state.notifications[0];
    expect(row.id).toMatch(UUID_RE);
    expect(row.kind).toBe('run_finished');
    expect(row.title).toBe('My Chat');
    expect(row.body).toBe('Run finished');
    expect(row.chatId).toBe('c-1');
    expect(row.read).toBe(false);
    expect(typeof row.createdAt).toBe('number');
  });

  it('records nothing while the setting is off', () => {
    t.state.enabled = false;
    recordNotification(input);
    expect(t.state.notifications).toEqual([]);
  });

  it('fails closed when the setting read throws', () => {
    t.state.enabledThrows = true;
    expect(() => recordNotification(input)).not.toThrow();
    expect(t.state.notifications).toEqual([]);
  });

  it('warns and drops when the insert throws', () => {
    t.state.insertThrows = true;
    expect(() => recordNotification(input)).not.toThrow();
    expect(t.state.notifications).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      '[notifications] failed to record notification:',
      expect.any(Error),
    );
  });

  it('prunes past-retention read rows after a successful insert', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const retentionMs = 30 * dayMs;
    seedRow({
      id: 'old-read',
      read: true,
      createdAt: Date.now() - retentionMs - dayMs,
    });
    seedRow({
      id: 'old-unread',
      read: false,
      createdAt: Date.now() - retentionMs - dayMs,
    });

    recordNotification(input);

    const ids = t.state.notifications.map((n) => n.id);
    expect(ids).not.toContain('old-read');
    expect(ids).toContain('old-unread');
    expect(ids).toHaveLength(2); // the new record stands
  });

  it('does not prune when the insert failed (pruning rides on insert success)', () => {
    t.state.insertThrows = true;
    const dayMs = 24 * 60 * 60 * 1000;
    seedRow({
      id: 'old-read',
      read: true,
      createdAt: Date.now() - 30 * dayMs - dayMs,
    });

    recordNotification(input);

    // The failed insert skipped the prune; the old row is untouched.
    expect(t.state.notifications.map((n) => n.id)).toEqual(['old-read']);
  });

  it('a throwing prune does not break recording', () => {
    t.state.deleteThrows = true;

    expect(() => recordNotification(input)).not.toThrow();

    // The insert still stands; only the prune failed (and warned itself).
    expect(t.state.notifications).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(
      '[notifications] failed to prune old read notifications:',
      expect.any(Error),
    );
    expect(warn).not.toHaveBeenCalledWith(
      '[notifications] failed to record notification:',
      expect.any(Error),
    );
  });
});

describe('pruneOldReadNotifications', () => {
  // Mirrors the store's READ_RETENTION_MS (not exported); the boundary test
  // pins it deliberately — changing the window must update this test.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const RETENTION_MS = 30 * DAY_MS;

  it('deletes read notifications older than the retention window', () => {
    const now = Date.now();
    seedRow({
      id: 'old-read',
      read: true,
      createdAt: now - RETENTION_MS - DAY_MS,
    });
    seedRow({ id: 'recent-read', read: true, createdAt: now - DAY_MS });

    pruneOldReadNotifications();

    expect(t.state.notifications.map((n) => n.id)).toEqual(['recent-read']);
  });

  it('never deletes unread notifications, whatever their age', () => {
    const now = Date.now();
    seedRow({
      id: 'ancient-unread',
      read: false,
      createdAt: now - 365 * DAY_MS,
    });
    seedRow({ id: 'old-read', read: true, createdAt: now - 365 * DAY_MS });

    pruneOldReadNotifications();

    expect(t.state.notifications.map((n) => n.id)).toEqual(['ancient-unread']);
  });

  it('pins the boundary: strict less-than keeps a row exactly at the cutoff', () => {
    vi.useFakeTimers();
    const now = Date.parse('2026-12-28T00:00:00Z');
    vi.setSystemTime(now);

    // The DELETE binds `created_at < now - RETENTION`: a row exactly at the
    // cutoff is NOT deleted; one millisecond older is.
    seedRow({ id: 'at-cutoff', read: true, createdAt: now - RETENTION_MS });
    seedRow({ id: 'just-over', read: true, createdAt: now - RETENTION_MS - 1 });

    pruneOldReadNotifications();

    expect(t.state.notifications.map((n) => n.id)).toEqual(['at-cutoff']);
  });

  it('warns and does not propagate when the delete throws', () => {
    t.state.deleteThrows = true;
    expect(() => pruneOldReadNotifications()).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      '[notifications] failed to prune old read notifications:',
      expect.any(Error),
    );
  });
});

describe('notifyRunFinished', () => {
  it('stores the chat title for a public chat', () => {
    seedChat('c-1', 'Quantum computing basics', 0);
    notifyRunFinished('c-1', 'completed');

    expect(t.state.notifications).toHaveLength(1);
    expect(t.state.notifications[0].title).toBe('Quantum computing basics');
    expect(t.state.notifications[0].body).toBe('Run finished');
    expect(t.state.notifications[0].chatId).toBe('c-1');
  });

  it('stores a generic title for a private chat (no user-authored text)', () => {
    seedChat('c-1', 'My secret research', 1);
    notifyRunFinished('c-1', 'errored');

    expect(t.state.notifications).toHaveLength(1);
    expect(t.state.notifications[0].title).toBe('Chat');
    expect(t.state.notifications[0].body).toBe('Run failed');
    expect(t.state.notifications[0].chatId).toBe('c-1');
  });

  it('falls back to the generic title when the chat row is gone', () => {
    notifyRunFinished('c-gone', 'completed');
    expect(t.state.notifications).toHaveLength(1);
    expect(t.state.notifications[0].title).toBe('Chat');
  });

  it('records nothing while the inbox is disabled', () => {
    t.state.enabled = false;
    seedChat('c-1', 'My Chat', 0);
    notifyRunFinished('c-1', 'completed');
    expect(t.state.notifications).toEqual([]);
  });

  it('warns and records nothing when the chat lookup throws', () => {
    t.state.chatLookupThrows = true;
    expect(() => notifyRunFinished('c-1', 'completed')).not.toThrow();
    expect(t.state.notifications).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      '[notifications] failed to record run notification:',
      expect.any(Error),
    );
  });
});
