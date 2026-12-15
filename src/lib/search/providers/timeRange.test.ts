import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/config', () => ({
  getSearxngApiEndpoint: () => 'http://searx.test',
  getBraveSearchApiKey: () => 'brave-key',
  getBraveLLMApiKey: () => 'brave-llm-key',
  getMojeekApiKey: () => 'mojeek-key',
}));
vi.mock('@/lib/settings/server', () => ({
  getSearchLocale: () => ({}),
}));

import { braveLLMProvider } from './braveLLM';
import { braveSearchProvider } from './braveSearch';
import { mojeekProvider } from './mojeek';
import { searxngProvider } from './searxng';
import { SearchProvider, TIME_RANGES, TimeRange } from './types';

const fetchMock = vi.fn();

const requestedParams = async (
  provider: SearchProvider,
  timeRange?: TimeRange,
) => {
  fetchMock.mockClear();
  await provider.webSearch('q', { timeRange });
  return new URL(fetchMock.mock.calls[0][0] as string).searchParams;
};

describe('web search time range', () => {
  beforeEach(() => {
    fetchMock.mockImplementation(
      async () => new Response('{}', { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('declares time range support on every provider', () => {
    for (const provider of [
      searxngProvider,
      braveSearchProvider,
      braveLLMProvider,
      mojeekProvider,
    ]) {
      expect(provider.capabilities.timeRange).toBe(true);
    }
  });

  it.each(TIME_RANGES)('passes %s to SearXNG as time_range', async (range) => {
    const params = await requestedParams(searxngProvider, range);
    expect(params.get('time_range')).toBe(range);
  });

  it('reflects the SearXNG time range in the search URL', async () => {
    const res = await searxngProvider.webSearch('q', { timeRange: 'week' });
    expect(new URL(res.searchUrl!).searchParams.get('time_range')).toBe('week');
  });

  it.each([
    ['day', 'pd'],
    ['week', 'pw'],
    ['month', 'pm'],
    ['year', 'py'],
  ] as const)('maps %s to Brave freshness %s', async (range, freshness) => {
    expect(
      (await requestedParams(braveSearchProvider, range)).get('freshness'),
    ).toBe(freshness);
    expect(
      (await requestedParams(braveLLMProvider, range)).get('freshness'),
    ).toBe(freshness);
  });

  it('maps each range to a trailing Mojeek since date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const expected: Record<TimeRange, string> = {
      day: '20260314',
      week: '20260308',
      month: '20260212',
      year: '20250315',
    };
    let now = Date.parse('2026-03-15T12:00:00Z');
    for (const range of TIME_RANGES) {
      // Step past Mojeek's 1 s request spacing so the queue never waits.
      now += 2000;
      vi.setSystemTime(now);
      expect((await requestedParams(mojeekProvider, range)).get('since')).toBe(
        expected[range],
      );
    }
  });

  it('sends no recency parameter when no time range is given', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-04-01T00:00:00Z'));
    expect((await requestedParams(searxngProvider)).has('time_range')).toBe(
      false,
    );
    expect((await requestedParams(braveSearchProvider)).has('freshness')).toBe(
      false,
    );
    expect((await requestedParams(braveLLMProvider)).has('freshness')).toBe(
      false,
    );
    expect((await requestedParams(mojeekProvider)).has('since')).toBe(false);
  });
});
