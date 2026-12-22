import { describe, expect, it } from 'vitest';
import { extractPageMarkdown } from './extractPageMarkdown';
import { passageFinder } from './passages';

const PAGE = `# Heat pumps in Norway

According to the [European Heat Pump Association](https://ehpa.test), 632 heat pumps are installed per 1,000 households.

Sales fell 5.5% in 2023 after a record year. The government banned oil heating in new buildings from 2020.

Cold weather does reduce efficiency. Modern units still deliver two to three times more heat than the electricity they use.`;

describe('passageFinder', () => {
  const find = passageFinder(PAGE);

  it.each([
    [
      'Norway has about **632 heat pumps** per 1000 households',
      'According to the European Heat Pump Association, 632 heat pumps are installed per 1,000 households.',
    ],
    [
      'Heat pump sales dropped 5.5% in 2023',
      'Sales fell 5.5% in 2023 after a record year.',
    ],
    [
      'units deliver two to three times more heat than the electricity used',
      'Modern units still deliver two to three times more heat than the electricity they use.',
    ],
  ])('quotes the matching sentence as plain text: %s', (claim, passage) => {
    expect(find(claim)).toBe(passage);
  });

  it('shows nothing rather than a loose match', () => {
    expect(find('France plans to subsidise solar panels')).toBeUndefined();
    expect(find('')).toBeUndefined();
  });

  it('does not offer a passage that has none of the claim’s figures', () => {
    expect(
      find('The government banned oil heating in new buildings from 2017'),
    ).toBeUndefined();
  });

  it('joins neighbouring sentences when the claim draws on both', () => {
    expect(
      find('Cold weather reduces efficiency but units deliver more heat'),
    ).toBe(
      'Cold weather does reduce efficiency. Modern units still deliver two to three times more heat than the electricity they use.',
    );
  });

  it('keeps passages short when the text has no sentence breaks', () => {
    const passage = passageFinder(
      `${'filler words '.repeat(200)} needle found`,
    )('needle found');
    expect(passage).toContain('needle found');
    expect(passage!.length).toBeLessThanOrEqual(320);
  });

  it.each([
    '_Heat pumps_ sales fell **5.5%** in _2023_',
    'Sales [fell](https://foo.test/2019/a) 5.5% in 2023[1]',
  ])('ignores the claim’s own markup: %s', (claim) => {
    expect(find(claim)).toBe('Sales fell 5.5% in 2023 after a record year.');
  });

  it('quotes real extracted HTML without footnotes or lost characters', () => {
    const { markdown } = extractPageMarkdown(
      `<html><head><title>T</title></head><body><article><h1>T</h1>
      <p>Oil heating was banned in 2020 across all new buildings.<sup><a href="#cite_note-1">[1]</a></sup> Set max_tokens to 2*3 or 2 * 4 before starting the server.</p>
      <p>${'Filler text about something else entirely. '.repeat(20)}</p></article></body></html>`,
      'https://en.test/wiki/T_(x)',
    )!;
    const findIn = passageFinder(markdown);
    expect(findIn('Oil heating was banned in 2020 in new buildings')).toBe(
      'Oil heating was banned in 2020 across all new buildings.',
    );
    expect(findIn('Set max_tokens before starting the server')).toBe(
      'Set max_tokens to 2*3 or 2 * 4 before starting the server.',
    );
  });

  it('never drops the start of a sentence without saying so', () => {
    const claim = 'vaccines cause autism in children according to studies';
    expect(
      passageFinder(
        'There is no evidence that\nvaccines cause autism in children according to studies.',
      )(claim),
    ).toMatch(/^There is no evidence/);
    expect(
      passageFinder(
        `It is not true that ${'as some have said '.repeat(20)}${claim}.`,
      )(claim),
    ).toMatch(/^…/);
  });

  it.each([
    [
      'Approved by the Food and Drug Administration for children under 12 years',
      'It is not approved by the U.S. Food and Drug Administration for treating children under 12 years.',
    ],
    [
      'Dr. Smith said vaccines cause autism in children',
      'There is no truth to the claim by Dr. Smith that vaccines cause autism in children.',
    ],
  ])('does not end a sentence at an abbreviation: %s', (claim, sentence) => {
    expect(passageFinder(`Intro here. ${sentence} More text.`)(claim)).toBe(
      sentence,
    );
  });

  it('marks a sentence whose start is on the far side of a break', () => {
    expect(
      passageFinder('Sales did not fall\n\nin 2023 by 5.5% in Norway')(
        'Sales fell in 2023 by 5.5% in Norway',
      ),
    ).toBe('…in 2023 by 5.5% in Norway');
  });

  it('quotes a table cell alone, not joined to its neighbour', () => {
    expect(
      passageFinder('Norway\n\n632 units\n\nFinland\n\n524 units')(
        'Finland has 632 units',
      ),
    ).toBe('632 units');
  });

  it('keeps link text that only starts with a bracket', () => {
    expect(
      passageFinder(
        'Read the [\\[PDF\\] Annual energy report 2023](https://a.test) for details.',
      )('The annual energy report 2023 has details'),
    ).toBe('Read the [PDF] Annual energy report 2023 for details.');
  });

  it('rejects boilerplate that shares only a year and a name', () => {
    expect(
      passageFinder('Copyright 2023 The Company. All rights reserved.')(
        'The company reported revenue of 12 billion in 2023',
      ),
    ).toBeUndefined();
  });

  it.each([
    ['blank lines', '\n'],
    ['indented blank lines', '\n '],
    ['dashes', '-'],
    ['open brackets', '['],
    ['unclosed links', '[a]('],
    ['unclosed titles', '[a](b "'],
    ['nested parentheses', '[a]((b'],
    ['asterisks', '*'],
    ['spaced asterisks', '* '],
    ['backslashes', '\\'],
    ['escaped brackets', '\\['],
    ['escaped images', '!\\['],
    ['initials', 'A. '],
    ['pipes', '| '],
    ['unspaced text', 'x'],
  ])('stays fast on a hostile page of %s', (_, unit) => {
    const text = `a ${unit.repeat(200_000 / unit.length)} b`;
    const start = performance.now();
    passageFinder(text)('some claim about 5 things');
    // Generous: linear handling takes tens of milliseconds, the rest minutes.
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
