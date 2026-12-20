// The sidebar's tab ↔ chat map. Pure; the shell persists it in storage.session.

export interface TabChat {
  chatId: string | null;
  /** A run is live: the tab's embed must stay loaded to answer page reads. */
  live: boolean;
}

export type TabChats = Record<string, TabChat>;

const EMPTY: TabChat = { chatId: null, live: false };

export const tabChat = (map: TabChats, tabId: number): TabChat =>
  map[tabId] ?? EMPTY;

export function setChat(
  map: TabChats,
  tabId: number,
  chatId: string | null,
): TabChats {
  return { ...map, [tabId]: { ...tabChat(map, tabId), chatId } };
}

export function setLive(map: TabChats, tabId: number, live: boolean): TabChats {
  return { ...map, [tabId]: { ...tabChat(map, tabId), live } };
}

export function removeTab(map: TabChats, tabId: number): TabChats {
  const { [tabId]: _removed, ...rest } = map;
  return rest;
}

/** The tab shows an unsent new chat: nothing to start fresh from. */
export const isFreshChat = (map: TabChats, tabId: number) => {
  const { chatId, live } = tabChat(map, tabId);
  return !chatId && !live;
};

/** One embed per tab: kept while the tab is shown or its run is live. */
export const keepsFrame = (map: TabChats, tabId: number, active: boolean) =>
  active || tabChat(map, tabId).live;

/** The embed path for a tab's chat, or a new chat. */
export const embedPath = (map: TabChats, tabId: number) => {
  const { chatId } = tabChat(map, tabId);
  return chatId ? `/embed/chat/${chatId}` : '/embed/chat';
};
