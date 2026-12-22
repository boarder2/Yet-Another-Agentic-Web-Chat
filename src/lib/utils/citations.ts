import type { Document } from '@langchain/core/documents';

// Spans where a bracketed number is an index or an interval, not a citation.
// `$…$` follows the renderer's currency rule: no space inside the delimiters
// and no digit after the closing one.
const CODE = '(`{3,}|~{3,})[\\s\\S]*?(?:\\1|$)|`[^`\\n]+`';
const MATH =
  '\\$\\$[\\s\\S]*?\\$\\$|\\\\\\([\\s\\S]*?\\\\\\)|\\\\\\[[\\s\\S]*?\\\\\\]|' +
  '(?<!\\\\)\\$(?!\\s)[^$\\n]*[^\\s$\\\\]\\$(?!\\d)';
// Up to three digits, so a year is prose; `[1](url)` is a link.
const CITATION = '\\[([1-9]\\d{0,2}(?:\\s*,\\s*[1-9]\\d{0,2})*)\\](?!\\()';
const SKIPPED_OR_CITATION = new RegExp(`${CODE}|${MATH}|${CITATION}`, 'g');

/** Rewrite each `[1]` / `[1, 2]` marker outside code and math. */
export function replaceCitations(
  text: string,
  replace: (numbers: number[], marker: string) => string,
): string {
  return text.replace(
    SKIPPED_OR_CITATION,
    (match, _fence: string | undefined, numbers: string | undefined) =>
      numbers ? replace(numbers.split(',').map(Number), match) : match,
  );
}

/** Renumber citations, dropping any whose source is unknown. */
export function remapCitations(
  text: string,
  ids: ReadonlyMap<number, number>,
): string {
  return replaceCitations(text, (numbers) =>
    numbers
      .map((number) => ids.get(number))
      .filter((id) => id !== undefined)
      .map((id) => `[${id}]`)
      .join(''),
  );
}

/** The number a source is cited by; its position when it predates source IDs. */
export function sourceNumber(source: Document, index: number): number {
  return (source.metadata?.sourceId as number | undefined) ?? index + 1;
}

export function findCitedSource(
  sources: readonly Document[],
  number: number,
): Document | undefined {
  return sources.find((source, i) => sourceNumber(source, i) === number);
}
