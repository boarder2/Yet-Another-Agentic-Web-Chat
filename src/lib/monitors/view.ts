/** Pure helpers shaping monitors for the Monitors list. */

export interface ChatRunState {
  lastRunViewed: number | null;
  lastRunStatus: string | null;
  activeRunMessageId: string | null;
}

/** A finished run the user has not seen, as History's unread badge reads it. */
export function isChatUnread(chat: ChatRunState): boolean {
  return (
    !chat.activeRunMessageId &&
    chat.lastRunViewed === 0 &&
    chat.lastRunStatus != null
  );
}

interface Sortable {
  unread: boolean;
  lastUpdateAt: Date | null;
  createdAt: Date;
}

/** Unread first, then the most recent update (or creation) first. */
export function compareMonitors(a: Sortable, b: Sortable): number {
  if (a.unread !== b.unread) return a.unread ? -1 : 1;
  const activity = (m: Sortable) => (m.lastUpdateAt ?? m.createdAt).getTime();
  return activity(b) - activity(a);
}
