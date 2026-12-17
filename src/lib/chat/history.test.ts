import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appendWidget } from '@/lib/widgets/envelope';
import type { messages } from '@/lib/db/schema';

type Row = typeof messages.$inferSelect;

const db = vi.hoisted(() => ({
  rows: [] as Row[],
  compactions: [] as Row[],
}));
vi.mock('@/lib/db/queries', () => ({
  getChatMessages: async () => db.rows,
  getCompactionRows: async () => db.compactions,
}));

const { loadChatHistory } = await import('./history');

const row = (
  id: number,
  role: Row['role'],
  content: string,
  metadata: Record<string, unknown> = {},
): Row => ({
  id,
  chatId: 'c1',
  messageId: `m${id}`,
  role,
  content,
  sanitizedContent: null,
  metadata: JSON.stringify(metadata),
});

const contents = async (opts?: Parameters<typeof loadChatHistory>[1]) =>
  (await loadChatHistory('c1', opts)).map((m) => [m.getType(), m.content]);

beforeEach(() => {
  db.rows = [
    row(1, 'user', 'first question'),
    row(2, 'assistant', 'first answer'),
    row(3, 'user', 'second question'),
    row(4, 'assistant', 'second answer'),
    row(5, 'user', 'current'),
  ];
  db.compactions = [];
});

describe('loadChatHistory', () => {
  it('replays every message but the excluded one', async () => {
    expect(await contents({ excludeMessageId: 'm5' })).toEqual([
      ['human', 'first question'],
      ['ai', 'first answer'],
      ['human', 'second question'],
      ['ai', 'second answer'],
    ]);
  });

  it('starts from the latest compaction summary', async () => {
    db.compactions = [
      row(10, 'compaction', 'old summary', { compactedUpTo: 1 }),
      row(11, 'compaction', 'summary', { compactedUpTo: 2 }),
    ];

    const history = await contents({ excludeMessageId: 'm5' });

    expect(history[0][0]).toBe('system');
    expect(history[0][1]).toContain('summary');
    expect(history[0][1]).not.toContain('old summary');
    expect(history.slice(1)).toEqual([
      ['human', 'second question'],
      ['ai', 'second answer'],
    ]);
  });

  it('ignores a legacy compaction that stored a messageId', async () => {
    db.compactions = [
      row(10, 'compaction', 'summary', { compactedUpTo: 'm2' }),
    ];

    expect(await contents({ excludeMessageId: 'm5' })).toHaveLength(4);
  });

  it('keeps only the newest messages within a budget', async () => {
    expect(
      await contents({
        excludeMessageId: 'm5',
        budgetChars: 'second question'.length + 'second answer'.length,
      }),
    ).toEqual([
      ['human', 'second question'],
      ['ai', 'second answer'],
    ]);
  });

  it('counts the summary against the budget', async () => {
    db.compactions = [row(10, 'compaction', 'sum', { compactedUpTo: 1 })];

    const history = await contents({
      excludeMessageId: 'm5',
      budgetChars: 'sum'.length + 'second answer'.length,
    });

    expect(history.map(([type]) => type)).toEqual(['system', 'human', 'ai']);
  });

  it('keeps only the summary when it fills the budget', async () => {
    db.compactions = [row(10, 'compaction', 'sum', { compactedUpTo: 1 })];

    const history = await contents({ excludeMessageId: 'm5', budgetChars: 3 });

    expect(history.map(([type]) => type)).toEqual(['system']);
  });

  it("adds kept turns' tool evidence, newest first, skipping what does not fit", async () => {
    const turns =
      'first question'.length +
      'first answer'.length +
      'second question'.length +
      'second answer'.length;
    db.rows.push(
      row(6, 'system', 'small output', { parentMessageId: 'm2' }),
      row(7, 'system', 'x'.repeat(1000), { parentMessageId: 'm4' }),
      row(8, 'system', 'current skill', { parentMessageId: 'm5' }),
    );

    const history = await contents({
      excludeMessageId: 'm5',
      budgetChars: turns + 'small output'.length + 'current skill'.length,
    });

    expect(history.map(([type]) => type)).toEqual([
      'human',
      'ai',
      'human',
      'ai',
    ]);
    expect(history[1][1]).toContain('small output');
    expect(history[3][1]).toBe('second answer');
    expect(JSON.stringify(history)).not.toContain('current skill');
  });

  it('keeps an image-only user message when budgeted', async () => {
    db.rows.splice(2, 1, row(3, 'user', '', { images: ['missing-image'] }));

    const history = await contents({
      excludeMessageId: 'm5',
      budgetChars: 'second answer'.length,
    });

    expect(history.map(([type]) => type)).toEqual(['human', 'ai']);
  });

  it('drops widget-only rows when budgeted', async () => {
    db.rows.splice(
      4,
      1,
      row(5, 'assistant', appendWidget('', 'monitor_notice', { id: 'n1' })),
    );

    expect(await contents({ budgetChars: 'second answer'.length })).toEqual([
      ['human', '[The conversation so far:]'],
      ['ai', 'second answer'],
    ]);
  });

  it('opens with a user turn when the chat starts with an update', async () => {
    db.rows = [row(1, 'assistant', 'baseline update'), row(2, 'user', 'q')];

    expect(await contents({ excludeMessageId: 'm2' })).toEqual([
      ['human', '[The conversation so far:]'],
      ['ai', 'baseline update'],
    ]);
  });
});
