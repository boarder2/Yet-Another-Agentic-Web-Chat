import { describe, expect, it } from 'vitest';
import { clockInZone } from '@/lib/clock';
import { buildMonitorSection, type MonitorPromptState } from './monitor';

const clock = clockInZone('America/New_York', new Date('2026-03-02T15:00:00Z'));
const state: MonitorPromptState = {
  title: 'Launch watch',
  prompt: 'Watch the launch',
  cronExpression: '0 9 * * *',
  timezone: 'UTC',
  lastCheckAt: new Date('2026-03-01T09:00:00Z'),
  lastUpdateAt: null,
  oneOffChecks: false,
  nextCheckAt: null,
  nextCheckReason: null,
  files: [
    {
      name: 'state.md',
      size: 42,
      updatedAt: new Date('2026-03-01T09:01:00Z'),
    },
  ],
};

describe('buildMonitorSection', () => {
  it('renders the prompt, cadence, times in the run zone, and storage index', () => {
    const section = buildMonitorSection(state, 'check', clock);

    expect(section).toContain(
      '<monitor_prompt>\nWatch the launch\n</monitor_prompt>',
    );
    expect(section).toContain('- Cadence: `0 9 * * *` (daily 09:00) in UTC');
    expect(section).toContain('- Now: 2026-03-02T10:00:00-05:00');
    expect(section).toContain('- Last check: 2026-03-01T04:00:00-05:00');
    expect(section).toContain('- Last update posted: never');
    expect(section).toContain(
      '- `state.md` — 42 bytes, updated 2026-03-01T04:01:00-05:00',
    );
    expect(section).toContain('set_check_outcome');
    expect(section).not.toContain('first check');
    expect(section).toContain('- One-off checks: off');
    expect(section).not.toContain('schedule_one_off_check');
  });

  it('has a check finish its other work before the outcome, then write the update', () => {
    const steps = buildMonitorSection(state, 'check', clock)
      .split('\n')
      .filter((line) => /^\d+\. /.test(line));
    const step = (text: string) =>
      steps.findIndex((line) => line.includes(text));

    const outcome = step('call `set_check_outcome`');
    expect(step('Keep storage current')).toBeGreaterThanOrEqual(0);
    expect(step('Keep storage current')).toBeLessThan(outcome);
    expect(step('Use `change_monitor`')).toBeGreaterThanOrEqual(0);
    expect(step('Use `change_monitor`')).toBeLessThan(outcome);
    expect(step('write your final answer')).toBeGreaterThan(outcome);
  });

  it('shows a pending one-off check and how to schedule them when on', () => {
    const section = buildMonitorSection(
      {
        ...state,
        oneOffChecks: true,
        nextCheckAt: new Date('2026-03-03T03:30:00Z'),
        nextCheckReason: 'After the game',
      },
      'check',
      clock,
    );

    expect(section).toContain(
      '- One-off checks: on; next at 2026-03-02T22:30:00-05:00 (After the game)',
    );
    expect(section).toContain('### One-off checks');
    expect(section).toContain('or it is read in UTC.');
  });

  it('asks a first check for a baseline', () => {
    const section = buildMonitorSection(
      { ...state, lastCheckAt: null, files: [] },
      'check',
      clock,
    );

    expect(section).toContain('This is the first check');
    expect(section).toContain('Empty.');
  });

  it('gives an interactive turn conversation guidance instead', () => {
    const section = buildMonitorSection(state, 'interactive', clock);

    expect(section).toContain('### This conversation');
    expect(section).not.toContain('set_check_outcome');
  });

  it('has only an interactive turn look checks up before explaining them', () => {
    const interactive = buildMonitorSection(state, 'interactive', clock);

    expect(interactive).toMatch(
      /Before explaining what a check did or why, look it up with `monitor_checks`; do not guess/,
    );
    expect(interactive).toMatch(/purged, say so/);
    expect(buildMonitorSection(state, 'check', clock)).not.toContain(
      'monitor_checks',
    );
  });
});
