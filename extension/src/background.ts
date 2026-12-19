// Registers the context menus and hands their actions to the sidebar shell,
// which may not be open yet: actions queue in storage.session until it pulls.
import { captureTab } from './capture.ts';
import { MENU_ITEMS, captureFor, startFor, type MenuId } from './menus.ts';
import { decideExplicitCapture } from './policy.ts';
import { enqueue, takeQueued } from './queue.ts';

browser.runtime.onInstalled.addListener(() => {
  void browser.menus.removeAll().then(() => {
    for (const item of MENU_ITEMS) browser.menus.create(item);
  });
});

async function handleMenu(
  id: MenuId,
  linkUrl: string | undefined,
  tab: browser.Tab,
) {
  const target = { tabId: tab.id!, windowId: tab.windowId };
  try {
    const mode = captureFor(id);
    let capture;
    if (mode) {
      const decision = decideExplicitCapture(tab.url ?? '');
      if (decision.action === 'deny') throw new Error(decision.reason);
      capture = await captureTab(target.tabId, mode);
    }
    const start = startFor(id, { linkUrl }, capture);
    if (start) await enqueue({ ...target, start });
  } catch (err) {
    await enqueue({
      ...target,
      error: err instanceof Error ? err.message : 'The action failed.',
    });
  }
}

browser.menus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  // Must run synchronously inside the click's user gesture.
  void browser.sidebarAction.open();
  void handleMenu(info.menuItemId as MenuId, info.linkUrl, tab);
});

browser.runtime.onMessage.addListener((message) => {
  const m = message as { kind?: string; windowId?: number };
  if (m.kind === 'takeQueued' && typeof m.windowId === 'number') {
    return takeQueued(m.windowId);
  }
});
