'use client';

import { useMemo } from 'react';
import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError, apiFetch } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';
import {
  openLayout,
  surfaceLayout,
  type DashboardSurface,
} from '@/lib/dashboard/placement';
import { widgetLocation } from '@/lib/dashboard/widgetLocation';
import type {
  WidgetConfig,
  WidgetLayout,
  WidgetView,
} from '@/lib/types/widget';
import { resolveWidgetTheme } from '@/lib/widgets/widgetTheme';

const BASE = '/api/dashboard/widgets';
const widgetUrl = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

type UpdateList = (list: WidgetView[]) => WidgetView[];

/**
 * An edit shown at once: `apply` is laid over the list until `send` settles.
 * `send` may resolve to what the server really did, stored instead of `apply`.
 */
interface WidgetChange {
  apply: UpdateList;
  send: () => Promise<UpdateList | void>;
  failure: string;
}

const expireAll: WidgetChange = {
  apply: (list) => list.map((w) => ({ ...w, expiresAt: null })),
  send: () => apiFetch(`${BASE}/expire`, { method: 'POST' }),
  failure: 'Failed to update widgets for the new theme',
};

const pendingChanges = {
  mutationKey: qk.widgetChanges,
  status: 'pending',
} as const;

const applyChanges = (list: WidgetView[], changes: WidgetChange[]) =>
  changes.reduce((current, change) => change.apply(current), list);

interface WidgetRefresh {
  widget: WidgetView;
  force: boolean;
}

/** Updates the cached list, restarting a refetch whose answer may predate it. */
async function writeWidgets(qc: QueryClient, update: UpdateList) {
  const filter = { queryKey: qk.widgets };
  const refetch = qc.isFetching(filter) > 0 || !qc.getQueryData(qk.widgets);
  await qc.cancelQueries(filter);
  qc.setQueryData<WidgetView[]>(qk.widgets, (list) => list && update(list));
  if (refetch) void qc.invalidateQueries(filter);
}

const patchWidget =
  (
    id: string,
    patch: (widget: WidgetView) => Partial<WidgetView>,
  ): UpdateList =>
  (list) =>
    list.map((w) => (w.id === id ? ({ ...w, ...patch(w) } as WidgetView) : w));

export function useWidgets() {
  const query = useQuery({
    queryKey: qk.widgets,
    queryFn: () =>
      apiFetch<{ widgets: WidgetView[] }>(BASE).then((r) => r.widgets),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const changes = useMutationState({
    filters: pendingChanges,
    select: (m) => m.state.variables as WidgetChange,
  });
  const refreshing = useMutationState({
    filters: { mutationKey: qk.widgetRefreshes, status: 'pending' },
    select: (m) => (m.state.variables as WidgetRefresh).widget.id,
  });
  const widgets = useMemo(
    () =>
      applyChanges(query.data ?? [], changes).map((w) => ({
        ...w,
        isLoading: refreshing.includes(w.id),
      })),
    [query.data, changes, refreshing],
  );
  return { ...query, widgets };
}

/** Layout, placement, delete and expiry: optimistic, and sent in order. */
export function useWidgetChanges() {
  const qc = useQueryClient();
  const { mutate } = useMutation({
    mutationKey: qk.widgetChanges,
    scope: { id: 'widget-changes' },
    mutationFn: (change: WidgetChange) => change.send(),
    onSuccess: (result, change) => writeWidgets(qc, result ?? change.apply),
    onError: (_, change) => {
      toast.error(change.failure);
      void qc.invalidateQueries({ queryKey: qk.widgets });
    },
  });

  return useMemo(
    () => ({
      deleteWidget: (id: string) =>
        mutate({
          apply: (list) => list.filter((w) => w.id !== id),
          send: () => apiFetch(widgetUrl(id), { method: 'DELETE' }),
          failure: 'Failed to delete widget',
        }),

      setPlacement: (
        id: string,
        placement: { showOnHome?: boolean; showOnDashboard?: boolean },
      ) =>
        mutate({
          apply: (list) =>
            patchWidget(id, (w) => ({
              ...placement,
              homeLayout:
                w.homeLayout ??
                (placement.showOnHome
                  ? openLayout(
                      list.filter((other) => other.id !== id),
                      'home',
                    )
                  : undefined),
            }))(list),
          send: async () => {
            const { widget } = await apiFetch<{ widget: WidgetView }>(
              widgetUrl(id),
              json('PATCH', placement),
            );
            return patchWidget(id, () => ({
              ...placement,
              homeLayout: widget.homeLayout,
            }));
          },
          failure: 'Failed to change where the widget is shown',
        }),

      updateLayouts: (
        surface: DashboardSurface,
        layouts: Array<WidgetLayout & { id: string }>,
      ) =>
        mutate({
          apply: (list) =>
            list.map((w) => {
              const moved = layouts.find((l) => l.id === w.id);
              if (!moved) return w;
              const { id: _, ...layout } = moved;
              layout.static ??= surfaceLayout(w, surface).static;
              return {
                ...w,
                [surface === 'home' ? 'homeLayout' : 'layout']: layout,
              };
            }),
          send: () =>
            apiFetch(`${BASE}/layouts`, json('PUT', { surface, layouts })),
          failure: 'Failed to save widget layout',
        }),

      expireWidgets: () => {
        // Dragging a color picker changes the theme many times a second. An
        // expiry still waiting its turn covers this change too.
        const pending = qc.getMutationCache().findAll(pendingChanges);
        if (
          pending.some(
            (m) => m.state.isPaused && m.state.variables === expireAll,
          )
        ) {
          return;
        }
        const list = qc.getQueryData<WidgetView[]>(qk.widgets);
        const isExpired =
          list &&
          applyChanges(
            list,
            pending.map((m) => m.state.variables as WidgetChange),
          ).every((w) => !w.expiresAt);
        if (isExpired && !qc.isMutating({ mutationKey: qk.widgetRefreshes })) {
          return;
        }
        mutate(expireAll);
      },
    }),
    [mutate, qc],
  );
}

export function useCreateWidget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { config: WidgetConfig; surface: DashboardSurface }) =>
      apiFetch<{ widget: WidgetView }>(BASE, json('POST', data)).then(
        (r) => r.widget,
      ),
    onSuccess: (widget) =>
      writeWidgets(qc, (list) => [
        ...list.filter((w) => w.id !== widget.id),
        widget,
      ]),
  });
}

