import { describe, expect, it } from 'vitest';
import {
  changeRows,
  checkTokens,
  draftChanges,
  monitorActivityKey,
  monitorChatHref,
  noticeHeadline,
  noticeState,
  revisionChanges,
  type MonitorDraft,
} from './display';

describe('monitor display helpers', () => {
  it('routes monitor chats inside their workspace', () => {
    expect(monitorChatHref('c1', null)).toBe('/c/c1');
    expect(monitorChatHref('c1', 'w1')).toBe('/workspaces/w1/c/c1');
  });

  it('keys activity on revision, last check, and last update', () => {
    const base = { revision: 1, lastCheckAt: null, lastUpdateAt: null };
    const key = monitorActivityKey(base);
    expect(monitorActivityKey({ ...base })).toBe(key);
    expect(monitorActivityKey({ ...base, revision: 2 })).not.toBe(key);
    expect(monitorActivityKey({ ...base, lastCheckAt: 'x' })).not.toBe(key);
    expect(monitorActivityKey({ ...base, lastUpdateAt: 'x' })).not.toBe(key);
  });

  it('sums v2 token usage and ignores anything else', () => {
    const usage = (total_tokens: number) => ({
      input_tokens: 0,
      output_tokens: 0,
      total_tokens,
    });
    expect(
      checkTokens({
        version: 2,
        perModel: [
          { provider: 'p', model: 'a', usage: usage(10) },
          { provider: 'p', model: 'b', usage: usage(5) },
        ],
      }),
    ).toBe(15);
    expect(checkTokens({ version: 2, perModel: [] })).toBeNull();
    expect(checkTokens(null)).toBeNull();
    expect(checkTokens({ usage: { total_tokens: 3 } })).toBeNull();
  });

  it('describes cadence, timezone, and status changes as rows', () => {
    expect(
      changeRows({
        from: {
          cronExpression: '0 9 * * *',
          timezone: 'UTC',
          status: 'active',
        },
        to: {
          cronExpression: '0 9 * * 1',
          timezone: 'Europe/Berlin',
          status: 'paused',
        },
      }),
    ).toEqual([
      {
        label: 'Cadence',
        from: 'daily 09:00 (0 9 * * *)',
        to: 'Mondays 09:00 (0 9 * * 1)',
      },
      { label: 'Timezone', from: 'UTC', to: 'Europe/Berlin' },
      { label: 'Status', from: 'Active', to: 'Paused' },
    ]);
    expect(changeRows({ from: {}, to: { prompt: 'new' } })).toEqual([]);
  });

  it('prefers readable cadences the caller already has', () => {
    expect(
      changeRows(
        {
          from: { cronExpression: '0 9 * * *' },
          to: { cronExpression: '*/5 9 * * *' },
        },
        { from: 'every morning', to: 'often' },
      )[0],
    ).toEqual({
      label: 'Cadence',
      from: 'every morning (0 9 * * *)',
      to: 'often (*/5 9 * * *)',
    });
  });

  it('headlines what an automatic change did', () => {
    expect(
      noticeHeadline({
        from: { cronExpression: '0 9 * * *' },
        to: { cronExpression: '0 9 * * 1' },
      }),
    ).toBe('Monitor slowed from daily 09:00 to Mondays 09:00');
    expect(
      noticeHeadline({ from: { status: 'active' }, to: { status: 'paused' } }),
    ).toBe('Monitor paused');
    expect(
      noticeHeadline({ from: { status: 'paused' }, to: { status: 'active' } }),
    ).toBe('Monitor resumed');
    expect(
      noticeHeadline({
        from: { oneOffChecks: true },
        to: { oneOffChecks: false },
      }),
    ).toBe('Monitor one-off checks turned off');
    expect(noticeHeadline({ from: {}, to: {} })).toBe('Monitor changed');
  });

  it('lists what a revision changed from the one before', () => {
    const previous = {
      cronExpression: '0 9 * * *',
      timezone: 'UTC',
      status: 'active' as const,
      oneOffChecks: false,
      prompt: 'a',
    };
    expect(revisionChanges(previous, undefined)).toEqual([]);
    expect(revisionChanges(previous, previous)).toEqual([]);
    expect(
      revisionChanges(
        { ...previous, status: 'completed', oneOffChecks: true, prompt: 'b' },
        previous,
      ),
    ).toEqual([
      'Status: Active → Completed',
      'One-off checks: Off → On',
      'Prompt edited',
    ]);
  });

  it('only lets the latest notice undo', () => {
    expect(noticeState(3, 3, undefined)).toBe('latest');
    expect(noticeState(3, 4, 'undo')).toBe('undone');
    expect(noticeState(3, 4, 'ui')).toBe('superseded');
  });

  it('patches only the fields a draft changes', () => {
    const saved: MonitorDraft = {
      title: 'T',
      prompt: 'P',
      cron: '0 9 * * *',
      timezone: 'UTC',
      oneOffChecks: false,
      chatModel: { provider: 'p', name: 'm' },
      systemModel: null,
    };
    expect(
      draftChanges(saved, {
        ...saved,
        title: ' T ',
        chatModel: { provider: 'p', name: 'm' },
      }),
    ).toEqual({});
    expect(
      draftChanges(saved, {
        ...saved,
        cron: ' 0 10 * * * ',
        oneOffChecks: true,
        systemModel: { provider: 'p', name: 's' },
      }),
    ).toEqual({
      cron: '0 10 * * *',
      oneOffChecks: true,
      systemModel: { provider: 'p', name: 's' },
    });
  });
});
