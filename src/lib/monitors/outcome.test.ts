import { describe, expect, it } from 'vitest';
import { appendChartWidget, appendWidget } from '@/lib/widgets/envelope';
import { checkUpdateContent } from './outcome';

const call = (id: string, over: Record<string, unknown> = {}) =>
  appendWidget('', 'tool_call', {
    id,
    type: 'set_check_outcome',
    status: 'success',
    outcome: 'update',
    query: 'New launch date',
    ...over,
  });
const search = appendWidget('', 'tool_call', {
  id: 's1',
  type: 'web_search',
  status: 'success',
  query: 'launch',
});
const chart = (id: string, chartId = id) =>
  appendChartWidget('', { id, chartId });

describe('checkUpdateContent', () => {
  it('posts earlier charts in order, then the write-up without tool calls', () => {
    const content = checkUpdateContent(
      `Looking.\n\n${search}${chart('p1')}More notes.\n\n${chart('p2')}${call('o1')}Launched.\n\n${search}${chart('p3')}It is live.`,
    );

    expect(content).toBe(
      `${chart('p1')}${chart('p2')}Launched.\n\n\n${chart('p3')}It is live.`,
    );
  });

  it('does not repeat an earlier chart the write-up shows again', () => {
    expect(
      checkUpdateContent(
        `${chart('p1', 'c1')}${chart('p2', 'c2')}${call('o1')}Prices rose.\n\n${chart('p3', 'c1')}`,
      ),
    ).toBe(`${chart('p2', 'c2')}Prices rose.\n\n${chart('p3', 'c1')}`);
  });

  it.each([
    ['nothing', ''],
    ['only whitespace', ' \n\n'],
    ['only thinking', '<think>All done.</think>'],
    ['thinking that was cut off', '<think>Now I will write'],
    ['only widgets', search + chart('p1')],
  ])('posts the whole answer when %s follows the call', (_name, after) => {
    const content = checkUpdateContent(
      `Launched on May 1.\n\n${call('o1')}${after}`,
    );

    expect(content).toContain('Launched on May 1.');
    expect(content).not.toContain('yaawc:tool_call');
    if (after.includes('yaawc:chart')) expect(content).toContain(chart('p1'));
  });

  it('posts the whole answer when there is no outcome call', () => {
    expect(checkUpdateContent(`Before. ${search}After.`)).toBe(
      'Before. \nAfter.',
    );
  });

  it.each([
    ['a blank reason', { query: ' ' }],
    ['an error', { status: 'error', error: 'invalid outcome' }],
  ])('ignores a call refused for %s', (_name, refused) => {
    expect(
      checkUpdateContent(
        `Notes.\n\n${call('o1', refused)}Trying again.\n\n${call('o2')}Launched.`,
      ),
    ).toBe('Launched.');
  });

  it('keeps the write-up when a repeated call follows it', () => {
    const content = checkUpdateContent(
      `Notes.\n\n${call('o1')}Launched.\n\n${call('o2')}Done.`,
    );

    expect(content).toContain('Launched.');
    expect(content).toContain('Done.');
    expect(content).not.toContain('Notes.');
    expect(content).not.toContain('yaawc:tool_call');
  });
});
