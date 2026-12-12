import { validateCronExpression } from 'cron';
import { isValidTimeZone } from '@/lib/clock';
import {
  fillSetErrors,
  parseWorkflowTemplate,
  type ParseError,
} from '@/lib/workflows/template';
import {
  parseModelReference,
  type ModelRef,
} from '@/lib/providers/resolveModels';

export function isCronExpressionValid(expression: string): boolean {
  return validateCronExpression(expression).valid;
}

export function isTimezoneValid(timeZone: string): boolean {
  return isValidTimeZone(timeZone);
}

/** Parse errors for a workflow prompt template (empty array = valid). */
export function promptTemplateErrors(prompt: string): ParseError[] {
  return parseWorkflowTemplate(prompt).errors;
}

/**
 * Fill-set problems (missing required fields plus out-of-option values) of
 * `values` against the workflow template's declared fields.
 */
export function fillSetMissing(
  prompt: string,
  values: Record<string, string | string[]>,
): string[] {
  const { fields } = parseWorkflowTemplate(prompt);
  return fillSetErrors(fields, values);
}

/**
 * Best-effort human summary of a validated five-field cron, e.g. "weekdays
 * 09:00". Falls back to the raw expression when the grammar is too flexible to
 * read plainly (steps, ranges in the time fields, month/day constraints).
 */
export function describeCronExpression(cron: string): string {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return cron;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;

  const single = (field: string): number | null =>
    /^\d+$/.test(field) ? Number(field) : null;

  const m = single(minute);
  const h = single(hour);
  if (m === null || h === null || m > 59 || h > 23) return cron;
  const time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

  if (dayOfMonth !== '*' || month !== '*') return cron;
  if (dayOfWeek === '*') return `daily ${time}`;

  // Expand a comma list of plain integers/ranges (no steps) to a day set.
  const days = new Set<number>();
  for (const part of dayOfWeek.split(',')) {
    const range = part.split('-');
    if (range.length > 2) return cron;
    const from = single(range[0]);
    const to = range.length === 2 ? single(range[1]) : from;
    if (from === null || to === null || from > to || to > 6) return cron;
    for (let d = from; d <= to; d++) days.add(d);
  }
  if (days.size === 7) return `daily ${time}`;
  if ([1, 2, 3, 4, 5].every((d) => days.has(d)) && days.size === 5)
    return `weekdays ${time}`;
  if (days.size === 2 && days.has(0) && days.has(6)) return `weekends ${time}`;
  return cron;
}

export type ModelRefParse =
  { ok: true; value: ModelRef } | { ok: false; error: string };

/** Non-throwing `parseModelReference` for validation boundaries. */
export function parseModelRef(value: unknown): ModelRefParse {
  try {
    return { ok: true, value: parseModelReference(value) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Invalid model reference',
    };
  }
}
