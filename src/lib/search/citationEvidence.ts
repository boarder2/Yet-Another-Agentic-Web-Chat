import { Document } from '@langchain/core/documents';
import {
  citedClaims,
  sourceNumber,
  type CitationEvidence,
} from '@/lib/utils/citations';
import { passageFinder } from '@/lib/utils/passages';
import { requireHttpUrl } from '@/lib/utils/url';
import { loadCachedRecord, SUMMARIZED_PAGE_CHARS } from '@/lib/utils/webCache';

/** Model-written content, which must not be shown as a quote. */
const GENERATED_TYPES = new Set(['image-analysis', 'image-generation']);

async function originalText(source: Document): Promise<string | undefined> {
  const { processingType, url } = source.metadata;
  if (GENERATED_TYPES.has(processingType)) return undefined;
  if (processingType !== 'url-content-extraction') return source.pageContent;
  // The source holds a summary of the page; the fetch cache holds the page.
  const page = await loadCachedRecord(requireHttpUrl(url));
  return page?.pageContent.slice(0, SUMMARIZED_PAGE_CHARS);
}

/**
 * Attach to each cited source the passage closest to every claim citing it, as
 * `metadata.evidence`. Matching is textual, so it shows a reader where to look;
 * it does not establish that the source supports the claim.
 */
export async function attachEvidence(
  answer: string,
  sources: Document[],
): Promise<Document[]> {
  if (sources.length === 0) return sources;
  const claims = citedClaims(answer);
  return Promise.all(
    sources.map(async (source, i) => {
      const cited = claims.get(sourceNumber(source, i));
      if (!cited) return source;
      try {
        const text = await originalText(source);
        if (!text) return source;
        const find = passageFinder(text);
        const evidence: CitationEvidence[] = [...cited].flatMap((claim) => {
          const passage = find(claim);
          return passage ? [{ claim, passage }] : [];
        });
        if (evidence.length === 0) return source;
        return new Document({
          pageContent: source.pageContent,
          metadata: { ...source.metadata, evidence },
        });
      } catch (err) {
        console.warn('[citationEvidence] skipped a source:', err);
        return source;
      }
    }),
  );
}
