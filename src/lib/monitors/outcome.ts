import { readableAnswer } from '@/lib/utils/contentStripping';
import {
  appendChartWidget,
  listWidgets,
  splitAtWidget,
  stripWidgets,
  type ChartPayload,
  type ToolCallPayload,
} from '@/lib/widgets/envelope';

/** What a check decided to do with its findings, via `set_check_outcome`. */
export interface CheckOutcome {
  outcome: 'update' | 'silent';
  reason: string;
}

// Checks run in this process, one per monitor, so their outcomes live here
// until the runner folds them into the check row.
const outcomes = new Map<string, CheckOutcome>();

/** Record a check's outcome; false when it was already recorded. */
export function recordCheckOutcome(
  checkId: string,
  outcome: CheckOutcome,
): boolean {
  if (outcomes.has(checkId)) return false;
  outcomes.set(checkId, outcome);
  return true;
}

/** Remove and return a check's recorded outcome. */
export function takeCheckOutcome(checkId: string): CheckOutcome | undefined {
  const outcome = outcomes.get(checkId);
  outcomes.delete(checkId);
  return outcome;
}

/**
 * The part of a check's answer to post as its update: what the agent wrote
 * after `set_check_outcome`, without the working narration before it. Charts
 * shown earlier are kept unless it shows them again. An agent that wrote
 * nothing after the call gets its whole answer posted rather than an empty
 * update.
 */
export function checkUpdateContent(answer: string): string {
  const split = splitAtWidget<ToolCallPayload>(
    answer,
    'tool_call',
    // A failed call, or one refused for its blank reason, set no outcome.
    ({ type, status, query }) =>
      type === 'set_check_outcome' &&
      status !== 'error' &&
      query?.trim() !== '',
  );
  if (!split || !readableAnswer(split.after).trim()) {
    return stripWidgets(answer, 'tool_call');
  }
  const shown = new Set(
    listWidgets<ChartPayload>(split.after, 'chart').map((c) => c.chartId),
  );
  const charts = listWidgets<ChartPayload>(split.before, 'chart')
    .filter((c) => !shown.has(c.chartId))
    .reduce(appendChartWidget, '');
  return charts + stripWidgets(split.after, 'tool_call');
}
