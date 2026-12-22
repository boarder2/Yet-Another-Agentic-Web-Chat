import { removeCitations } from '@/lib/utils/contentStripping';

const MAX_PASSAGE_CHARS = 320;
/** Share of the claim's weighted words a passage must contain to be shown. */
const MIN_COVERAGE = 0.4;
/** A second sentence must earn its place over the better one alone. */
const PAIR_PENALTY = 0.7;

const words = new Intl.Segmenter('en', { granularity: 'word' });
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

const STOPWORDS = new Set(
  'the and for that with from this its was were are has have had been their which'.split(
    ' ',
  ),
);

const hasDigit = (term: string) => /\p{N}/u.test(term);

/** Comparable terms: words of 3+ letters without common endings, and numbers. */
function termsOf(text: string): Set<string> {
  const terms = new Set<string>();
  for (const { segment, isWordLike } of words.segment(text.toLowerCase())) {
    if (!isWordLike || STOPWORDS.has(segment)) continue;
    if (hasDigit(segment)) terms.add(segment.replaceAll(',', ''));
    else if (/[^\p{Script=Latin}]/u.test(segment)) terms.add(segment);
    else if (segment.length > 2)
      terms.add(
        segment.length > 4 ? segment.replace(/(?:ing|ed|es|s)$/, '') : segment,
      );
  }
  return terms;
}

// Pages are untrusted and this runs on the server's event loop, so each of
// these must stay linear: no repeat may cross the character that would start it.
const URL_PART = '\\((?:[^()\\s]|\\([^()\\s]*\\))*(?:\\s+"[^"\\n]*")?\\)';
const LINK_TEXT = '(?<!\\\\)\\[((?:\\\\.|[^\\[\\]\\\\])*)\\]';
const IMAGE = new RegExp(`!${LINK_TEXT}${URL_PART}`, 'g');
const LINK = new RegExp(`${LINK_TEXT}${URL_PART}`, 'g');

/** A line's visible text. A link on `[1]` or `[edit]` is a footnote or control. */
const inlineText = (line: string): string =>
  line
    .replace(IMAGE, '')
    .replace(LINK, (_, text: string) =>
      /^\\\[[^\]]*\]$/.test(text) ? '' : text,
    )
    .replace(
      /(?<![\p{L}\p{N}\\*_])[*_]+(?=\S)|(?<=[^\s\\*_])[*_]+(?![\p{L}\p{N}*_])|`+/gu,
      '',
    )
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1');

const BLOCK_START = /^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d{1,3}[.)]\s+|\|)/;
const STANDALONE = /^\s*[#|]/;

/** Paragraphs, headings, list items and table rows, each on one line. */
function toBlocks(text: string): string[] {
  const blocks: string[] = [];
  let open = false;
  for (const line of text.split(/\r?\n/)) {
    // Blank lines, rules and table separators.
    if (/^[\s|:*_-]*$/.test(line)) {
      open = false;
      continue;
    }
    const starts = BLOCK_START.test(line);
    const visible = inlineText(line.replace(BLOCK_START, ''))
      .replaceAll('|', ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // A wrapped line continues its sentence; splitting there could drop a "not".
    if (open && !starts) blocks[blocks.length - 1] += ` ${visible}`;
    else blocks.push(visible);
    open = !STANDALONE.test(line);
  }
  return blocks;
}

const CHUNK = new RegExp(
  `\\S.{0,${MAX_PASSAGE_CHARS - 1}}(?=\\s|$)|\\S{1,${MAX_PASSAGE_CHARS}}`,
  'g',
);

/** Endings the segmenter takes for the end of a sentence: "U.S.", "Dr.". */
const ABBREVIATION =
  /(?<!\p{L})(?:\p{Lu}|Dr|Mr|Mrs|Ms|Prof|St|No|vs|al|Fig|Inc|Ltd|Co|Corp|Jr|Sr|Gen|Gov|Sen|Rep)\.\s*$/u;

/** A block's sentences to quote, marking with `…` where one is incomplete. */
function toSentences(block: string): string[] {
  const whole: string[] = [];
  let continues = false;
  for (const { segment } of sentences.segment(block)) {
    if (continues) whole[whole.length - 1] += segment;
    else whole.push(segment);
    continues = ABBREVIATION.test(segment);
  }
  return whole.flatMap((sentence) =>
    (sentence.trim().match(CHUNK) ?? []).map(
      (part, i, all) =>
        `${i > 0 || /^\p{Ll}/u.test(part) ? '…' : ''}${part}${i < all.length - 1 ? '…' : ''}`,
    ),
  );
}

/**
 * A finder for the passage of `text` that best matches a claim: one sentence or
 * two neighbouring ones, or undefined when nothing is close enough to show.
 */
export function passageFinder(
  text: string,
): (claim: string) => string | undefined {
  const parts = toBlocks(text).flatMap((sourceBlock, block) =>
    toSentences(sourceBlock).map((sentence) => ({
      sentence,
      block,
      terms: termsOf(sentence),
    })),
  );
  const frequency = new Map<string, number>();
  for (const { terms } of parts) {
    for (const term of terms) {
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
    }
  }
  // Rare words say more than common ones, and figures more than words.
  const weight = (term: string) =>
    Math.log(1 + (parts.length + 1) / ((frequency.get(term) ?? 0) + 1)) *
    (hasDigit(term) ? 2 : 1);

  return (claim) => {
    const wanted = [...termsOf(inlineText(removeCitations(claim)))].map(
      (term) => ({
        term,
        weight: weight(term),
      }),
    );
    const total = wanted.reduce((sum, { weight }) => sum + weight, 0);
    const figures = wanted.filter(({ term }) => hasDigit(term));
    const needed = wanted.length >= 4 ? 3 : 2;

    let best: { passage: string; score: number } | undefined;
    const consider = (
      passage: string,
      has: (term: string) => boolean,
      factor = 1,
    ) => {
      const found = wanted.filter(({ term }) => has(term));
      const score =
        (factor * found.reduce((sum, { weight }) => sum + weight, 0)) / total;
      if (
        found.length >= needed &&
        score >= MIN_COVERAGE &&
        score > (best?.score ?? 0) &&
        (figures.length === 0 || figures.some(({ term }) => has(term)))
      ) {
        best = { passage, score };
      }
    };

    parts.forEach(({ sentence, block, terms }, i) => {
      consider(sentence, (term) => terms.has(term));
      const next = parts[i + 1];
      // Joining table cells or list items could state what the page does not.
      if (
        next?.block === block &&
        sentence.length + next.sentence.length < MAX_PASSAGE_CHARS
      ) {
        consider(
          `${sentence} ${next.sentence}`,
          (term) => terms.has(term) || next.terms.has(term),
          PAIR_PENALTY,
        );
      }
    });
    return best?.passage;
  };
}