/** Replaces a widget's config; refused if it moved past `revision`. */
export function useUpdateWidget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...data
    }: {
      id: string;
      revision: number;
      config: WidgetConfig;
    }) =>
      apiFetch<{ widget: WidgetView }>(widgetUrl(id), json('PATCH', data)).then(
        (r) => r.widget,
      ),
    onSuccess: (widget) =>
      writeWidgets(
        qc,
        patchWidget(widget.id, () => widget),
      ),
    // Not awaited: the caller's rejection would wait for the refetch.
    onError: () => void qc.invalidateQueries({ queryKey: qk.widgets }),
  });
}

export function useImportWidgets() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (widgets: unknown[]) =>
      apiFetch<{ widgets: WidgetView[] }>(BASE, json('PUT', { widgets })),
    onSuccess: ({ widgets }) => writeWidgets(qc, () => widgets),
  });
}

export function useRefreshWidget() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: qk.widgetRefreshes,
    mutationFn: async ({ widget, force }: WidgetRefresh) => {
      const location = await widgetLocation(widget);
      const result = await apiFetch<{ widget: WidgetView }>(
        `${widgetUrl(widget.id)}/refresh`,
        json('POST', { force, theme: resolveWidgetTheme(), location }),
      );
      return result.widget;
    },
    onSuccess: (fresh) => {
      const cached = qc
        .getQueryData<WidgetView[]>(qk.widgets)
        ?.find((w) => w.id === fresh.id);
      // Edited since the list was loaded or the run finished.
      if (cached?.revision !== fresh.revision) {
        void qc.invalidateQueries({ queryKey: qk.widgets });
        return;
      }
      // Only the output: a move or placement may have been made meanwhile.
      const { content, charts, error, lastUpdated, expiresAt } = fresh;
      return writeWidgets(
        qc,
        patchWidget(fresh.id, () => ({
          content,
          charts,
          error,
          lastUpdated,
          expiresAt,
        })),
      );
    },
    onError: (error, { widget }) => {
      if (error instanceof ApiError && error.status === 404) {
        void qc.invalidateQueries({ queryKey: qk.widgets });
        return;
      }
      return writeWidgets(
        qc,
        patchWidget(widget.id, () => ({
          error:
            error instanceof ApiError
              ? error.message
              : 'Network error: Failed to refresh widget',
        })),
      );
    },
  });
}
