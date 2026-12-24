import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import MarkdownRenderer from './MarkdownRenderer';

// The whole image is the viewer trigger, so a trigger is a `<button>` whose
// child is an `<img>`. Clicking it is not observable without a DOM; this suite
// only proves the markup a click would attach to. `TRIGGER` is the zoom
// affordance the no-trigger cases look for.
const TRIGGER = 'cursor-zoom-in';

const render = (content: string, widgets?: boolean) =>
  renderToStaticMarkup(createElement(MarkdownRenderer, { content, widgets }));

/** Every `<button>` element in the markup. */
const buttons = (markup: string) =>
  [...markup.matchAll(/<button\b[\s\S]*?<\/button>/g)].map((match) => match[0]);

/**
 * The `<button>` wrapping the image `src`, or `''` when there is none. Matched
 * structurally so nothing here depends on which attributes the button happens
 * to carry — and so a different button in the same message (CodeBlock's copy
 * button wraps an svg, never an img) cannot stand in for it.
 */
const imageTrigger = (markup: string, src: string): string =>
  buttons(markup).find(
    (button) => button.includes('<img') && button.includes(`src="${src}"`),
  ) ?? '';

/** src of every image inside a trigger button, in markup (document) order. */
const triggerSrcs = (markup: string) =>
  buttons(markup)
    .filter((button) => button.includes('<img'))
    .map((button) => /\ssrc="([^"]*)"/.exec(button)?.[1] ?? '');

/**
 * The accessible name a screen reader computes for a button out of the
 * markup: an explicit `aria-label`/`title` wins, otherwise the button is named
 * by its contents, and an `<img>` in contents contributes its alt text.
 * Whitespace-only is no name at all — an img with a blank or missing alt
 * therefore names its own button nothing.
 */
const accessibleName = (button: string): string => {
  const label = /\s(?:aria-label|title)="([^"]*)"/.exec(
    button.slice(0, button.indexOf('>') + 1),
  )?.[1];
  return (
    label ||
    button
      .replace(/<img\b[^>]*>/g, (img) => /\salt="([^"]*)"/.exec(img)?.[1] ?? '')
      .replace(/<[^>]*>/g, '')
      .trim()
  ).trim();
};

describe('MarkdownRenderer image triggers', () => {
  it('wraps a markdown image in a button trigger', () => {
    const src = 'https://example.com/a.png';
    const markup = render(`![Alt text](${src})`);
    const trigger = imageTrigger(markup, src);

    expect(trigger).toContain('<img');
    expect(markup).toContain('alt="Alt text"');
    expect(triggerSrcs(markup)).toEqual([src]);
    // The trigger is a control, so it must always have an accessible name.
    // With alt text present the image supplies it, whether the button names
    // itself or is named by the img it wraps.
    expect(accessibleName(trigger)).toContain('Alt text');
  });

  it('names the trigger when the image alt is blank or missing', () => {
    // `![]` renders with no alt attribute and `![ ]` with a blank one. Neither
    // contributes to the button's name computation, so the trigger has to fall
    // back to a name of its own — an unlabelled control is a WCAG 4.1.2
    // failure, not a markdown artifact to assert away.
    for (const content of ['![](/blank.png)', '![ ](/blank.png)']) {
      const trigger = imageTrigger(render(content), '/blank.png');

      expect(trigger).toContain('<img');
      // The premise: the image has no alt text to inherit.
      expect(trigger).not.toMatch(/alt="\S[^"]*"/);
      expect(accessibleName(trigger)).not.toBe('');
    }
  });

  it('renders one trigger per image, in document order', () => {
    const markup = render(
      [
        '![one](/one.png)',
        '',
        '![two](/two.png)',
        '',
        '![one again](/one.png)',
      ].join('\n'),
    );

    expect(triggerSrcs(markup)).toEqual(['/one.png', '/two.png', '/one.png']);
    expect(markup.split(TRIGGER)).toHaveLength(4);
  });

  it('renders no trigger for an image inside a plain fenced code block', () => {
    const markup = render(
      ['```md', '![fenced](/fenced.png)', '```'].join('\n'),
    );

    expect(markup).not.toContain(TRIGGER);
    expect(markup).not.toContain('<img');
    // Still shown — as code text, which is why it must not become a slide.
    expect(markup).toContain('/fenced.png');
  });

  it('renders no trigger for an image inside a yaawc:steer widget fence', () => {
    const markup = render(
      [
        '```yaawc:steer',
        '{"id":"s1","content":"look here ![steered](/steered.png)"}',
        '```',
      ].join('\n'),
      true,
    );

    expect(markup).not.toContain(TRIGGER);
    expect(markup).not.toContain('<img');
  });

  it('renders no trigger for prose with no image', () => {
    const markup = render(
      'Plain prose with **emphasis**, `code`, and [a link](https://example.com).',
    );

    expect(markup).not.toContain(TRIGGER);
    expect(markup).not.toContain('<img');
  });
});
