import { describe, expect, it } from 'vitest';
import {
  approvalStatuses,
  seedApprovalActions,
  type PendingApprovalRecord,
} from './pendingApprovals';
import { initialChatStreamState, reduceStreamEvent } from './reducer';

const record = (
  toolKind: string,
  payload: Record<string, unknown> = {},
  overrides: Partial<PendingApprovalRecord> = {},
): PendingApprovalRecord => ({
  approvalId: `ap-${toolKind}`,
  messageId: 'user-1',
  toolKind,
  payload,
  ...overrides,
});

const KINDS = [
  'ask_user',
  'code_execution',
  'workspace_edit',
  'workspace_create',
  'skill_edit',
  'schedule_change',
  'monitor_change',
  'mcp_tool',
  'page_read',
];

const restore = (records: PendingApprovalRecord[]) =>
  seedApprovalActions(records, 'ai-1').reduce(
    (state, action) => reduceStreamEvent(state, action).state,
    initialChatStreamState(),
  );

describe('seedApprovalActions', () => {
  it.each([
    ['ask_user', 'questions', 'questionId'],
    ['code_execution', 'executions', 'executionId'],
    ['workspace_edit', 'editApprovals', 'approvalId'],
    ['workspace_create', 'editApprovals', 'approvalId'],
    ['skill_edit', 'skillEditApprovals', 'approvalId'],
    ['schedule_change', 'scheduleChangeApprovals', 'approvalId'],
    ['monitor_change', 'monitorChangeApprovals', 'approvalId'],
    ['mcp_tool', 'mcpApprovals', 'approvalId'],
  ] as const)('restores %s into %s as pending', (kind, slice, idKey) => {
    const [action, ...others] = seedApprovalActions(
      // A payload cannot pass itself off as answered or as another approval.
      [record(kind, { note: 'kept', status: 'accepted', [idKey]: 'forged' })],
      'ai-1',
    );

    expect(others).toEqual([]);
    expect(action).toMatchObject({ type: 'seed_approvals', messageId: 'ai-1' });
    expect(action[slice]).toEqual([
      expect.objectContaining({
        [idKey]: `ap-${kind}`,
        note: 'kept',
        status: 'pending',
      }),
    ]);
  });

  it('restores a page read as a request', () => {
    const [action] = seedApprovalActions(
      [record('page_read', { reason: 'To see it.', mode: 'viewport' })],
      'ai-1',
    );
    expect(action.pageReads).toEqual([
      { approvalId: 'ap-page_read', reason: 'To see it.', mode: 'viewport' },
    ]);
  });

  it('fills the fields older payloads may lack', () => {
    const [action] = seedApprovalActions(
      [record('schedule_change'), record('mcp_tool')],
      'ai-1',
    );
    expect(action.scheduleChangeApprovals?.[0]).toMatchObject({
      timezone: null,
      systemModel: null,
    });
    expect(action.mcpApprovals?.[0].arguments).toEqual({});
  });

  it('puts every approval in the running answer’s bucket', () => {
    const actions = seedApprovalActions(
      [
        record('ask_user', {}, { approvalId: 'q-1' }),
        record('ask_user', {}, { approvalId: 'q-2', messageId: 'user-2' }),
        record('mcp_tool'),
      ],
      'ai-1',
    );
    expect(actions).toHaveLength(1);
    expect(actions[0].questions?.map((q) => q.questionId)).toEqual([
      'q-1',
      'q-2',
    ]);
    expect(actions[0].mcpApprovals).toHaveLength(1);
  });

  it('falls back to one bucket per message without a running answer', () => {
    const actions = seedApprovalActions(
      [
        record('ask_user', {}, { messageId: 'user-1' }),
        record('ask_user', {}, { messageId: 'user-2' }),
      ],
      undefined,
    );
    expect(actions.map((a) => a.messageId)).toEqual(['user-1', 'user-2']);
  });

  it('returns nothing to dispatch when nothing is pending', () => {
    expect(seedApprovalActions([], 'ai-1')).toEqual([]);
  });
});

describe('approvalStatuses', () => {
  it('is empty for a fresh chat', () => {
    expect(approvalStatuses(initialChatStreamState()).size).toBe(0);
  });

  it('finds an approval of every kind once restored', () => {
    const statuses = approvalStatuses(
      restore(KINDS.map((kind) => record(kind))),
    );
    expect([...statuses.keys()].sort()).toEqual(
      KINDS.map((kind) => `ap-${kind}`).sort(),
    );
  });

  it('reports an answered approval with its answer, across messages', () => {
    const state = restore([record('ask_user'), record('skill_edit')]);
    state.pendingSkillEditApprovals['ai-1'][0].status = 'rejected';
    state.pendingQuestions['ai-2'] = [
      { ...state.pendingQuestions['ai-1'][0], questionId: 'later' },
    ];

    expect(approvalStatuses(state)).toEqual(
      new Map([
        ['ap-ask_user', 'pending'],
        ['later', 'pending'],
        ['ap-skill_edit', 'rejected'],
      ]),
    );
  });
});
