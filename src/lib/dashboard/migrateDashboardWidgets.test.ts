import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq, sql } from 'drizzle-orm';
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

const WIDGETS_KEY = 'yaawc_dashboard_widgets';
const BACKUP_KEY = 'yaawc_dashboard_widgets.bak';
const CACHE_KEY = 'yaawc_dashboard_cache';
const LAYOUTS_KEY = 'yaawc_dashboard_layouts';

const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
let migrateDashboardWidgets: () => void;

beforeAll(async () => {
  vi.doMock('@/lib/db', () => ({ default: testDb, sqlite }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  ({ migrateDashboardWidgets } = await import('./migrateDashboardWidgets'));
});

afterAll(() => {
  sqlite.close();
  vi.doUnmock('@/lib/db');
});

beforeEach(() => {
  testDb.delete(schema.widgets).run();
  testDb.delete(schema.appSettings).run();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const save = (key: string, value: unknown) =>
  testDb
    .insert(schema.appSettings)
    .values({
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    })
    .run();
const setting = (key: string) =>
  testDb
    .select()
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, key))
    .get()?.value;
const rows = () =>
  testDb
    .select()
    .from(schema.widgets)
    .orderBy(sql`rowid`)
    .all();

const layout = { x: 6, y: 8, w: 4, h: 5 };
const llm = (id: string, extra: object = {}) => ({
  id,
  widgetType: 'llm',
  title: `Widget ${id}`,
  sources: [{ url: 'https://example.com', type: 'Web Page' }],
  prompt: 'Summarize',
  provider: 'test',
  model: 'test-model',
  refreshFrequency: 30,
  refreshUnit: 'minutes',
  layout,
  showOnHome: false,
  showOnDashboard: true,
  isLoading: false,
  lastUpdated: null,
  content: null,
  error: null,
  ...extra,
});
const code = (id: string) => ({
  id,
  widgetType: 'code',
  title: `Widget ${id}`,
  sources: [],
  code: 'render()',
  refreshFrequency: 1,
  refreshUnit: 'hours',
  layout,
});
const chart = {
  type: 'bar',
  data: [{ day: 'Mon', count: 3 }],
  series: [{ key: 'count' }],
  xKey: 'day',
};

describe('migrateDashboardWidgets', () => {
  it('moves widgets in order with their ids, config and placement', () => {
    const homeLayout = { x: 0, y: 2, w: 6, h: 4 };
    save(WIDGETS_KEY, [
      llm('z', { showOnHome: true, showOnDashboard: false, homeLayout }),
      code('a'),
      llm('m'),
    ]);

    migrateDashboardWidgets();

    expect(rows().map((r) => r.id)).toEqual(['z', 'a', 'm']);
    expect(rows()[0]).toMatchObject({
      revision: 1,
      showOnHome: true,
      showOnDashboard: false,
      layout,
      homeLayout,
    });
    expect(rows()[0].config).toEqual({
      widgetType: 'llm',
      title: 'Widget z',
      sources: [{ url: 'https://example.com', type: 'Web Page' }],
      prompt: 'Summarize',
      provider: 'test',
      model: 'test-model',
      refreshFrequency: 30,
      refreshUnit: 'minutes',
    });
    expect(rows()[1].config).toEqual({
      widgetType: 'code',
      title: 'Widget a',
      sources: [],
      code: 'render()',
      refreshFrequency: 1,
      refreshUnit: 'hours',
    });
  });

  it('merges cached output over the output saved with the widget', () => {
    save(WIDGETS_KEY, [
      llm('cached', { content: 'older' }),
      llm('uncached', {
        content: 'own output',
        lastUpdated: '2026-01-01T10:00:00.000Z',
      }),
    ]);
    save(CACHE_KEY, {
      cached: {
        content: 'newer',
        charts: { c1: chart },
        lastFetched: '2026-01-02T10:00:00.000Z',
        expiresAt: '2026-01-02T10:30:00.000Z',
      },
      deleted: { content: 'orphan' },
    });

    migrateDashboardWidgets();

    const [cached, uncached] = rows();
    expect(rows()).toHaveLength(2);
    expect(cached).toMatchObject({
      content: 'newer',
      charts: { c1: chart },
      lastUpdatedAt: new Date('2026-01-02T10:00:00.000Z'),
      expiresAt: new Date('2026-01-02T10:30:00.000Z'),
    });
    expect(uncached).toMatchObject({
      content: 'own output',
      lastUpdatedAt: new Date('2026-01-01T10:00:00.000Z'),
      expiresAt: null,
    });
  });

  it.each([
    ['malformed cache', '{oops'],
    ['non-object cache', []],
    ['invalid cache entry', { a: { content: 42 } }],
  ])('keeps the widget and its own output with a %s', (_name, cache) => {
    save(WIDGETS_KEY, [llm('a', { content: 'own output' })]);
    save(CACHE_KEY, cache);

    migrateDashboardWidgets();

    expect(rows()).toMatchObject([{ id: 'a', content: 'own output' }]);
  });

  it('leaves the original value in a backup row and removes the old rows', () => {
    const saved = JSON.stringify([llm('a')]);
    save(WIDGETS_KEY, saved);
    save(CACHE_KEY, {});
    save(LAYOUTS_KEY, {});
    save('unrelated', 'kept');

    migrateDashboardWidgets();

    expect(setting(BACKUP_KEY)).toBe(saved);
    expect(setting(WIDGETS_KEY)).toBeUndefined();
    expect(setting(CACHE_KEY)).toBeUndefined();
    expect(setting(LAYOUTS_KEY)).toBeUndefined();
    expect(setting('unrelated')).toBe('kept');
  });

  it('changes nothing on a second run', () => {
    save(WIDGETS_KEY, [llm('a'), code('b')]);
    migrateDashboardWidgets();
    testDb
      .update(schema.widgets)
      .set({ content: 'refreshed since', revision: 4 })
      .where(eq(schema.widgets.id, 'a'))
      .run();
    const before = rows();
    const backup = setting(BACKUP_KEY);

    migrateDashboardWidgets();

    expect(rows()).toEqual(before);
    expect(setting(BACKUP_KEY)).toBe(backup);
  });

  it('does not bring back widgets the user deleted, even if an old client re-saves them', () => {
    save(WIDGETS_KEY, [llm('a'), code('b')]);
    migrateDashboardWidgets();
    testDb.delete(schema.widgets).run();

    migrateDashboardWidgets();
    expect(rows()).toEqual([]);

    save(WIDGETS_KEY, [llm('a')]);
    migrateDashboardWidgets();
    expect(rows()).toEqual([]);
  });

  it.each([
    ['malformed JSON', '[{"id":"a"'],
    ['JSON that is not a list', '{"a":1}'],
  ])('leaves the row in place for %s', (_name, saved) => {
    save(WIDGETS_KEY, saved);

    expect(() => migrateDashboardWidgets()).not.toThrow();

    expect(setting(WIDGETS_KEY)).toBe(saved);
    expect(setting(BACKUP_KEY)).toBeUndefined();
    expect(rows()).toEqual([]);
  });

  it('does not lose the other widgets to a bad entry', () => {
    const { prompt: _prompt, ...noPrompt } = llm('bad');
    save(WIDGETS_KEY, [llm('a'), null, 'junk', noPrompt, code('b')]);

    migrateDashboardWidgets();

    expect(rows().map((r) => r.id)).toEqual(['a', 'b']);
    expect(setting(BACKUP_KEY)).toContain('"bad"');
  });

  it('keeps the first of two widgets with the same id', () => {
    save(WIDGETS_KEY, [llm('a'), code('a'), llm('b')]);

    migrateDashboardWidgets();

    expect(rows().map((r) => [r.id, r.config.widgetType])).toEqual([
      ['a', 'llm'],
      ['b', 'llm'],
    ]);
  });

  it('backfills entries saved before types, layouts and home placement', () => {
    const legacy = (id?: string) => {
      const {
        widgetType: _type,
        layout: _layout,
        showOnHome: _home,
        showOnDashboard: _dashboard,
        id: _id,
        ...rest
      } = llm('');
      return { ...rest, ...(id && { id }) };
    };
    save(WIDGETS_KEY, [legacy('a'), legacy('b'), legacy()]);

    migrateDashboardWidgets();

    const migrated = rows();
    expect(migrated.map((r) => r.layout)).toEqual([
      { x: 0, y: 0, w: 6, h: 4 },
      { x: 6, y: 0, w: 6, h: 4 },
      { x: 0, y: 4, w: 6, h: 4 },
    ]);
    for (const row of migrated) {
      expect(row.id).toBeTruthy();
      expect(row.config.widgetType).toBe('llm');
      expect(row.showOnHome).toBe(false);
      expect(row.showOnDashboard).toBe(true);
      expect(row.homeLayout).toBeNull();
    }
  });

  it('does nothing on an install that never had widgets', () => {
    save('unrelated', 'kept');

    migrateDashboardWidgets();

    expect(rows()).toEqual([]);
    expect(testDb.select().from(schema.appSettings).all()).toHaveLength(1);
  });
});
