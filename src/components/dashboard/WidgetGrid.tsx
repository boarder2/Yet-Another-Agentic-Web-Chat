'use client';

import type { ReactNode } from 'react';
import {
  Responsive,
  useContainerWidth,
  verticalCompactor,
  type Layout,
} from 'react-grid-layout';
import { DASHBOARD_CONSTRAINTS } from '@/lib/constants/dashboard';
import type { DashboardLayouts } from '@/lib/types/dashboard';

/** The responsive grid behind the dashboard and home boards. */
const WidgetGrid = ({
  layouts,
  isEditMode,
  onLayoutEdited,
  children,
}: {
  layouts: DashboardLayouts;
  isEditMode: boolean;
  onLayoutEdited: (layout: Layout) => void;
  children: ReactNode;
}) => {
  const { width, containerRef } = useContainerWidth();

  return (
    <Responsive
      innerRef={containerRef}
      width={width}
      className="layout"
      layouts={layouts}
      breakpoints={DASHBOARD_CONSTRAINTS.GRID_BREAKPOINTS}
      cols={DASHBOARD_CONSTRAINTS.GRID_COLUMNS}
      rowHeight={DASHBOARD_CONSTRAINTS.GRID_ROW_HEIGHT}
      margin={DASHBOARD_CONSTRAINTS.GRID_MARGIN}
      containerPadding={DASHBOARD_CONSTRAINTS.GRID_CONTAINER_PADDING}
      onDragStop={onLayoutEdited}
      onResizeStop={onLayoutEdited}
      dragConfig={{
        enabled: isEditMode,
        handle: '.widget-drag-handle',
        threshold: 0,
      }}
      resizeConfig={{ enabled: isEditMode }}
      compactor={verticalCompactor}
    >
      {children}
    </Responsive>
  );
};

export default WidgetGrid;
