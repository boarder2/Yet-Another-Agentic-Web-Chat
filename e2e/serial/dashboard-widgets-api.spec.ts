import { test, expect, type APIRequestContext } from '../fixtures/api';
import { listWidgets, refreshWidget, seedWidgets } from '../utils/seed';
import type { WidgetView } from '../../src/lib/types/widget';

const WIDGETS = '/api/dashboard/widgets';
const ANSWER = 'This is a deterministic test answer.';
const CONFIG = {
  widgetType: 'llm',
  title: 'Contract',
  sources: [],
  prompt: 'test',
  provider: 'test',
  model: 'test-direct',
  refreshFrequency: 60,
  refreshUnit: 'minutes',
};
const LEFT = { x: 0, y: 0, w: 6, h: 4 };
const RIGHT = { ...LEFT, x: 6 };

async function create(
  request: APIRequestContext,
  surface: 'home' | 'dashboard',
  config: Record<string, unknown> = {},
): Promise<WidgetView> {
  const res = await request.post(WIDGETS, {
    data: { config: { ...CONFIG, ...config }, surface },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).widget;
}

// The HTTP contract of the widget routes. Here rather than in `api`, because
// widgets are instance-wide and import replaces all of them.
test.describe('/api/dashboard/widgets', () => {
  test.beforeEach(({ request }) => seedWidgets(request, []));
  test.afterEach(({ request }) => seedWidgets(request, []));

  test('create places a widget in the first free slot of its surface', async ({
    request,
  }) => {
    const first = await create(request, 'dashboard');
    expect(first).toEqual({
      ...CONFIG,
      id: expect.stringMatching(/.+/),
      revision: 1,
      showOnHome: false,
      showOnDashboard: true,
      layout: LEFT,
      content: null,
      error: null,
      lastUpdated: null,
      expiresAt: null,
    });
    const second = await create(request, 'dashboard', { title: 'Second' });
    expect(second.layout).toEqual(RIGHT);
    const home = await create(request, 'home', { title: 'Home' });
    expect(home).toMatchObject({
      showOnHome: true,
      showOnDashboard: false,
      homeLayout: LEFT,
    });
    expect(await listWidgets(request)).toEqual([first, second, home]);
  });

  test('edit replaces the config, keeps the content and expires it', async ({
    request,
  }) => {
    const { id } = await create(request, 'dashboard');
    const fresh = await refreshWidget(request, id);
    const url = `${WIDGETS}/${id}`;
    const config = { ...CONFIG, title: 'Edited', refreshUnit: 'hours' };

    const res = await request.patch(url, { data: { revision: 1, config } });
    expect(res.status()).toBe(200);
    const { widget } = await res.json();
    expect(widget).toEqual({
      ...fresh,
      ...config,
      revision: 2,
      expiresAt: null,
    });

    const stale = await request.patch(url, {
      data: { revision: 1, config: CONFIG },
    });
    expect(stale.status()).toBe(409);
    expect((await stale.json()).error).toContain('changed elsewhere');
    expect(await listWidgets(request)).toEqual([widget]);
  });

  test('placement seeds a home position and leaves the revision alone', async ({
    request,
  }) => {
    await create(request, 'home');
    const { id } = await create(request, 'dashboard');

    const res = await request.patch(`${WIDGETS}/${id}`, {
      data: { showOnHome: true, showOnDashboard: false },
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).widget).toMatchObject({
      revision: 1,
      showOnHome: true,
      showOnDashboard: false,
      layout: LEFT,
      homeLayout: RIGHT,
    });
  });

  test('layouts move only the named widgets on the given surface', async ({
    request,
  }) => {
    const moved = await create(request, 'dashboard');
    const other = await create(request, 'dashboard');
    const layout = { x: 2, y: 5, w: 3, h: 2 };

    const res = await request.put(`${WIDGETS}/layouts`, {
      data: {
        surface: 'dashboard',
        layouts: [
          { id: 'no-longer-there', ...layout },
          { id: moved.id, ...layout },
        ],
      },
    });
    expect(res.status()).toBe(204);
    expect(await listWidgets(request)).toEqual([{ ...moved, layout }, other]);
  });

  test('delete removes the widget once', async ({ request }) => {
    const gone = await create(request, 'dashboard');
    const kept = await create(request, 'dashboard');

    const first = await request.delete(`${WIDGETS}/${gone.id}`);
    expect(first.status()).toBe(204);
    const again = await request.delete(`${WIDGETS}/${gone.id}`);
    expect(again.status()).toBe(404);
    expect(await listWidgets(request)).toEqual([kept]);
  });

  test('refresh runs expired output, reuses fresh output, and can be forced', async ({
    request,
  }) => {
    const { id } = await create(request, 'dashboard');

    const fresh = await refreshWidget(request, id);
    expect(fresh).toMatchObject({ content: ANSWER, error: null, revision: 1 });
    expect(Date.parse(fresh.expiresAt!) - Date.parse(fresh.lastUpdated!)).toBe(
      60 * 60_000,
    );
    expect(await refreshWidget(request, id)).toEqual(fresh);

    // Timestamps have whole seconds, so a new run shows in the next one.
    await expect
      .poll(async () => {
        const forced = await refreshWidget(request, id, { force: true });
        return forced.lastUpdated;
      })
      .not.toBe(fresh.lastUpdated);
  });

  test('a failed refresh is a 200 with the error beside the old content', async ({
    request,
  }) => {
    const { id } = await create(request, 'dashboard');
    await refreshWidget(request, id);
    const edit = await request.patch(`${WIDGETS}/${id}`, {
      data: { revision: 1, config: { ...CONFIG, model: 'no-such-model' } },
    });
    expect(edit.status()).toBe(200);

    const failed = await refreshWidget(request, id);
    expect(failed.error).toBeTruthy();
    expect(failed).toMatchObject({ content: ANSWER, expiresAt: null });
  });

  test('import replaces every widget and accepts old exports', async ({
    request,
  }) => {
    await create(request, 'dashboard', { title: 'Replaced' });
    const { widgetType: _, ...legacy } = CONFIG;
    const lastUpdated = '2026-01-02T03:04:05.000Z';

    const res = await request.put(WIDGETS, {
      data: {
        widgets: [
          { ...legacy, title: 'Legacy' },
          {
            ...CONFIG,
            id: 'kept-id',
            title: 'Current',
            layout: RIGHT,
            showOnHome: true,
            showOnDashboard: false,
            content: 'Exported content',
            lastUpdated,
            isLoading: false,
            error: null,
          },
        ],
      },
    });
    expect(res.status()).toBe(200);
    const { widgets } = await res.json();
    expect(widgets).toMatchObject([
      {
        id: expect.stringMatching(/.+/),
        widgetType: 'llm',
        title: 'Legacy',
        layout: LEFT,
        showOnHome: false,
        showOnDashboard: true,
        content: null,
      },
      {
        id: 'kept-id',
        title: 'Current',
        layout: RIGHT,
        showOnHome: true,
        showOnDashboard: false,
        content: 'Exported content',
        lastUpdated,
        expiresAt: null,
      },
    ]);
    expect(await listWidgets(request)).toEqual(widgets);
  });

  test('an import with one bad entry changes nothing', async ({ request }) => {
    const before = [await create(request, 'dashboard')];
    const valid = { ...CONFIG, id: 'same' };

    for (const widgets of [
      [valid, { ...CONFIG, title: '' }],
      [valid, 'not a widget'],
      [valid, valid],
    ]) {
      const res = await request.put(WIDGETS, { data: { widgets } });
      expect(res.status()).toBe(400);
      expect(await listWidgets(request)).toEqual(before);
    }
  });

  test('expire marks all output stale and keeps it', async ({ request }) => {
    const ids = [
      (await create(request, 'dashboard')).id,
      (await create(request, 'home')).id,
    ];
    const fresh = [];
    for (const id of ids) fresh.push(await refreshWidget(request, id));
    for (const widget of fresh) expect(widget.expiresAt).not.toBeNull();

    const res = await request.post(`${WIDGETS}/expire`);
    expect(res.status()).toBe(204);
    expect(await listWidgets(request)).toEqual(
      fresh.map((widget) => ({ ...widget, expiresAt: null })),
    );
  });
});
