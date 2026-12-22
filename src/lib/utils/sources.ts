// Bundled into the chat page: keep LangChain imports type-only.
import type { Document } from '@langchain/core/documents';
import {
  citedClaims,
  findCitedSource,
  sourceNumber,
} from '@/lib/utils/citations';
import { removeThinkingAroundWidgets } from '@/lib/utils/contentStripping';
import { mapOutsideWidgets } from '@/lib/widgets/envelope';

const SNIPPET_TYPES = new Set(['preview-only', 'image-search']);

/** Whether a source is only a search result, not something the agent read. */
export const isSnippet = (source: Document): boolean =>
  SNIPPET_TYPES.has(source.metadata?.processingType);

export const isCapabilityDocument = (source: Document): boolean =>
  source.metadata.source === 'yaawc_docs';

/** What a citation calls its source: the site, or the title of a file. */
export function sourceName(source: Document): string {
  if (isCapabilityDocument(source)) return 'YAAWC docs';
  const url = String(source.metadata.url ?? '');
  const host = URL.canParse(url) ? new URL(url).hostname : '';
  return host.replace(/^www\./, '') || source.metadata.title || url;
}

export interface NumberedSource {
  source: Document;
  number: number;
}

/** An answer's sources by how it used them, leaving out empty groups. */
export function groupSources(
  answer: string,
  sources: readonly Document[],
): { label: string; sources: NumberedSource[] }[] {
  // A response stopped while reasoning leaves its think block open.
  const visible = mapOutsideWidgets(
    removeThinkingAroundWidgets(answer),
    (text) => text.replace(/<think[^>]*>[\s\S]*$/, ''),
  );
  const cited = new Set(
    [...citedClaims(visible).keys()].map((n) => findCitedSource(sources, n)),
  );
  const groups = {
    Cited: [] as NumberedSource[],
    Read: [] as NumberedSource[],
    'Found in search': [] as NumberedSource[],
  };
  sources.forEach((source, i) => {
    const number = sourceNumber(source, i);
    const label = cited.has(source)
      ? 'Cited'
      : isSnippet(source)
        ? 'Found in search'
        : 'Read';
    groups[label].push({ source, number });
  });
  return Object.entries(groups)
    .map(([label, grouped]) => ({ label, sources: grouped }))
    .filter((group) => group.sources.length > 0);
}
