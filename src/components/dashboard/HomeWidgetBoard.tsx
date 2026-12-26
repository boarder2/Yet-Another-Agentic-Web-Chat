'use client';

import { useMemo } from 'react';
import WidgetDisplay from '@/components/dashboard/WidgetDisplay';
import WidgetGrid from '@/components/dashboard/WidgetGrid';
import type { WidgetBoard } from '@/lib/hooks/useWidgetBoard';

/**
 * The home-page widget grid (same responsive grid as the dashboard).
 * Presentational — the `board` (state + handlers) is owned by the parent so the
 * underlying `useDashboard` mounts once. Management controls live in the
 * separate <HomeWidgetToolbar />; the modal trio in <WidgetModals />.
 */
const HomeWidgetBoard = ({ board }: { board: WidgetBoard }) => {
  const {
    surfaceWidgets,
    isEditMode,
    handleEditWidget,
    handleConvertWidget,
    handleDelete,
    handleRefresh,
    handleTogglePlacement,
    persistLayout,
    getLayouts,
  } = board;

  const gridChildren = useMemo(() => {
    return surfaceWidgets.map((widget) => (
      <div key={widget.id}>
        <WidgetDisplay
          widget={widget}
          onEdit={handleEditWidget}
          onDelete={handleDelete}
          onRefresh={handleRefresh}
          onConvert={handleConvertWidget}
          onTogglePlacement={handleTogglePlacement}
          isEditMode={isEditMode}
        />
      </div>
    ));
  }, [
    surfaceWidgets,
    handleEditWidget,
    handleDelete,
    handleRefresh,
    handleConvertWidget,
    handleTogglePlacement,
    isEditMode,
  ]);

  return (
    <WidgetGrid
      layouts={getLayouts()}
      isEditMode={isEditMode}
      onLayoutEdited={persistLayout}
    >
      {gridChildren}
    </WidgetGrid>
  );
};

export default HomeWidgetBoard;
