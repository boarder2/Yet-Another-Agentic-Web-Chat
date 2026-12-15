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
