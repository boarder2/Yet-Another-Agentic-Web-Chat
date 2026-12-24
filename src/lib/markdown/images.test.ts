import { describe, expect, it } from 'vitest';
import { extractMarkdownImages } from './images';

describe('extractMarkdownImages', () => {
  it('walks a multi-paragraph answer in document order and keeps duplicates', () => {
    const content = [
      'First paragraph with ![first](/one.png).',
      '',
      'Second paragraph repeats ![first](/one.png) and adds ![second](/two.png).',
      '',
      '![third](/three.png)',
    ].join('\n');

    expect(extractMarkdownImages(content)).toEqual([
      { src: '/one.png', alt: 'first' },
      { src: '/one.png', alt: 'first' },
      { src: '/two.png', alt: 'second' },
      { src: '/three.png', alt: 'third' },
    ]);
  });

  it('reads titles in double quotes, single quotes and parentheses', () => {
    const content = [
      '![a](/a.png "double")',
      "![b](/b.png 'single')",
      '![c](/c.png (paren))',
    ].join('\n');

    expect(extractMarkdownImages(content)).toEqual([
      { src: '/a.png', alt: 'a', title: 'double' },
      { src: '/b.png', alt: 'b', title: 'single' },
      { src: '/c.png', alt: 'c', title: 'paren' },
    ]);
  });

  it('omits the title key entirely when no title is written', () => {
    const [image] = extractMarkdownImages('![alt](/a.png)');

    expect(image).toEqual({ src: '/a.png', alt: 'alt' });
    expect('title' in (image as object)).toBe(false);
  });

  it('accepts an angle-bracketed destination with spaces inside it', () => {
    expect(extractMarkdownImages('![alt](</my images/a b.png>)')).toEqual([
      { src: '/my images/a b.png', alt: 'alt' },
    ]);
  });

  it('keeps only destinations a browser can display on its own', () => {
    const kept = extractMarkdownImages(
      [
        '![http](http://example.com/a.png)',
        '![https](https://example.com/b.png)',
        '![data](data:image/png;base64,iVBORw0KGgo=)',
        '![root](/x.png)',
      ].join('\n'),
    );

    expect(kept.map((image) => image.src)).toEqual([
      'http://example.com/a.png',
      'https://example.com/b.png',
      'data:image/png;base64,iVBORw0KGgo=',
      '/x.png',
    ]);
  });

  it('drops every destination that is not displayable', () => {
    const dropped = [
      '![mailto](mailto:someone@example.com)',
      '![js](javascript:alert(1))',
      '![artifact](artifact:abc123)',
      '![bare](x.png)',
      '![protocol relative](//host/x.png)',
      '![empty]()',
    ].join('\n');

    expect(extractMarkdownImages(dropped)).toEqual([]);
  });

  it('finds an image nested inside a link', () => {
    expect(
      extractMarkdownImages('[![alt](/a.png)](https://example.com)'),
    ).toEqual([{ src: '/a.png', alt: 'alt' }]);
  });

  it('yields nothing for unterminated syntax instead of throwing', () => {
    expect(extractMarkdownImages('![alt](/a.png')).toEqual([]);
    expect(extractMarkdownImages('![alt](</a.png>')).toEqual([]);
    expect(extractMarkdownImages('![alt](')).toEqual([]);
    expect(extractMarkdownImages('![]()')).toEqual([]);
    expect(extractMarkdownImages('')).toEqual([]);
  });

  it('is a plain scan: fences, HTML-like tags and think tags do not throw or slice it', () => {
    // Fence stripping and think dropping belong to the renderer's deck
    // derivation — extraction sees the raw text, so it does not skip either.
    const content = [
      '```md',
      '![fenced](/fenced.png)',
      '```',
      '',
      '<think>',
      '![hidden](/hidden.png)',
      '</think>',
      '',
      '<img src="/raw.png"> and </parameter> and <ToolCall/>',
      '',
      '![shown](/shown.png)',
    ].join('\n');

    expect(extractMarkdownImages(content)).toEqual([
      { src: '/fenced.png', alt: 'fenced' },
      { src: '/hidden.png', alt: 'hidden' },
      { src: '/shown.png', alt: 'shown' },
    ]);
  });
});
