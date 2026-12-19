import { describe, expect, it } from 'vitest';
import { captureFor, startFor } from './menus.ts';

const capture = {
  url: 'https://a.test/',
  title: 'A',
  capturedAt: 1,
  html: '<p/>',
};
const selection = {
  url: 'https://a.test/',
  title: 'A',
  capturedAt: 1,
  selection: 'x',
};

describe('context-menu starts', () => {
  it('summarizes a link in Web Search without capturing', () => {
    expect(captureFor('summarize-link')).toBe(null);
    expect(
      startFor('summarize-link', { linkUrl: 'https://b.test/post' }),
    ).toEqual({
      v: 1,
      type: 'start',
      prompt: 'Summarize https://b.test/post',
      focusMode: 'webSearch',
      autoSend: true,
    });
  });

  it('summarizes the captured page and sends at once', () => {
    expect(captureFor('summarize-page')).toBe('page');
    expect(startFor('summarize-page', {}, capture)).toEqual({
      v: 1,
      type: 'start',
      prompt: 'Summarize this page',
      capture,
      autoSend: true,
    });
  });

  it('attaches a selection without sending', () => {
    expect(captureFor('ask-selection')).toBe('selection');
    expect(startFor('ask-selection', {}, selection)).toEqual({
      v: 1,
      type: 'start',
      capture: selection,
      autoSend: false,
    });
  });

  it('starts nothing without what the action needs', () => {
    expect(startFor('summarize-link', {})).toBe(null);
    expect(startFor('summarize-page', {})).toBe(null);
  });
});
