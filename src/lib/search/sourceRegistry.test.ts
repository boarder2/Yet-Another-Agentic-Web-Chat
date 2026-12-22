import { Document } from '@langchain/core/documents';
import { describe, expect, it } from 'vitest';
import { deduplicateDocuments, SourceRegistry } from './sourceRegistry';

const doc = (
  url: string,
  pageContent = url,
  metadata: Record<string, unknown> = {},
) => new Document({ pageContent, metadata: { url, ...metadata } });

const ids = (documents: Document[]) =>
  documents.map((document) => document.metadata.sourceId);

describe('SourceRegistry', () => {
  it('keeps a fetched page on the number its search result had', () => {
    const registry = new SourceRegistry();
    registry.register([
      doc('a', 'snippet a', { processingType: 'preview-only' }),
      doc('b', 'snippet b', { processingType: 'preview-only' }),
    ]);
    const [page] = registry.register([doc('a', 'full page a')]);
    const [next] = registry.register([doc('c')]);

    expect(page.metadata.sourceId).toBe(1);
    expect(next.metadata.sourceId).toBe(3);
    expect(registry.documents.map((d) => d.pageContent)).toEqual([
      'full page a',
      'snippet b',
      'c',
    ]);
  });

  it('does not let a later snippet replace a page that was read', () => {
    const registry = new SourceRegistry();
    registry.register([doc('a', 'full page')]);
    registry.register([
      doc('a', 'snippet', { processingType: 'preview-only' }),
    ]);
    expect(registry.documents[0].pageContent).toBe('full page');
  });

  it('continues numbering after seeded sources, keeping their numbers', () => {
    const registry = new SourceRegistry();
    registry.seed([
      doc('a', 'a', { sourceId: 2 }),
      doc('b', 'b', { sourceId: 5 }),
    ]);
    expect(ids(registry.register([doc('c'), doc('b')]))).toEqual([6, 5]);
  });

  it('renumbers a child run without trusting its numbers', () => {
    const registry = new SourceRegistry();
    registry.register([doc('a'), doc('b')]);
    const adopted = registry.adopt('x[1] y[2] z[7]', [
      doc('b', 'b', { sourceId: 1 }),
      doc('c', 'c', { sourceId: 2 }),
    ]);
    expect(adopted.text).toBe('x[2] y[3] z');
    expect(ids(adopted.documents)).toEqual([2, 3]);
  });
});

describe('deduplicateDocuments', () => {
  it('numbers unnumbered documents and keeps file sections apart', () => {
    const section = (text: string) =>
      doc('File', text, { source: 'file_search', title: 'notes.md' });
    const result = deduplicateDocuments([
      section('one'),
      section('two'),
      section('one'),
    ]);
    expect(ids(result)).toEqual([1, 2]);
  });
});
