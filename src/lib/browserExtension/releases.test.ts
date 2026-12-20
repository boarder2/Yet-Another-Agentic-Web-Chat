import { describe, expect, it } from 'vitest';
import { newestReleaseVersion } from './releases';

describe('newestReleaseVersion', () => {
  it('compares versions numerically, not as strings', () => {
    expect(
      newestReleaseVersion([
        'yaawc-0.9.0.xpi',
        'yaawc-0.10.0.xpi',
        'yaawc-0.2.11.xpi',
      ]),
    ).toBe('0.10.0');
  });

  it('ignores files that are not release packages', () => {
    expect(
      newestReleaseVersion([
        'updates.json',
        'yaawc-2.0.0.xpi.bak',
        'yaawc-1.0a.xpi',
        'yaawc-1.2.0.xpi',
      ]),
    ).toBe('1.2.0');
  });

  it('is null without a release', () => {
    expect(newestReleaseVersion(['updates.json'])).toBeNull();
  });
});
