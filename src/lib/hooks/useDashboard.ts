import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Layout } from 'react-grid-layout';
import { qk } from '@/lib/api/keys';
import {
  DASHBOARD_CONSTRAINTS,
  getResponsiveConstraints,
} from '@/lib/constants/dashboard';
import {
  isOnSurface,
  surfaceLayout,
  type DashboardSurface,
} from '@/lib/dashboard/placement';
import {
  useCreateWidget,
  useImportWidgets,
  useRefreshWidget,
  useUpdateWidget,
  useWidgetChanges,
  useWidgets,
} from '@/lib/hooks/api/useWidgets';
import { useLocalStorageJSON } from '@/lib/hooks/useLocalStorage';
import { THEME_CHANGE_EVENT, readActiveTheme } from '@/lib/theme/apply';
import { themeVars } from '@/lib/theme/derive';
import type {
  DashboardConfig,
  DashboardLayouts,
  DashboardSettings,
} from '@/lib/types/dashboard';
import type { Widget, WidgetConfig, WidgetView } from '@/lib/types/widget';

export type { DashboardSurface };

const DEFAULT_SETTINGS: DashboardSettings = {
  parallelLoading: true,
  autoRefresh: false,
  theme: 'auto',
};

/** Identifies what widgets can see of the theme: its mode and colors. */
const themeKey = () => {
  const theme = readActiveTheme();
  return JSON.stringify([theme.mode, themeVars(theme)]);
};

interface UseDashboardReturn {
  // State
  widgets: Widget[];
  /** True until the first list arrives or fails to load. */
  isLoading: boolean;
  /** Why there is no list to show. */
  error: string | null;
  reload: () => void;
  settings: DashboardSettings;

  // Widget management. Create and update reject when the server refuses them.
  addWidget: (
    config: WidgetConfig,
    surface?: DashboardSurface,
  ) => Promise<void>;
  updateWidget: (
    id: string,
    revision: number,
    config: WidgetConfig,
  ) => Promise<void>;
  deleteWidget: (id: string) => void;
  refreshWidget: (id: string, forceRefresh?: boolean) => Promise<void>;
  refreshAllWidgets: (forceRefresh?: boolean) => Promise<void>;
  setWidgetPlacement: (
    id: string,
    patch: { showOnHome?: boolean; showOnDashboard?: boolean },
  ) => void;

  // Layout management. `layout` is the currently-active breakpoint's layout
  // (react-grid-layout's first onLayoutChange arg) — using it, rather than a
  // fixed breakpoint, lets edits made at any width persist.
  updateLayouts: (surface: DashboardSurface, layout: Layout) => void;
  getLayouts: (surface: DashboardSurface) => DashboardLayouts;

  // Storage management
  exportDashboard: () => Promise<string>;
  importDashboard: (configJson: string) => Promise<void>;

  // Settings
  updateSettings: (newSettings: Partial<DashboardSettings>) => void;
}

