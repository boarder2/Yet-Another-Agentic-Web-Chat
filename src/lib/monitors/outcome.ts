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
