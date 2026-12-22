import { Document } from '@langchain/core/documents';
import { describe, expect, it } from 'vitest';
import {
  citedClaims,
  findCitedSource,
  remapCitations,
  replaceCitations,
} from './citations';

const source = (sourceId?: number) =>
  new Document({ pageContent: '', metadata: { sourceId } });

describe('citations', () => {
  it('rewrites single and grouped markers', () => {
    expect(replaceCitations('a[1] b[2, 3]', (n) => `<${n.join('+')}>`)).toBe(
      'a<1> b<2+3>',
    );
  });

  it.each([
    'use `rows[1]` here',
    '```ts\nrows[1]\n```',
    '~~~\nrows[1]',
    'see [1](https://example.test)',
    'p in [0, 1]',
    'in [2023] and [2020, 2021]',
    'so $x \\in [1, 2]$ holds',
    '$$\n[1, 2]\n$$',
    '\\(a[1]\\) and \\[b[2]\\]',
  ])('leaves code, math, links and prose numbers alone: %s', (text) => {
    expect(replaceCitations(text, () => 'X')).toBe(text);
  });

  it('still finds citations between currency amounts', () => {
    expect(replaceCitations('$5 million[1] and $10[2]', () => 'X')).toBe(
      '$5 millionX and $10X',
    );
  });

  it('renumbers without chaining and drops unknown numbers', () => {
    const ids = new Map([
      [1, 2],
      [2, 1],
    ]);
    expect(remapCitations('a[1] b[2][9] c[1, 9]', ids)).toBe('a[2] b[1] c[2]');
  });

  it('resolves by source ID, not position', () => {
    const sources = [source(1), source(4)];
    expect(findCitedSource(sources, 4)).toBe(sources[1]);
    expect(findCitedSource(sources, 2)).toBeUndefined();
  });

  it('falls back to position for sources without IDs', () => {
    const sources = [source(), source()];
    expect(findCitedSource(sources, 2)).toBe(sources[1]);
  });

  it('ties each citation to the sentence it closes', () => {
    const claims = citedClaims(
      'Intro. Sales fell 5.5% in 2023[1][2]. Then they rose.[2]\n- A point[1]',
    );
    expect([...claims.get(1)!]).toEqual([
      'Sales fell 5.5% in 2023',
      '- A point',
    ]);
    expect([...claims.get(2)!]).toEqual([
      'Sales fell 5.5% in 2023',
      'Then they rose',
    ]);
  });

  it.each([
    [
      'Pumps beat boilers[1], and they keep working in cold climates[2].',
      ', and they keep working in cold climates',
    ],
    ['Revenue was $5M[1] in 2023[2].', 'Revenue was $5M[1] in 2023'],
    ['| Norway | 632 per 1000 homes. | [2] |', '| Norway | 632 per 1000 homes'],
    ['売上は減少した。利益は増えた[2]。', '利益は増えた'],
  ])('picks the clause or sentence cited: %s', (answer, claim) => {
    expect([...citedClaims(answer).get(2)!]).toEqual([claim]);
  });

  it('ignores citations inside widgets', () => {
    expect(
      citedClaims('```yaawc:subagent\n{"id":"a","summary":"x[1]"}\n```\n').size,
    ).toBe(0);
  });
});