export const useDashboard = (): UseDashboardReturn => {
  const qc = useQueryClient();
  const { widgets, data, isPending, error, refetch } = useWidgets();
  const { deleteWidget, setPlacement, updateLayouts, expireWidgets } =
    useWidgetChanges();
  const { mutateAsync: create } = useCreateWidget();
  const { mutateAsync: update } = useUpdateWidget();
  const { mutateAsync: replaceAll } = useImportWidgets();
  const { mutateAsync: refresh } = useRefreshWidget();
  const [settings, setSettings] = useLocalStorageJSON(
    'yaawc_dashboard_settings',
    DEFAULT_SETTINGS,
  );

  // A failed refresh is shown on the widget, so it never rejects here.
  const runRefresh = useCallback(
    (widget: WidgetView, force: boolean) =>
      refresh({ widget, force }).then(
        () => {},
        () => {},
      ),
    [refresh],
  );

  const refreshWidget = useCallback(
    async (id: string, forceRefresh = false) => {
      const widget = qc
        .getQueryData<WidgetView[]>(qk.widgets)
        ?.find((w) => w.id === id);
      if (!widget) return;
      if (!forceRefresh) {
        const isFresh =
          widget.expiresAt !== null && new Date(widget.expiresAt) > new Date();
        const isRunning = qc.isMutating({
          mutationKey: qk.widgetRefreshes,
          predicate: (m) =>
            (m.state.variables as { widget: WidgetView }).widget.id === id,
        });
        if (isFresh || isRunning) return;
      }
      await runRefresh(widget, forceRefresh);
    },
    [qc, runRefresh],
  );

  const refreshAllWidgets = useCallback(
    async (forceRefresh = false) => {
      const idle = widgets.filter((w) => !w.isLoading);
      if (settings.parallelLoading) {
        await Promise.all(idle.map((w) => refreshWidget(w.id, forceRefresh)));
      } else {
        for (const w of idle) await refreshWidget(w.id, forceRefresh);
      }
    },
    [widgets, settings.parallelLoading, refreshWidget],
  );

  const addWidget = useCallback(
    async (config: WidgetConfig, surface: DashboardSurface = 'dashboard') => {
      void runRefresh(await create({ config, surface }), true);
    },
    [create, runRefresh],
  );

  const updateWidget = useCallback(
    async (id: string, revision: number, config: WidgetConfig) => {
      void runRefresh(await update({ id, revision, config }), true);
    },
    [update, runRefresh],
  );

  // Widgets bake the theme's colors into their output, so it is stale as soon
  // as the theme changes. They run again on the next visit rather than on every
  // swatch click. The event also fires when the same theme is applied again,
  // which any localStorage write in another tab causes.
  useEffect(() => {
    let current = themeKey();
    const onThemeChange = () => {
      const next = themeKey();
      if (next === current) return;
      current = next;
      expireWidgets();
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
  }, [expireWidgets]);

  const exportDashboard = useCallback(async (): Promise<string> => {
    if (!data) throw new Error('Widgets are not loaded');
    const dashboardConfig: DashboardConfig = {
      widgets: widgets.map(
        ({ revision: _revision, expiresAt: _expiresAt, ...widget }) => widget,
      ),
      settings,
      lastExport: new Date(),
      version: '1.0.0',
    };
    return JSON.stringify(dashboardConfig, null, 2);
  }, [data, widgets, settings]);

  const importDashboard = useCallback(
    async (configJson: string): Promise<void> => {
      const config: Partial<DashboardConfig> | null = JSON.parse(configJson);
      if (!Array.isArray(config?.widgets)) {
        throw new Error('Missing or invalid widgets array');
      }
      await replaceAll(config.widgets);
      if (config.settings) setSettings({ ...settings, ...config.settings });
    },
    [replaceAll, settings, setSettings],
  );

  const updateSettings = useCallback(
    (newSettings: Partial<DashboardSettings>) =>
      setSettings({ ...settings, ...newSettings }),
    [settings, setSettings],
  );

  const getLayouts = useCallback(
    (surface: DashboardSurface): DashboardLayouts => {
      const onSurface = widgets.filter((w) => isOnSurface(w, surface));
      const createBreakpointLayout = (
        breakpoint: keyof typeof DASHBOARD_CONSTRAINTS.GRID_COLUMNS,
      ) => {
        const constraints = getResponsiveConstraints(breakpoint);
        const maxCols = DASHBOARD_CONSTRAINTS.GRID_COLUMNS[breakpoint];

        return onSurface.map((widget) => {
          const layout = surfaceLayout(widget, surface);
          return {
            i: widget.id,
            x: layout.x,
            y: layout.y,
            w: Math.min(layout.w, maxCols), // Constrain width to available columns
            h: layout.h,
            minW: constraints.minW,
            maxW: constraints.maxW,
            minH: constraints.minH,
            maxH: constraints.maxH,
            static: layout.static,
          };
        });
      };

      return {
        lg: createBreakpointLayout('lg'),
        md: createBreakpointLayout('md'),
        sm: createBreakpointLayout('sm'),
        xs: createBreakpointLayout('xs'),
        xxs: createBreakpointLayout('xxs'),
      };
    },
    [widgets],
  );

  const saveLayouts = useCallback(
    (surface: DashboardSurface, layout: Layout) =>
      updateLayouts(
        surface,
        layout.map(({ i, x, y, w, h, static: isStatic }) => ({
          id: i,
          x,
          y,
          w,
          h,
          static: isStatic,
        })),
      ),
    [updateLayouts],
  );

  return {
    // State
    widgets,
    isLoading: isPending,
    error: data ? null : (error?.message ?? null),
    reload: refetch,
    settings,

    // Widget management
    addWidget,
    updateWidget,
    deleteWidget,
    refreshWidget,
    refreshAllWidgets,
    setWidgetPlacement: setPlacement,

    // Layout management
    updateLayouts: saveLayouts,
    getLayouts,

    // Storage management
    exportDashboard,
    importDashboard,

    // Settings
    updateSettings,
  };
};
