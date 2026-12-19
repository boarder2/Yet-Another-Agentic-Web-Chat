// Menu actions waiting for the sidebar shell of their window.
import type { StartMessage } from './menus.ts';

export type QueuedAction = { tabId: number; windowId: number } & (
  { start: StartMessage } | { error: string }
);

/** Remove and return a window's queued actions. */
export async function takeQueued(windowId: number): Promise<QueuedAction[]> {
  const { queue = [] } = (await browser.storage.session.get('queue')) as {
    queue?: QueuedAction[];
  };
  await browser.storage.session.set({
    queue: queue.filter((a) => a.windowId !== windowId),
  });
  return queue.filter((a) => a.windowId === windowId);
}

export async function enqueue(action: QueuedAction) {
  const { queue = [] } = (await browser.storage.session.get('queue')) as {
    queue?: QueuedAction[];
  };
  await browser.storage.session.set({ queue: [...queue, action] });
  // Wakes an open sidebar; a closed one pulls when it loads.
  void browser.runtime.sendMessage({ kind: 'queued' }).catch(() => {});
}
