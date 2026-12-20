import { describe, expect, it } from 'vitest';
import { captureFor, detachedUrl, isDetached, startFor } from './menus.ts';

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

describe('new-tab summaries', () => {
  const info = {
    linkUrl: 'https://b.test/post?a=1&b=2',
    pageUrl: 'https://a.test/page',
  };

  it('are detached; the rest go to the sidebar', () => {
    expect(isDetached('summarize-link-tab')).toBe(true);
    expect(isDetached('summarize-page-tab')).toBe(true);
    expect(isDetached('summarize-link')).toBe(false);
    expect(isDetached('summarize-page')).toBe(false);
    expect(isDetached('ask-selection')).toBe(false);
  });

  it('open a ?q= search for the link or the page', () => {
    const link = new URL(
      detachedUrl('summarize-link-tab', info, 'https://yaawc.test', false)!,
    );
    expect(link.origin + link.pathname).toBe('https://yaawc.test/');
    expect([...link.searchParams]).toEqual([
      ['q', 'Summarize https://b.test/post?a=1&b=2'],
    ]);
    const page = new URL(
      detachedUrl('summarize-page-tab', info, 'https://yaawc.test', false)!,
    );
    expect(page.searchParams.get('q')).toBe('Summarize https://a.test/page');
  });

  it('start private from a private window', () => {
    const url = new URL(
      detachedUrl('summarize-page-tab', info, 'https://yaawc.test', true)!,
    );
    expect(url.searchParams.get('private')).toBe('1');
  });

  it('open nothing without a URL', () => {
    expect(
      detachedUrl('summarize-link-tab', {}, 'https://yaawc.test', false),
    ).toBe(null);
  });
});
