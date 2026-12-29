import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { qk } from '@/lib/api/keys';
import type { WidgetView } from '@/lib/types/widget';
import { useUpdateWidget, useWidgetChanges } from './useWidgets';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const WIDGET = {
  widgetType: 'llm',
  id: 'w1',
  title: 'One',
  prompt: 'p',
  provider: 'test',
  model: 'test-direct',
  sources: [],
  refreshFrequency: 1,
  refreshUnit: 'hours',
  revision: 1,
  showOnHome: false,
  showOnDashboard: true,
  layout: { x: 0, y: 0, w: 6, h: 4 },
  content: 'text',
  error: null,
  lastUpdated: '2026-01-01T00:00:00.000Z',
  expiresAt: '2999-01-01T00:00:00.000Z',
} as WidgetView;

let qc: QueryClient;
const fetchMock = vi.fn<(url: string, init?: RequestInit) => unknown>();

/** Renders once to get the hook's result; its mutations outlive the render. */
function runHook<T>(hook: () => T): T {
  let result!: T;
  const Probe = () => {
    result = hook();
    return null;
  };
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client: qc }, createElement(Probe)),
  );
  return result;
}

const cached = () => qc.getQueryData<WidgetView[]>(qk.widgets)!;
const idle = () => vi.waitFor(() => expect(qc.isMutating()).toBe(0));

beforeEach(() => {
  qc = new QueryClient();
  qc.setQueryData(qk.widgets, [WIDGET]);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  qc.clear();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

it('rejects a refused save without waiting for the list to reload', async () => {
  const reload = vi.fn(() => new Promise<WidgetView[]>(() => {}));
  const unsubscribe = new QueryObserver(qc, {
    queryKey: qk.widgets,
    queryFn: reload,
    staleTime: Infinity,
  }).subscribe(() => {});
  fetchMock.mockImplementation(async () =>
    Response.json({ error: 'Changed elsewhere' }, { status: 409 }),
  );

  const { mutateAsync } = runHook(useUpdateWidget);
  const outcome = await Promise.race([
    mutateAsync({ id: 'w1', revision: 1, config: WIDGET }).catch(
      (e: Error) => e.message,
    ),
    new Promise((resolve) => setTimeout(resolve, 500, 'still waiting')),
  ]);

  expect(outcome).toBe('Changed elsewhere');
  expect(reload).toHaveBeenCalledOnce();
  unsubscribe();
});

it('sends one more expiry for all theme changes made while one is under way', async () => {
  // A running refresh may still store output styled for an older theme.
  void qc
    .getMutationCache()
    .build(qc, {
      mutationKey: qk.widgetRefreshes,
      mutationFn: () => new Promise(() => {}),
    })
    .execute({ widget: WIDGET, force: true });
  const replies: Array<() => void> = [];
  fetchMock.mockImplementation(
    () =>
      new Promise((resolve) =>
        replies.push(() => resolve(new Response(null, { status: 204 }))),
      ),
  );

  const { expireWidgets } = runHook(useWidgetChanges);
  expireWidgets();
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  for (let i = 0; i < 30; i++) expireWidgets();
  expect(fetchMock).toHaveBeenCalledTimes(1);

  replies[0]();
  // Sent after the last theme change, so it covers that one as well.
  await vi.waitFor(() => expect(replies).toHaveLength(2));
  replies[1]();
  await vi.waitFor(() =>
    expect(qc.isMutating({ mutationKey: qk.widgetChanges })).toBe(0),
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(cached()[0].expiresAt).toBeNull();
});

it('shows a widget placed on home in the slot the server picked', async () => {
  const homeLayout = { x: 6, y: 0, w: 6, h: 4 };
  fetchMock.mockImplementation(async () =>
    Response.json({ widget: { ...WIDGET, showOnHome: true, homeLayout } }),
  );

  runHook(useWidgetChanges).setPlacement('w1', { showOnHome: true });
  await idle();

  expect(cached()[0]).toMatchObject({ showOnHome: true, homeLayout });
});
