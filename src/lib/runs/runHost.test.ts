import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Approval settlement in the run host: `markOpenApprovalsCancelled` /
 * `markOpenApprovalsInterrupted` resolve every open approval for a message
 * with the right resolution kind. Settled approvals leave the notification
 * inbox through the store's query-time filter (no run-host side effect),
 * covered by the store and e2e tests instead.
 */

const state = vi.hoisted(() => ({
  /** The `.set({...})` payload of the last update. */
  lastUpdate: null as Record<string, unknown> | null,
  /** Eq-filter values the fake db was asked for, in order. */
  eqValues: [] as unknown[],
}));

const mocks = vi.hoisted(() => ({
  mapApprovalNeeded: vi.fn(),
  notifyRunFinished: vi.fn(),
  recordNotification: vi.fn(),
}));

vi.mock('@/lib/notifications/store', () => mocks);

vi.mock('@/lib/db/schema', () => ({
  approvalRequests: {
    __table: 'approval_requests',
    id: 'id',
    messageId: 'message_id',
    resolvedAt: 'resolved_at',
    response: 'response',
    resolutionKind: 'resolution_kind',
  },
  chats: { __table: 'chats', id: 'id', title: 'title' },
  runEvents: { __table: 'run_events' },
  schedules: { __table: 'schedules' },
  workflows: { __table: 'workflows' },
  messages: { __table: 'messages' },
}));

vi.mock('drizzle-orm', () => ({
  eq: (column: string, value: unknown) => ({ __eq: { column, value } }),
  ne: (column: string, value: unknown) => ({ __ne: { column, value } }),
  isNull: (column: string) => ({ __isNull: column }),
  and: (...clauses: unknown[]) => ({ __and: clauses }),
  asc: (column: string) => ({ __asc: column }),
  sql: vi.fn(() => ({})),
}));

vi.mock('@/lib/db', () => {
  type Clause = {
    __and?: Clause[];
    __eq?: { column: string; value: unknown };
  };

  const eqValuesOf = (clause: Clause): unknown[] =>
    clause.__eq
      ? [clause.__eq.value]
      : (clause.__and ?? []).flatMap(eqValuesOf);

  return {
    default: {
      // `await db.update(...).set(...).where(...).execute()` — the only db
      // surface `markOpenApprovals*` touches.
      update: (table: { __table: string }) => ({
        set: (values: Record<string, unknown>) => ({
          where: (clause: Clause) => {
            state.eqValues.push(...eqValuesOf(clause));
            return {
              execute: async () => {
                if (table.__table === 'approval_requests') {
                  state.lastUpdate = values;
                }
                return { changes: 0 };
              },
            };
          },
        }),
      }),
    },
  };
});

vi.mock('./runHub', () => ({
  pushEvent: vi.fn(),
  pauseRun: vi.fn(),
  terminateRun: vi.fn(),
  setRunStatus: vi.fn(),
  registerReconstructedRun: vi.fn(),
  setEventPersister: vi.fn(),
}));

vi.mock('./runEventsPersistence', () => ({
  enqueueRunEvent: vi.fn(),
  flushRunEvents: vi.fn(),
  dropRunEventBuffer: vi.fn(),
}));

vi.mock('@/lib/db/queries', () => ({
  insertPartialAssistantRow: vi.fn(),
  updateAssistantRow: vi.fn(),
  sumMessageContentChars: vi.fn(),
}));

vi.mock('./checkpointer', () => ({
  deleteCheckpoint: vi.fn(),
}));

import {
  markOpenApprovalsCancelled,
  markOpenApprovalsInterrupted,
} from './runHost';

beforeEach(() => {
  state.lastUpdate = null;
  state.eqValues = [];
  vi.clearAllMocks();
});

describe('markOpenApprovalsCancelled', () => {
  it('settles open approvals as cancelled', async () => {
    await markOpenApprovalsCancelled('msg-1');
    expect(state.lastUpdate).toMatchObject({ resolutionKind: 'cancelled' });
    // The update filtered on this message's open rows.
    expect(state.eqValues).toEqual(['msg-1']);
  });
});

describe('markOpenApprovalsInterrupted', () => {
  it('settles open approvals as interrupted at boot', async () => {
    await markOpenApprovalsInterrupted('msg-2');
    expect(state.lastUpdate).toMatchObject({ resolutionKind: 'interrupted' });
    expect(state.eqValues).toEqual(['msg-2']);
  });
});
