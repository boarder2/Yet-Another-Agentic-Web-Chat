import { describe, expect, it } from 'vitest';
import { isCadenceReduction } from './cadence';

// Mid-June: no DST transition within the 30-day window.
const NOW = new Date('2026-06-10T12:00:00Z');
const TZ = 'America/New_York';

describe('isCadenceReduction', () => {
  it.each([
    ['hourly → daily', '0 * * * *', '0 9 * * *', true],
    ['daily → hourly', '0 9 * * *', '0 * * * *', false],
    ['daily 09:00 → daily 15:00 (re-time)', '0 9 * * *', '0 15 * * *', false],
    ['daily → weekdays', '0 9 * * *', '0 9 * * 1-5', true],
    ['weekdays → daily', '0 9 * * 1-5', '0 9 * * *', false],
    ['daily → weekly', '0 9 * * *', '0 9 * * 1', true],
    ['*/5 → hourly', '*/5 * * * *', '0 * * * *', true],
    ['daily → monthly burst (tighter gap)', '0 9 * * *', '*/5 9 1 * *', false],
    [
      '*/5 → burst past the capped horizon (tighter gap)',
      '*/5 * * * *',
      '* 9 20 * *',
      false,
    ],
    ['invalid cron', '0 9 * * *', 'not a cron', false],
  ])('%s', (_label, from, to, expected) => {
    expect(
      isCadenceReduction({ cron: from, tz: TZ }, { cron: to, tz: TZ }, NOW).ok,
    ).toBe(expected);
  });

  it('never treats a timezone change as a reduction', () => {
    expect(
      isCadenceReduction(
        { cron: '0 9 * * *', tz: TZ },
        { cron: '0 9 * * *', tz: 'UTC' },
        NOW,
      ).ok,
    ).toBe(false);
    expect(
      isCadenceReduction(
        { cron: '0 * * * *', tz: TZ },
        { cron: '0 9 * * 1', tz: 'UTC' },
        NOW,
      ).ok,
    ).toBe(false);
  });

  it('rejects an invalid timezone', () => {
    expect(
      isCadenceReduction(
        { cron: '0 * * * *', tz: 'Not/AZone' },
        { cron: '0 9 * * *', tz: 'Not/AZone' },
        NOW,
      ).ok,
    ).toBe(false);
  });

  it('explains why a change is not a reduction', () => {
    expect(
      isCadenceReduction(
        { cron: '0 9 * * *', tz: TZ },
        { cron: '*/5 9 1 * *', tz: TZ },
        NOW,
      ),
    ).toEqual({
      ok: false,
      reason: 'The new cadence fires closer together than the current one.',
    });
  });
});
