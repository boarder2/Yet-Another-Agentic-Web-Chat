import type { Widget, WidgetLayout } from '@/lib/types/widget';
import { DASHBOARD_CONSTRAINTS } from '@/lib/constants/dashboard';

// Widgets render on two independent surfaces. Layout + placement operations are
// surface-aware so a widget shown on both keeps a separate position per surface.
export type DashboardSurface = 'home' | 'dashboard';

type PlacedWidget = Pick<
  Widget,
  'showOnHome' | 'showOnDashboard' | 'layout' | 'homeLayout'
>;

// `showOnDashboard === undefined` means "show" (back-compat with widgets created
// before home placement existed). Home is strictly opt-in.
export const isOnSurface = (
  w: PlacedWidget,
  surface: DashboardSurface,
): boolean =>
  surface === 'home' ? !!w.showOnHome : w.showOnDashboard !== false;

// The per-surface position field. Home falls back to the dashboard layout when a
// home layout hasn't been seeded yet (e.g. imported widgets).
export const surfaceLayout = (
  w: PlacedWidget,
  surface: DashboardSurface,
): WidgetLayout => (surface === 'home' ? (w.homeLayout ?? w.layout) : w.layout);

// First free grid slot among the given layouts (half-width widgets, scanning
// top-to-bottom). Mirrors the original dashboard placement heuristic.
export const findOpenPosition = (
  layouts: WidgetLayout[],
): { x: number; y: number } => {
  for (let row = 0; row < 20; row++) {
    for (let col = 0; col < 12; col += 6) {
      const position = { x: col, y: row };
      const hasCollision = layouts.some(
        (l) =>
          l.x < position.x + 6 &&
          l.x + l.w > position.x &&
          l.y < position.y + 3 &&
          l.y + l.h > position.y,
      );
      if (!hasCollision) return position;
    }
  }
  const maxY = Math.max(0, ...layouts.map((l) => l.y + l.h));
  return { x: 0, y: maxY };
};

const defaultSize = {
  w: DASHBOARD_CONSTRAINTS.DEFAULT_WIDGET_WIDTH,
  h: DASHBOARD_CONSTRAINTS.DEFAULT_WIDGET_HEIGHT,
};

/** A default-sized layout in the first free slot on `surface`. */
export const openLayout = (
  widgets: PlacedWidget[],
  surface: DashboardSurface,
): WidgetLayout => ({
  ...findOpenPosition(
    widgets
      .filter((w) => isOnSurface(w, surface))
      .map((w) => surfaceLayout(w, surface)),
  ),
  ...defaultSize,
});

/** The layout backfilled for the `index`th widget of a list saved without one. */
export const legacyLayout = (index: number): WidgetLayout => ({
  x: (index % 2) * 6,
  y: Math.floor(index / 2) * 4,
  ...defaultSize,
});
