import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import * as schema from '@/lib/db/schema';
import type { NewWidget } from './widgetSchema';

const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
const runLlmWidget = vi.fn();
const runCodeWidget = vi.fn();

let service: typeof import('./widgetService');
let collectionRoute: typeof import('@/app/api/dashboard/widgets/route');

const NOW = new Date('2026-03-01T12:00:00.000Z');
const clock = { now: NOW.toISOString(), timeZone: 'UTC' };

beforeAll(async () => {
  vi.doMock('@/lib/db', () => ({ default: testDb, sqlite }));
  vi.doMock('./llmWidgetRunner', () => ({ runLlmWidget }));
  vi.doMock('./codeWidgetRunner', () => ({ runCodeWidget }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  service = await import('./widgetService');
  collectionRoute = await import('@/app/api/dashboard/widgets/route');
});

afterAll(() => {
  sqlite.close();
  vi.doUnmock('@/lib/db');
  vi.doUnmock('./llmWidgetRunner');
  vi.doUnmock('./codeWidgetRunner');
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  testDb.delete(schema.widgets).run();
  runLlmWidget.mockReset().mockResolvedValue({ success: true, content: 'new' });
  runCodeWidget
    .mockReset()
    .mockResolvedValue({ success: true, content: 'new' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const llm = {
  widgetType: 'llm' as const,
  title: 'News',
  sources: [],
  prompt: 'Summarize',
  provider: 'test',
  model: 'test-model',
  refreshFrequency: 30,
  refreshUnit: 'minutes' as const,
};
const code = {
  widgetType: 'code' as const,
  title: 'Clock',
  sources: [],
  code: 'render()',
  refreshFrequency: 2,
  refreshUnit: 'hours' as const,
};
const chart = {
  type: 'bar' as const,
  data: [{ day: 'Mon', count: 3 }],
  series: [{ key: 'count' }],
  xKey: 'day',
};
const HOUR = 3_600_000;

const create = (
  input: NewWidget = llm,
  surface: 'home' | 'dashboard' = 'dashboard',
) => service.createWidget(input, surface);
const stored = (id: string) =>
  testDb.select().from(schema.widgets).where(eq(schema.widgets.id, id)).get()!;
/** Gives a widget fresh output, as an earlier refresh would have. */
const giveOutput = (id: string, expiresAt = new Date(NOW.getTime() + HOUR)) =>
  testDb
    .update(schema.widgets)
    .set({
      content: 'old',
      charts: { c1: chart },
      lastUpdatedAt: new Date(NOW.getTime() - HOUR),
      expiresAt,
    })
    .where(eq(schema.widgets.id, id))
    .run();
const status = (code: number) => expect.objectContaining({ status: code });

describe('createWidget', () => {
  it('takes the first free slot on the target surface', () => {
    const slot = { w: 6, h: 4 };
    const first = create();
    const second = create();
    const third = create();
    expect([first, second, third].map((w) => w.layout)).toEqual([
      { x: 0, y: 0, ...slot },
      { x: 6, y: 0, ...slot },
      { x: 0, y: 4, ...slot },
    ]);

    service.deleteWidget(second.id);
    expect(create().layout).toEqual({ x: 6, y: 0, ...slot });
  });

  it('ignores widgets that are only on the other surface', () => {
    create();
    const home = create(llm, 'home');

    expect(home.homeLayout).toEqual({ x: 0, y: 0, w: 6, h: 4 });
    expect(home).toMatchObject({ showOnHome: true, showOnDashboard: false });
    expect(create().layout).toMatchObject({ x: 6, y: 0 });
  });

  it('takes the other surface flag from the config, else false', () => {
    expect(create()).toMatchObject({
      showOnHome: false,
      showOnDashboard: true,
    });
    expect(create({ ...llm, showOnHome: true })).toMatchObject({
      showOnHome: true,
      showOnDashboard: true,
    });
    expect(create({ ...llm, showOnDashboard: true }, 'home')).toMatchObject({
      showOnHome: true,
      showOnDashboard: true,
    });
  });

  it('starts at revision 1 with no output and lists in insertion order', () => {
    const widgets = [create(), create(code), create()];

    expect(widgets[0]).toMatchObject({
      revision: 1,
      content: null,
      error: null,
      lastUpdated: null,
      expiresAt: null,
    });
    expect(service.listWidgets()).toEqual(widgets);
  });
});

describe('updateWidgetConfig', () => {
  it('rejects a stale revision and changes nothing', () => {
    const { id } = create();
    service.updateWidgetConfig(id, 1, { ...llm, title: 'Edited' });
    giveOutput(id);
    const before = stored(id);

    expect(() => service.updateWidgetConfig(id, 1, code)).toThrow(status(409));
    expect(stored(id)).toEqual(before);
  });

  it('replaces the config instead of merging it', () => {
    const { id } = create({ ...llm, tool_names: ['web_search'] });

    const view = service.updateWidgetConfig(id, 1, code);

    expect(stored(id).config).toEqual(code);
    for (const field of ['prompt', 'provider', 'model', 'tool_names'])
      expect(view).not.toHaveProperty(field);
  });

  it('bumps the revision and expires output but keeps it visible', () => {
    const created = create();
    giveOutput(created.id);

    expect(
      service.updateWidgetConfig(created.id, 1, { ...llm, title: 'Edited' }),
    ).toMatchObject({
      title: 'Edited',
      revision: 2,
      content: 'old',
      charts: { c1: chart },
      expiresAt: null,
      layout: created.layout,
      showOnDashboard: true,
    });
  });

  it('reports an unknown id as not found', () => {
    expect(() => service.updateWidgetConfig('gone', 1, llm)).toThrow(
      status(404),
    );
  });
});

describe('setWidgetPlacement', () => {
  it('changes only the flags it is given', () => {
    const { id } = create();
    giveOutput(id);
    const before = stored(id);

    service.setWidgetPlacement(id, { showOnDashboard: false });

    expect(stored(id)).toEqual({ ...before, showOnDashboard: false });
  });

  it('seeds a free home slot the first time a widget goes on home', () => {
    create(llm, 'home');
    const { id } = create();
    giveOutput(id);
    const before = stored(id);

    service.setWidgetPlacement(id, { showOnHome: true });

    expect(stored(id)).toEqual({
      ...before,
      showOnHome: true,
      homeLayout: { x: 6, y: 0, w: 6, h: 4 },
    });
  });

  it('keeps an existing home position when put back on home', () => {
    const { id } = create(llm, 'home');
    const homeLayout = { x: 3, y: 9, w: 5, h: 5 };
    service.updateWidgetLayouts('home', [{ id, ...homeLayout }]);

    service.setWidgetPlacement(id, { showOnHome: false });
    expect(
      service.setWidgetPlacement(id, { showOnHome: true }).homeLayout,
    ).toEqual(homeLayout);
  });

  it('reports an unknown id as not found', () => {
    for (const patch of [{ showOnHome: true }, { showOnDashboard: false }])
      expect(() => service.setWidgetPlacement('gone', patch)).toThrow(
        status(404),
      );
  });
});

describe('updateWidgetLayouts', () => {
  const moved = { x: 2, y: 7, w: 8, h: 3 };

  it.each([
    ['dashboard', 'layout'],
    ['home', 'homeLayout'],
  ] as const)('on %s changes only %s', (surface, column) => {
    const { id } = create({ ...llm, showOnDashboard: true }, 'home');
    const other = create();
    giveOutput(id);
    const before = stored(id);
    const otherBefore = stored(other.id);

    service.updateWidgetLayouts(surface, [{ id, ...moved }]);

    expect(stored(id)).toEqual({ ...before, [column]: moved });
    expect(stored(other.id)).toEqual(otherBefore);
  });

  it('ignores ids that no longer exist and still moves the rest', () => {
    const { id } = create();

    service.updateWidgetLayouts('dashboard', [
      { id: 'gone', ...moved },
      { id, ...moved },
    ]);

    expect(service.listWidgets()).toMatchObject([{ id, layout: moved }]);
  });
});

describe('import', () => {
  const put = (widgets: unknown) =>
    collectionRoute.PUT(
      new Request('http://localhost/api/dashboard/widgets', {
        method: 'PUT',
        body: JSON.stringify({ widgets }),
      }),
    );

  it('replaces every widget, in the order given', async () => {
    create();
    const response = await put([
      { ...llm, id: 'z' },
      { ...code, id: 'a' },
      { ...llm, id: 'm' },
    ]);

    expect(response.status).toBe(200);
    const { widgets } = await response.json();
    expect(widgets.map((w: { id: string }) => w.id)).toEqual(['z', 'a', 'm']);
    expect(service.listWidgets()).toEqual(widgets);
  });

  it.each([
    ['an invalid entry', [{ ...llm, id: 'a' }, { title: 'No type' }]],
    [
      'too many sources',
      [
        {
          ...llm,
          sources: Array(9).fill({
            url: 'https://example.com',
            type: 'Web Page',
          }),
        },
      ],
    ],
    ['too much code', [{ ...code, code: 'x'.repeat(50_001) }]],
  ])('changes nothing and is a 400 with %s', async (_name, entries) => {
    create();
    const before = service.listWidgets();

    expect((await put(entries)).status).toBe(400);
    expect(service.listWidgets()).toEqual(before);
  });

  it('rolls back when an insert fails', () => {
    create();
    const before = service.listWidgets();
    sqlite.exec(
      `CREATE TRIGGER reject_import BEFORE INSERT ON widgets WHEN NEW.id = 'bad'
       BEGIN SELECT RAISE(ABORT, 'rejected'); END`,
    );
    try {
      expect(() =>
        service.importWidgets([
          { ...llm, id: 'ok' },
          { ...llm, id: 'bad' },
        ]),
      ).toThrow('rejected');
    } finally {
      sqlite.exec('DROP TRIGGER reject_import');
    }
    expect(service.listWidgets()).toEqual(before);
  });

  it('backfills legacy entries', async () => {
    const { widgetType: _type, ...legacy } = llm;

    expect((await put([legacy, legacy])).status).toBe(200);

    const [first, second] = service.listWidgets();
    expect(first).toMatchObject({
      widgetType: 'llm',
      showOnHome: false,
      showOnDashboard: true,
      layout: { x: 0, y: 0, w: 6, h: 4 },
    });
    expect(second.layout).toEqual({ x: 6, y: 0, w: 6, h: 4 });
    expect(first.id).toBeTruthy();
    expect(second.id).not.toBe(first.id);
  });

  it('round-trips an export, leaving its content expired', async () => {
    const { id } = create();
    giveOutput(id);
    const [exported] = service.listWidgets();

    await put([exported]);

    expect(service.listWidgets()).toEqual([
      { ...exported, revision: expect.any(Number), expiresAt: null },
    ]);
  });
});

describe('refreshWidget', () => {
  const refresh = (id: string, force?: boolean) =>
    service.refreshWidget(id, { force, clock });
  /** Holds the next run open until `finish` is called. */
  const holdRun = () => {
    let finish!: (result: object) => void;
    runLlmWidget.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    return (result: object = { success: true, content: 'new' }) =>
      finish(result);
  };

  it('returns unexpired output without a run', async () => {
    const { id } = create();
    giveOutput(id);

    expect((await refresh(id)).content).toBe('old');
    expect(runLlmWidget).not.toHaveBeenCalled();
  });

  it('runs unexpired output when forced', async () => {
    const { id } = create();
    giveOutput(id);

    expect((await refresh(id, true)).content).toBe('new');
    expect(runLlmWidget).toHaveBeenCalledOnce();
  });

  it('runs expired output and stores it until the next interval', async () => {
    const { id } = create(code);
    giveOutput(id, new Date(NOW.getTime() - 1000));
    runCodeWidget.mockResolvedValue({
      success: true,
      content: 'new',
      charts: { c2: chart },
    });

    const view = await refresh(id);

    expect(runLlmWidget).not.toHaveBeenCalled();
    expect(view).toMatchObject({
      content: 'new',
      charts: { c2: chart },
      revision: 1,
      lastUpdated: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + 2 * HOUR).toISOString(),
    });
    expect(service.listWidgets()).toEqual([view]);

    await refresh(id);
    expect(runCodeWidget).toHaveBeenCalledOnce();
  });

  it('shares one run between concurrent calls, then allows another', async () => {
    const { id } = create();
    const finish = holdRun();

    const calls = [refresh(id), refresh(id), refresh(id, true)];
    finish();
    const views = await Promise.all(calls);

    expect(runLlmWidget).toHaveBeenCalledOnce();
    expect(views.map((v) => v.content)).toEqual(['new', 'new', 'new']);

    await refresh(id, true);
    expect(runLlmWidget).toHaveBeenCalledTimes(2);
  });

  it('does not share runs between widgets', async () => {
    await Promise.all([refresh(create().id), refresh(create().id)]);

    expect(runLlmWidget).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['output', { success: true, content: 'stale' }],
    ['failure', { success: false, content: '', error: 'stale' }],
  ])('discards the %s of a run the widget was edited during', async (_n, r) => {
    const { id } = create();
    giveOutput(id);
    const finish = holdRun();
    const running = refresh(id, true);

    service.updateWidgetConfig(id, 1, { ...llm, prompt: 'Edited' });
    const edited = stored(id);
    finish(r);

    expect(await running).toMatchObject({ revision: 2, content: 'old' });
    expect(stored(id)).toEqual(edited);
  });

  it('runs an edited widget without waiting for the old run', async () => {
    const { id } = create();
    const finish = holdRun();
    const running = refresh(id);
    service.updateWidgetConfig(id, 1, { ...llm, prompt: 'Edited' });

    expect((await refresh(id)).content).toBe('new');
    expect(runLlmWidget).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: 'Edited' }),
    );

    finish({ success: true, content: 'stale' });
    expect((await running).content).toBe('new');
  });

  it('discards the output of a run the widget was replaced by import during', async () => {
    const { id } = create();
    const finish = holdRun();
    const running = refresh(id);

    service.importWidgets([{ ...llm, id, content: 'imported' }]);
    finish({ success: true, content: 'stale' });

    expect(await running).toMatchObject({
      content: 'imported',
      expiresAt: null,
    });
  });

  it('discards the output of a run the widget was deleted and re-imported during', async () => {
    const { id } = create();
    const finish = holdRun();
    const running = refresh(id);

    service.deleteWidget(id);
    service.importWidgets([{ ...llm, id, content: 'imported' }]);
    finish({ success: true, content: 'stale' });

    expect(await running).toMatchObject({
      content: 'imported',
      expiresAt: null,
    });
  });

  it('does not bring back a widget deleted during its run', async () => {
    const { id } = create();
    const finish = holdRun();
    const running = refresh(id);

    service.deleteWidget(id);
    finish();

    await expect(running).rejects.toEqual(status(404));
    expect(service.listWidgets()).toEqual([]);
  });

  it.each([
    [
      'is reported',
      () =>
        runLlmWidget.mockResolvedValue({
          success: false,
          content: 'diagnostics',
          error: 'boom',
        }),
    ],
    ['throws', () => runLlmWidget.mockRejectedValue(new Error('boom'))],
  ])('keeps old output and expiry when a failure %s', async (_name, fail) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { id } = create();
    giveOutput(id);
    const before = stored(id);
    fail();

    expect((await refresh(id, true)).error).toBe('boom');
    expect(stored(id)).toEqual({ ...before, lastError: 'boom' });
  });

  it('clears the error on success', async () => {
    const { id } = create();
    runLlmWidget.mockResolvedValueOnce({
      success: false,
      content: '',
      error: 'boom',
    });
    expect((await refresh(id)).error).toBe('boom');

    expect(await refresh(id)).toMatchObject({ content: 'new', error: null });
  });

  it('runs again after all output is expired', async () => {
    const { id } = create();
    giveOutput(id);

    service.expireWidgets();

    expect(stored(id)).toMatchObject({ content: 'old', expiresAt: null });
    expect((await refresh(id)).content).toBe('new');
  });

  it('reports an unknown id as not found', async () => {
    await expect(refresh('gone')).rejects.toEqual(status(404));
  });
});
