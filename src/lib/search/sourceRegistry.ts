import { Document } from '@langchain/core/documents';
import { remapCitations } from '@/lib/utils/citations';

function documentKey(document: Document): string {
  const metadata = (document.metadata ?? {}) as Record<string, unknown>;
  const url = metadata.url;
  if (typeof url === 'string' && url.length > 0 && url !== 'File') {
    return `url:${url}`;
  }

  const source =
    metadata.source ?? metadata.filePath ?? metadata.path ?? metadata.filename;
  if (
    typeof source === 'string' &&
    source.length > 0 &&
    source !== 'file_search'
  ) {
    return `source:${source}`;
  }

  const title = typeof metadata.title === 'string' ? metadata.title : '';
  return `content:${title}::${document.pageContent}`;
}

const SNIPPET_TYPES = new Set(['preview-only', 'image-search']);

const isSnippet = (document: Document): boolean =>
  SNIPPET_TYPES.has(document.metadata?.processingType);

/**
 * One run's sources and the numbers they are cited by. A source keeps its
 * number however often it is retrieved; reading a page replaces the snippet a
 * search returned for it.
 */
export class SourceRegistry {
  private readonly ids = new Map<string, number>();
  private readonly byId = new Map<number, Document>();
  private nextId = 1;

  /** Every source, in citation order. */
  get documents(): Document[] {
    return [...this.byId].sort(([a], [b]) => a - b).map(([, doc]) => doc);
  }

  /** Number documents for this run, ignoring any number they arrive with. */
  register(documents: readonly Document[]): Document[] {
    return documents.map((document) =>
      this.store(document, this.ids.get(documentKey(document)) ?? this.nextId),
    );
  }

  /** Restore documents this run already numbered. */
  seed(documents: readonly Document[]): void {
    for (const document of documents) {
      const claimed = document.metadata?.sourceId;
      const free =
        Number.isInteger(claimed) && claimed > 0 && !this.byId.has(claimed);
      this.store(
        document,
        this.ids.get(documentKey(document)) ?? (free ? claimed : this.nextId),
      );
    }
  }

  /** Take in a child run's sources and renumber its text's citations to match. */
  adopt(
    text: string,
    documents: readonly Document[],
  ): { text: string; documents: Document[] } {
    const registered = this.register(documents);
    const ids = new Map(
      documents.map((document, i) => [
        document.metadata?.sourceId as number,
        registered[i].metadata.sourceId as number,
      ]),
    );
    return { text: remapCitations(text, ids), documents: registered };
  }

  private store(document: Document, id: number): Document {
    const numbered =
      document.metadata?.sourceId === id
        ? document
        : new Document({
            pageContent: document.pageContent,
            metadata: { ...document.metadata, sourceId: id },
          });
    const known = this.byId.get(id);
    if (!known || (isSnippet(known) && !isSnippet(numbered))) {
      this.byId.set(id, numbered);
    }
    this.ids.set(documentKey(document), id);
    this.nextId = Math.max(this.nextId, id + 1);
    return numbered;
  }
}

/** Deduplicate a run's documents, keeping the numbers they already carry. */
export function deduplicateDocuments(
  documents: readonly Document[],
): Document[] {
  const registry = new SourceRegistry();
  registry.seed(documents);
  return registry.documents;
}
