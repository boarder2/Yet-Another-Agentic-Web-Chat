// Registers the context menus and hands their actions to the sidebar shell,
// which may not be open yet: actions queue in storage.session until it pulls.
// New-tab summaries skip the sidebar and open a detached YAAWC tab.
import { captureTab } from './capture.ts';
import {
  MENU_ITEMS,
  captureFor,
  detachedUrl,
  isDetached,
  startFor,
  type DetachedId,
  type MenuId,
  type SidebarId,
} from './menus.ts';
import { decideExplicitCapture } from './policy.ts';
import { enqueue, takeQueued } from './queue.ts';
import { loadSettings } from './settings.ts';

browser.runtime.onInstalled.addListener(() => {
  void browser.menus.removeAll().then(() => {
    for (const item of MENU_ITEMS) browser.menus.create(item);
  });
});

async function handleMenu(
  id: SidebarId,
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

async function openDetached(
  id: DetachedId,
  info: browser.menus.OnClickData,
  tab: browser.Tab,
) {
  const { baseUrl } = await loadSettings();
  if (!baseUrl) return browser.runtime.openOptionsPage();
  const url = detachedUrl(
    id,
    { linkUrl: info.linkUrl, pageUrl: info.pageUrl ?? tab.url },
    baseUrl,
    tab.incognito,
  );
  // The opener only places the tab beside its page; nothing links them.
  if (url) {
    await browser.tabs.create({
      url,
      windowId: tab.windowId,
      openerTabId: tab.id,
    });
  }
}

browser.menus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const id = info.menuItemId as MenuId;
  if (isDetached(id)) return void openDetached(id, info, tab);
  // Must run synchronously inside the click's user gesture.
  void browser.sidebarAction.open();
  void handleMenu(id, info.linkUrl, tab);
});

browser.runtime.onMessage.addListener((message) => {
  const m = message as { kind?: string; windowId?: number };
  if (m.kind === 'takeQueued' && typeof m.windowId === 'number') {
    return takeQueued(m.windowId);
  }
});
