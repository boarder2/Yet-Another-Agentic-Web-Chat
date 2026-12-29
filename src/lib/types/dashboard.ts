// Dashboard configuration types
import { LayoutItem } from 'react-grid-layout';

export interface DashboardSettings {
  parallelLoading: boolean;
  autoRefresh: boolean;
  theme: 'auto' | 'light' | 'dark';
  // Home only: when true, the widget board is pushed below the fold so only
  // its top edge peeks above the bottom of the screen (defaults to false).
  homeWidgetsPeek?: boolean;
}

/** An exported dashboard. The server validates the widgets of an import. */
export interface DashboardConfig {
  widgets: unknown[];
  settings: DashboardSettings;
  lastExport?: Date;
  version: string;
}

// Layout configuration for responsive grid (compatible with react-grid-layout)
export interface DashboardLayouts {
  lg: LayoutItem[];
  md: LayoutItem[];
  sm: LayoutItem[];
  xs: LayoutItem[];
  xxs: LayoutItem[];
  [key: string]: LayoutItem[]; // Index signature for react-grid-layout compatibility
}
