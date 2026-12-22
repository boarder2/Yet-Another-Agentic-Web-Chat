import { Document } from '@langchain/core/documents';
import { describe, expect, it } from 'vitest';
import { appendWidget } from '@/lib/widgets/envelope';
import { groupSources, sourceName } from './sources';

const source = (metadata: Record<string, unknown>) =>
  new Document({ pageContent: 'text', metadata });

describe('sourceName', () => {
  it.each([
    [{ url: 'https://www.reuters.com/a/b', title: 'A' }, 'reuters.com'],
    [{ url: 'https://en.wikipedia.org/wiki/X' }, 'en.wikipedia.org'],
    [{ url: 'File', title: 'notes.md' }, 'notes.md'],
    [{ url: '/docs/capabilities/x', source: 'yaawc_docs' }, 'YAAWC docs'],
    [{ url: 'not a url' }, 'not a url'],
  ])('names %o', (metadata, name) => {
    expect(sourceName(source(metadata))).toBe(name);
  });
});

describe('groupSources', () => {
  const sources = [
    source({ sourceId: 1, processingType: 'preview-only' }),
    source({ sourceId: 2, processingType: 'url-full-content' }),
    source({ sourceId: 5, processingType: 'preview-only' }),
    source({ sourceId: 7, processingType: 'url-content-extraction' }),
  ];
  const numbers = (answer: string) =>
    groupSources(answer, sources).map((group) => [
      group.label,
      group.sources.map(({ number }) => number),
    ]);

  it('separates cited, read and merely found sources, keeping their numbers', () => {
    expect(numbers('A claim[7]. Another[5].')).toEqual([
      ['Cited', [5, 7]],
      ['Read', [2]],
      ['Found in search', [1]],
    ]);
  });

  it('ignores citations the reader does not see in the answer', () => {
    expect(numbers('<think>Maybe[1]</think>No claim, `list[5]`.')).toEqual([
      ['Read', [2, 7]],
      ['Found in search', [1, 5]],
    ]);
  });

  it('reads only the answer around widgets, whatever their text contains', () => {
    const panel = appendWidget('Intro claim[7].', 'panel', {
      id: 'p',
      columns: [
        {
          idx: 0,
          model: 'm',
          status: 'success',
          responseText: 'hmm</think>Column answer[2].',
        },
      ],
    });
    expect(numbers(`${panel}Final claim[1].`)[0]).toEqual(['Cited', [1, 7]]);
  });

  it('does not count a response stopped while it was still reasoning', () => {
    expect(numbers('<think>Maybe the first one[1]')[0][0]).toBe('Read');
  });

  it('handles older sources with shared numbers, or none', () => {
    const shared = [source({ sourceId: 1 }), source({ sourceId: 1 })];
    expect(groupSources('Claim[1].', shared)).toEqual([
      { label: 'Cited', sources: [{ source: shared[0], number: 1 }] },
      { label: 'Read', sources: [{ source: shared[1], number: 1 }] },
    ]);
    const unnumbered = [source({}), source({})];
    expect(groupSources('Claim[2].', unnumbered)[0]).toEqual({
      label: 'Cited',
      sources: [{ source: unnumbered[1], number: 2 }],
    });
  });
});
