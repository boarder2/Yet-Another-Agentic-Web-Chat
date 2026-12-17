import { describe, expect, it } from 'vitest';
import {
  classifyMonitorChange,
  monitorChangeError,
  type MonitorSettings,
} from './changes';

const NOW = new Date('2026-06-10T12:00:00Z');
const CURRENT: MonitorSettings = {
  prompt: 'Watch the launch',
  cronExpression: '0 * * * *',
  timezone: 'UTC',
  status: 'active',
  oneOffChecks: false,
};
const PAUSED: MonitorSettings = { ...CURRENT, status: 'paused' };

describe('classifyMonitorChange', () => {
  it.each([
    ['pause', CURRENT, { status: 'paused' }, 'reducing'],
    ['complete', CURRENT, { status: 'completed' }, 'reducing'],
    ['slower cadence', CURRENT, { cronExpression: '0 9 * * *' }, 'reducing'],
    [
      'pause with a slower cadence',
      CURRENT,
      { status: 'paused', cronExpression: '0 9 * * *' },
      'reducing',
    ],
    [
      'one-off checks off',
      { ...CURRENT, oneOffChecks: true },
      { oneOffChecks: false },
      'reducing',
    ],
    ['resume', PAUSED, { status: 'active' }, 'non_reducing'],
    ['one-off checks on', CURRENT, { oneOffChecks: true }, 'non_reducing'],
    ['prompt edit', CURRENT, { prompt: 'Watch the recall' }, 'non_reducing'],
    [
      'faster cadence',
      CURRENT,
      { cronExpression: '*/5 * * * *' },
      'non_reducing',
    ],
    ['timezone change', CURRENT, { timezone: 'Europe/Paris' }, 'non_reducing'],
    [
      'mixed pause + prompt',
      CURRENT,
      { status: 'paused', prompt: 'Watch the recall' },
      'non_reducing',
    ],
    [
      'slower cadence with a timezone change',
      CURRENT,
      { cronExpression: '0 9 * * *', timezone: 'Europe/Paris' },
      'non_reducing',
    ],
    ['already paused', PAUSED, { status: 'paused' }, 'unchanged'],
    ['same prompt', CURRENT, { prompt: CURRENT.prompt }, 'unchanged'],
  ] as const)('%s', (_label, current, changes, expected) => {
    expect(classifyMonitorChange(current, changes, NOW)).toBe(expected);
  });
});

describe('monitorChangeError', () => {
  it('accepts valid changes', () => {
    expect(
      monitorChangeError({ cronExpression: '0 9 * * 1', timezone: 'UTC' }),
    ).toBeNull();
  });

  it.each([
    [{ prompt: '  ' }, 'Prompt must not be empty.'],
    [{ cronExpression: 'nope' }, 'Invalid cron expression: nope'],
    [{ timezone: 'Mars/Base' }, 'Invalid timezone: Mars/Base'],
  ])('rejects %o', (changes, message) => {
    expect(monitorChangeError(changes)).toBe(message);
  });
});
