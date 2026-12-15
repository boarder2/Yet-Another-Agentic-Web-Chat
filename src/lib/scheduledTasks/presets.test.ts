import { describe, expect, it } from 'vitest';
import { describeCronExpression } from './presets';

describe('describeCronExpression', () => {
  it('summarizes common five-field patterns', () => {
    expect(describeCronExpression('0 9 * * 1-5')).toBe('weekdays 09:00');
    expect(describeCronExpression('30 6 * * *')).toBe('daily 06:30');
    expect(describeCronExpression('0 8 * * 0,6')).toBe('weekends 08:00');
    expect(describeCronExpression('0 8 * * 0-6')).toBe('daily 08:00');
    expect(describeCronExpression('15 */2 * * *')).toBe('15 */2 * * *');
    expect(describeCronExpression('0 9 1 * *')).toBe('0 9 1 * *');
    expect(describeCronExpression('0 0 1 1 *')).toBe('0 0 1 1 *');
    expect(describeCronExpression('15 * * * *')).toBe('hourly at :15');
    expect(describeCronExpression('0 * * * 1')).toBe('0 * * * 1');
    expect(describeCronExpression('0 9 * * 1')).toBe('Mondays 09:00');
  });
});
