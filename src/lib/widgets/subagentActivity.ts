import type { ToolCallPayload } from './envelope';

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

const withDetail = (label: string, detail?: string) =>
  detail ? `${label}: ${detail}` : `${label}…`;

function describeToolCall({ type, query, url, count }: ToolCallPayload) {
  switch (type) {
    case 'web_search':
      return withDetail('Searching', query);
    case 'url_fetch':
      return withDetail(`Reading ${plural(count ?? 1, 'page')}`, query);
    case 'image_search':
      return withDetail('Searching images', query);
    case 'image_analysis':
      return withDetail('Analyzing image', url);
    case 'pdf_loader':
      return withDetail('Reading PDF', url);
    default:
      return `Using ${type}…`;
  }
}

/**
 * One line on what a running subagent is doing right now. Response text is left
 * out: it accumulates across turns, so its tail may predate the last tool call.
 */
export function describeSubagentActivity(
  toolCalls: readonly ToolCallPayload[],
): string {
  const running = toolCalls.findLast((tc) => tc.status === 'running');
  if (running) return describeToolCall(running);
  return toolCalls.length > 0 ? 'Reviewing results…' : 'Starting…';
}

/** Running totals, e.g. `4 searches · 9 pages`; empty before any tool call. */
export function summarizeSubagentProgress(
  toolCalls: readonly ToolCallPayload[],
): string {
  let searches = 0;
  let pages = 0;
  for (const { type, status, count } of toolCalls) {
    if (status === 'error') continue;
    if (type === 'web_search' || type === 'image_search') searches += 1;
    else if (type === 'url_fetch') pages += count ?? 1;
    else if (type === 'pdf_loader') pages += 1;
  }
  return [
    searches && `${searches} search${searches === 1 ? '' : 'es'}`,
    pages && plural(pages, 'page'),
  ]
    .filter(Boolean)
    .join(' · ');
}
