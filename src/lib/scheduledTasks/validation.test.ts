import { describe, expect, it } from 'vitest';
import {
  describeCronExpression,
  fillSetMissing,
  isCronExpressionValid,
  isTimezoneValid,
  parseModelRef,
  promptTemplateErrors,
} from './validation';

const tpl = (lines: string, body: string) => `---\n${lines}\n---\n${body}`;

describe('describeCronExpression', () => {
  it('summarizes common five-field patterns', () => {
    expect(describeCronExpression('0 9 * * 1-5')).toBe('weekdays 09:00');
    expect(describeCronExpression('30 6 * * *')).toBe('daily 06:30');
    expect(describeCronExpression('0 8 * * 0,6')).toBe('weekends 08:00');
    expect(describeCronExpression('0 8 * * 0-6')).toBe('daily 08:00');
    expect(describeCronExpression('15 */2 * * *')).toBe('15 */2 * * *');
    expect(describeCronExpression('0 9 1 * *')).toBe('0 9 1 * *');
    expect(describeCronExpression('0 0 1 1 *')).toBe('0 0 1 1 *');
  });
});

describe('isCronExpressionValid', () => {
  it('accepts well-formed cron expressions', () => {
    expect(isCronExpressionValid('0 9 * * 1-5')).toBe(true);
    expect(isCronExpressionValid('*/5 * * * *')).toBe(true);
  });

  it('rejects malformed expressions', () => {
    expect(isCronExpressionValid('not a cron')).toBe(false);
    expect(isCronExpressionValid('')).toBe(false);
    expect(isCronExpressionValid('99 99 99 99 99')).toBe(false);
  });
});

describe('isTimezoneValid', () => {
  it('accepts IANA zones', () => {
    expect(isTimezoneValid('UTC')).toBe(true);
    expect(isTimezoneValid('Europe/Berlin')).toBe(true);
  });

  it('rejects unknown or empty zones', () => {
    expect(isTimezoneValid('Mars/Olympus')).toBe(false);
    expect(isTimezoneValid('')).toBe(false);
  });
});

describe('promptTemplateErrors', () => {
  it('accepts plain prompts and built-ins', () => {
    expect(promptTemplateErrors('Summarize today')).toEqual([]);
    expect(promptTemplateErrors('Report for {{@today}}')).toEqual([]);
  });

  it('accepts a well-formed template', () => {
    expect(
      promptTemplateErrors(tpl('topic: text', 'Research {{topic}}')),
    ).toEqual([]);
  });

  it('flags unclosed and empty tokens', () => {
    expect(promptTemplateErrors('Research {{topic')).not.toHaveLength(0);
    expect(promptTemplateErrors('Research {{}}')).not.toHaveLength(0);
  });

  it('flags duplicate field declarations', () => {
    expect(
      promptTemplateErrors(tpl('topic: text\ntopic: text', '{{topic}}')),
    ).not.toHaveLength(0);
  });
});

describe('fillSetMissing', () => {
  it('reports missing required fields', () => {
    expect(fillSetMissing(tpl('topic: text', '{{topic}}'), {})).toEqual([
      'topic',
    ]);
  });

  it('passes a complete fill-set', () => {
    expect(
      fillSetMissing(tpl('topic: text', '{{topic}}'), { topic: 'HN' }),
    ).toEqual([]);
  });

  it('reports select values outside declared options', () => {
    const template = tpl('tone: select | options=Formal, Casual', '{{tone}}');
    expect(fillSetMissing(template, { tone: 'Poetic' })).toEqual(['tone']);
  });
});

describe('parseModelRef', () => {
  it('returns the parsed ref for a valid reference', () => {
    const result = parseModelRef({ provider: 'openai', name: 'gpt-5.4' });
    expect(result).toEqual({
      ok: true,
      value: { provider: 'openai', name: 'gpt-5.4' },
    });
  });

  it('returns a descriptive error for an invalid effort', () => {
    const result = parseModelRef({
      provider: 'openai',
      name: 'gpt-5.4',
      reasoningEffort: 'default',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('Invalid reasoning effort');
    }
  });

  it('returns an error for a non-object reference', () => {
    const result = parseModelRef('gpt-5.4');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('Invalid model reference');
    }
  });
});
