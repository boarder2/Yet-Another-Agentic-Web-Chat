/**
 * The notification inbox record shape, shared by the server store
 * (`store.ts`), the API route, and the client UI. Isomorphic: no DB or
 * client-only imports.
 */

/** What produced the notification. Drives the row icon and navigation. */
export type NotificationKind =
  'run_finished' | 'approval_needed' | 'monitor_update';

/**
 * One inbox row. Mirrors the `notifications` table row exactly (the schema
 * types `kind` with `NotificationKind`), so stored rows are records as-is.
 */
export interface NotificationRecord {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  /**
   * Chat to open; a monitor update points at the monitor's main chat. Null
   * when the notification has no chat target (e.g. a scheduled run that
   * failed before its chat existed) — clicks fall back to /automations.
   */
  chatId: string | null;
  monitorId: string | null;
  /** Correlation id — for `approval_needed`, the approval request id. */
  refId: string | null;
  /** Epoch milliseconds. */
  createdAt: number;
  read: boolean;
}

/** A record before the store assigns id/createdAt/read and trims text. */
export interface NotificationInput {
  kind: NotificationKind;
  title: string;
  body: string;
  chatId?: string | null;
  monitorId?: string | null;
  refId?: string | null;
}
