import { describe, expect, it } from 'vitest';
import type { ToolCallPayload } from './envelope';
import {
  describeSubagentActivity,
  summarizeSubagentProgress,
} from './subagentActivity';

const call = (
  type: string,
  status: ToolCallPayload['status'],
  attrs: Partial<ToolCallPayload> = {},
): ToolCallPayload => ({ id: `${type}-${status}`, type, status, ...attrs });

describe('describeSubagentActivity', () => {
  it('describes the most recently started call that is still running', () => {
    expect(
      describeSubagentActivity([
        call('web_search', 'running', { query: 'old town museums' }),
        call('url_fetch', 'running', { count: 3, query: 'opening hours' }),
        call('web_search', 'success', { query: 'finished' }),
      ]),
    ).toBe('Reading 3 pages: opening hours');
  });

  it('falls back to a phase when no call is running', () => {
    expect(describeSubagentActivity([])).toBe('Starting…');
    expect(describeSubagentActivity([call('web_search', 'success')])).toBe(
      'Reviewing results…',
    );
  });
});

describe('summarizeSubagentProgress', () => {
  it('totals searches and pages, ignoring failed calls', () => {
    expect(
      summarizeSubagentProgress([
        call('web_search', 'success'),
        call('image_search', 'running'),
        call('web_search', 'error'),
        call('url_fetch', 'success', { count: 4 }),
        call('pdf_loader', 'success'),
      ]),
    ).toBe('2 searches · 5 pages');
    expect(summarizeSubagentProgress([call('web_search', 'running')])).toBe(
      '1 search',
    );
    expect(summarizeSubagentProgress([])).toBe('');
  });
});
