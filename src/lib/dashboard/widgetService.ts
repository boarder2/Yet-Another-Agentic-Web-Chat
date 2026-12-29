import { and, eq, sql } from 'drizzle-orm';
import db from '@/lib/db';
import { widgets } from '@/lib/db/schema';
import { badRequest, conflict, notFound } from '@/lib/api/route';
import type { RunClock } from '@/lib/clock';
import type { WidgetProcessResponse } from '@/lib/types/api';
import type { WidgetLayout, WidgetTheme, WidgetView } from '@/lib/types/widget';
import { runCodeWidget, type CodeWidgetResult } from './codeWidgetRunner';
import { runLlmWidget } from './llmWidgetRunner';
import { openLayout, surfaceLayout, type DashboardSurface } from './placement';
import {
  importedWidgetRow,
  type ImportedWidget,
  type NewWidget,
  type StoredWidgetConfig,
} from './widgetSchema';

type WidgetRow = typeof widgets.$inferSelect;

function toView(row: WidgetRow): WidgetView {
  return {
    ...row.config,
    id: row.id,
    revision: row.revision,
    showOnHome: row.showOnHome,
    showOnDashboard: row.showOnDashboard,
    layout: row.layout,
    homeLayout: row.homeLayout ?? undefined,
    content: row.content,
    charts: row.charts ?? undefined,
    error: row.lastError,
    lastUpdated: row.lastUpdatedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

function getRow(id: string): WidgetRow {
  const row = db.select().from(widgets).where(eq(widgets.id, id)).get();
  if (!row) throw notFound('Widget not found');
  return row;
}

export function listWidgets(): WidgetView[] {
  return db
    .select()
    .from(widgets)
    .orderBy(sql`${widgets}.rowid`)
    .all()
    .map(toView);
}

export function createWidget(
  input: NewWidget,
  surface: DashboardSurface,
): WidgetView {
  const { showOnHome, showOnDashboard, layout, homeLayout, ...config } = input;
  return db.transaction((tx) => {
    const slot = openLayout(listWidgets(), surface);
    const row = tx
      .insert(widgets)
      .values({
        id: crypto.randomUUID(),
        config,
        showOnHome: surface === 'home' || (showOnHome ?? false),
        showOnDashboard: surface === 'dashboard' || (showOnDashboard ?? false),
        layout: layout ?? slot,
        homeLayout: homeLayout ?? (surface === 'home' ? slot : null),
      })
      .returning()
      .get();
    return toView(row);
  });
}

/** Replaces every widget with an exported list, in its order. */
export function importWidgets(entries: ImportedWidget[]): WidgetView[] {
  const rows = entries.map(importedWidgetRow);
  if (new Set(rows.map((r) => r.id)).size !== rows.length)
    throw badRequest('Two widgets have the same id.');

  db.transaction((tx) => {
    // A kept id moves past its old revision, so an open editor of the replaced
    // widget can't write to the imported one.
    const revisions = new Map(
      tx
        .delete(widgets)
        .returning({ id: widgets.id, revision: widgets.revision })
        .all()
        .map((r) => [r.id, r.revision]),
    );
    for (const row of rows) {
      tx.insert(widgets)
        .values({ ...row, revision: (revisions.get(row.id) ?? 0) + 1 })
        .run();
    }
  });
  inFlight.clear();
  return listWidgets();
}

export function updateWidgetConfig(
  id: string,
  revision: number,
  config: StoredWidgetConfig,
): WidgetView {
  const row = db
    .update(widgets)
    .set({ config, revision: revision + 1, expiresAt: null })
    .where(and(eq(widgets.id, id), eq(widgets.revision, revision)))
    .returning()
    .get();
  if (row) return toView(row);
  getRow(id);
  throw conflict(
    'This widget was changed elsewhere. Copy your draft, then close and reopen the editor to edit the current version.',
  );
}

export function setWidgetPlacement(
  id: string,
  patch: { showOnHome?: boolean; showOnDashboard?: boolean },
): WidgetView {
  return db.transaction((tx) => {
    const seedHome = patch.showOnHome && !getRow(id).homeLayout;
    const row = tx
      .update(widgets)
      .set({
        ...patch,
        ...(seedHome && {
          homeLayout: openLayout(
            listWidgets().filter((w) => w.id !== id),
            'home',
          ),
        }),
      })
      .where(eq(widgets.id, id))
      .returning()
      .get();
    if (!row) throw notFound('Widget not found');
    return toView(row);
  });
}

export function deleteWidget(id: string): void {
  const { changes } = db.delete(widgets).where(eq(widgets.id, id)).run();
  if (changes === 0) throw notFound('Widget not found');
  for (const [key, refresh] of inFlight)
    if (refresh.widgetId === id) inFlight.delete(key);
}

/** Moves the named widgets on one surface; ids that no longer exist are ignored. */
export function updateWidgetLayouts(
  surface: DashboardSurface,
  layouts: Array<WidgetLayout & { id: string }>,
): void {
  db.transaction((tx) => {
    const current = new Map(listWidgets().map((w) => [w.id, w]));
    for (const { id, ...layout } of layouts) {
      const widget = current.get(id);
      if (!widget) continue;
      const next = {
        ...layout,
        static: layout.static ?? surfaceLayout(widget, surface).static,
      };
      tx.update(widgets)
        .set(surface === 'home' ? { homeLayout: next } : { layout: next })
        .where(eq(widgets.id, id))
        .run();
    }
  });
}

interface RefreshOptions {
  force?: boolean;
  theme?: WidgetTheme;
  location?: string;
  clock: RunClock;
}

interface InFlightRefresh {
  widgetId: string;
  done: Promise<void>;
  /** All output expired while this ran, so its result is stored already expired. */
  expired: boolean;
}

// On globalThis so every route bundle and dev reload shares one map. A run no
// longer in it (its widget was deleted or replaced) must not store its output.
const g = globalThis as typeof globalThis & {
  __widgetRefreshes?: Map<string, InFlightRefresh>;
};
const inFlight = (g.__widgetRefreshes ??= new Map());

/** Expires every widget's output, e.g. because the theme it was styled for changed. */
export function expireWidgets(): void {
  db.update(widgets).set({ expiresAt: null }).run();
  for (const refresh of inFlight.values()) refresh.expired = true;
}

type RunResult = WidgetProcessResponse | CodeWidgetResult;

async function runWidget(
  config: StoredWidgetConfig,
  { theme, location, clock }: RefreshOptions,
): Promise<RunResult> {
  try {
    return config.widgetType === 'code'
      ? await runCodeWidget({ ...config, theme, location })
      : await runLlmWidget({ ...config, theme, location, clock });
  } catch (error) {
    console.error('Widget refresh failed:', error);
    return {
      success: false,
      content: '',
      error: error instanceof Error ? error.message : undefined,
    };
  }
}

function storeResult(row: WidgetRow, result: RunResult, expired: boolean) {
  const { refreshFrequency, refreshUnit } = row.config;
  const interval =
    refreshFrequency * (refreshUnit === 'hours' ? 3_600_000 : 60_000);
  const now = new Date();
  db.update(widgets)
    .set(
      result.success
        ? {
            content: result.content,
            charts: 'charts' in result ? result.charts : null,
            lastError: null,
            lastUpdatedAt: now,
            expiresAt: expired ? null : new Date(now.getTime() + interval),
          }
        : { lastError: result.error || 'Failed to refresh widget' },
    )
    // An edit or delete during the run makes its output obsolete.
    .where(and(eq(widgets.id, row.id), eq(widgets.revision, row.revision)))
    .run();
}

function startRefresh(row: WidgetRow, options: RefreshOptions) {
  const key = JSON.stringify([row.id, row.revision]);
  const running = inFlight.get(key);
  if (running) return running;

  const refresh: InFlightRefresh = {
    widgetId: row.id,
    done: Promise.resolve(),
    expired: false,
  };
  const isCurrent = () => inFlight.get(key) === refresh;
  refresh.done = runWidget(row.config, options)
    .then((result) => {
      if (isCurrent()) storeResult(row, result, refresh.expired);
    })
    .finally(() => {
      if (isCurrent()) inFlight.delete(key);
    });
  inFlight.set(key, refresh);
  return refresh;
}

/** Runs the widget unless its output is still fresh; a failed run is reported in `error`. */
export async function refreshWidget(
  id: string,
  options: RefreshOptions,
): Promise<WidgetView> {
  const row = getRow(id);
  const fresh = row.expiresAt !== null && row.expiresAt > new Date();
  if (fresh && !options.force) return toView(row);
  await startRefresh(row, options).done;
  return toView(getRow(id));
}
