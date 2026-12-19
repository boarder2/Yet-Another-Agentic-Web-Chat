import { describe, expect, it } from 'vitest';
import {
  CAPTURE_TTL_MS,
  createPageCapture,
  formatPageCapture,
  getPageCapture,
  isCapturableUrl,
} from './captures';

const base = { url: 'https://example.com/a', title: 'A', capturedAt: 1 };

describe('page captures', () => {
  it('extracts html to markdown and keeps a selection verbatim', () => {
    const fromHtml = createPageCapture({
      ...base,
      html: '<html><body><p>Hello <a href="/b">link</a></p></body></html>',
    });
    expect(fromHtml.markdown).toContain('[link](https://example.com/b)');

    const fromSelection = createPageCapture({
      ...base,
      selection: '<b>raw</b>',
    });
    expect(fromSelection.markdown).toBe('<b>raw</b>');
    expect(fromSelection.truncated).toBe(false);
  });

  it('truncates long content and flags it', () => {
    const capture = createPageCapture({
      ...base,
      selection: 'x'.repeat(40_000),
    });
    expect(capture.markdown).toHaveLength(30_000);
    expect(capture.truncated).toBe(true);
    expect(formatPageCapture(capture, 'user')).toContain('(truncated)');
  });

  it('keeps a screenshot with no markdown, flagged when cropped', () => {
    const screenshot = 'data:image/jpeg;base64,/9j/4AAQ';
    const capture = createPageCapture({ ...base, screenshot, cropped: true });
    expect(capture).toMatchObject({
      screenshot,
      markdown: '',
      truncated: true,
    });
  });

  it('stays readable until its TTL, then expires', () => {
    const now = 1_000_000;
    const { id } = createPageCapture({ ...base, selection: 's' }, now);
    expect(getPageCapture(id, now)?.markdown).toBe('s');
    // Reading does not consume: a retried turn can still resolve it.
    expect(getPageCapture(id, now + CAPTURE_TTL_MS - 1)).toBeDefined();
    expect(getPageCapture(id, now + CAPTURE_TTL_MS)).toBeUndefined();
    expect(getPageCapture('missing', now)).toBeUndefined();
  });

  it('accepts only http(s) URLs', () => {
    expect(isCapturableUrl('https://a.test/')).toBe(true);
    expect(isCapturableUrl('http://192.168.1.2:3000/x')).toBe(true);
    for (const url of [
      'about:blank',
      'file:///etc/passwd',
      'view-source:https://a.test',
      'nope',
    ]) {
      expect(isCapturableUrl(url)).toBe(false);
    }
  });
});
