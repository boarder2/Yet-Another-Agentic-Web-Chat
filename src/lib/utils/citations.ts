import type { Document } from '@langchain/core/documents';
import { mapOutsideWidgets } from '@/lib/widgets/envelope';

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
  replace: (numbers: number[], marker: string, offset: number) => string,
): string {
  return text.replace(
    SKIPPED_OR_CITATION,
    (
      match,
      _fence: string | undefined,
      numbers: string | undefined,
      offset: number,
    ) =>
      numbers ? replace(numbers.split(',').map(Number), match, offset) : match,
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

/** The passage of a source closest to a claim that cites it. */
export interface CitationEvidence {
  claim: string;
  passage: string;
}

const MAX_CLAIM_CHARS = 400;

const CLAIM_START =
  /[.!?]["”’)*_\]]*\s+|[。！？]|\[\d{1,3}(?:\s*,\s*\d{1,3})*\]/g;

/**
 * What a citation at `offset` backs: its sentence, whichever side of the period
 * it is on, or the clause since the previous citation in that sentence.
 */
export function claimBefore(text: string, offset: number): string {
  const before = text
    .slice(Math.max(0, offset - MAX_CLAIM_CHARS), offset)
    .replace(/(?:\[\d[\d,\s]*\]|[\s.!?。！？,;:|])+$/, '');
  const line = before.slice(before.lastIndexOf('\n') + 1);
  let sentence = 0;
  let clause = 0;
  for (const { 0: boundary, index } of line.matchAll(CLAIM_START)) {
    clause = index + boundary.length;
    if (!boundary.startsWith('[')) sentence = clause;
  }
  // A few words after a citation do not stand alone as a claim.
  const standsAlone = line.slice(clause).trim().split(/\s+/).length >= 4;
  return line.slice(standsAlone ? clause : sentence);
}

/** Every claim in an answer, by the source number it cites. */
export function citedClaims(answer: string): Map<number, Set<string>> {
  const claims = new Map<number, Set<string>>();
  mapOutsideWidgets(answer, (text) =>
    replaceCitations(text, (numbers, marker, offset) => {
      const claim = claimBefore(text, offset);
      for (const number of numbers) {
        claims.set(number, (claims.get(number) ?? new Set()).add(claim));
      }
      return marker;
    }),
  );
  return claims;
}
