import { Document } from '@langchain/core/documents';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadCachedRecord } = vi.hoisted(() => ({ loadCachedRecord: vi.fn() }));
vi.mock('@/lib/utils/webCache', () => ({
  loadCachedRecord,
  SUMMARIZED_PAGE_CHARS: 50_000,
}));

import { attachEvidence } from './citationEvidence';

const SENTENCE = 'Sales fell 5.5% in 2023 after a record year.';
const source = (sourceId: number, processingType: string) =>
  new Document({
    pageContent: `Summary: ${SENTENCE}`,
    metadata: { sourceId, processingType, url: 'https://a.test/page' },
  });

beforeEach(() => {
  loadCachedRecord.mockReset();
});

describe('attachEvidence', () => {
  it('quotes the page itself when the source holds a summary of it', async () => {
    loadCachedRecord.mockResolvedValue({ pageContent: `Intro. ${SENTENCE}` });
    const [cited] = await attachEvidence('Sales fell 5.5% in 2023[1].', [
      source(1, 'url-content-extraction'),
    ]);
    expect(cited.metadata.evidence).toEqual([
      { claim: 'Sales fell 5.5% in 2023', passage: SENTENCE },
    ]);
  });

  it('never quotes model-written text', async () => {
    loadCachedRecord.mockResolvedValue(null);
    const sources = [
      source(1, 'url-content-extraction'),
      source(2, 'image-analysis'),
    ];
    expect(
      await attachEvidence('Sales fell 5.5% in 2023[1][2].', sources),
    ).toEqual(sources);
  });

  it('leaves uncited sources and unreadable pages alone', async () => {
    loadCachedRecord.mockRejectedValue(new Error('disk'));
    const sources = [
      source(1, 'url-content-extraction'),
      source(2, 'url-direct-content'),
    ];
    expect(
      await attachEvidence('Sales fell 5.5% in 2023[1].', sources),
    ).toEqual(sources);
  });
});
