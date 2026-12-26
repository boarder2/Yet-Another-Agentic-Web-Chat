import { describe, expect, it } from 'vitest';
import { safeNextPath } from './shared';

describe('safeNextPath', () => {
  it.each(['/', '/?q=a%20b&x=1', '/c/abc?m=1#top', '/login?next=//evil'])(
    'keeps %s',
    (next) => expect(safeNextPath(next)).toBe(next),
  );

  it.each([
    null,
    undefined,
    '',
    'c/abc',
    'https://evil.example',
    'javascript:alert(1)',
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    ' //evil.example',
  ])('replaces %j', (next) => expect(safeNextPath(next)).toBe('/'));
});
