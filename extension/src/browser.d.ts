// The WebExtension APIs this extension uses, declared by hand so the build
// needs no extension type package.

declare namespace browser {
  interface Tab {
    id?: number;
    windowId: number;
    url?: string;
    title?: string;
    active: boolean;
    incognito: boolean;
  }

  interface Event<Listener> {
    addListener(listener: Listener): void;
    removeListener(listener: Listener): void;
  }

  namespace runtime {
    const onMessage: Event<
      (message: unknown, sender: unknown) => Promise<unknown> | void
    >;
    const onInstalled: Event<() => void>;
    function sendMessage(message: unknown): Promise<unknown>;
    function openOptionsPage(): Promise<void>;
  }

  namespace menus {
    interface OnClickData {
      menuItemId: string | number;
      linkUrl?: string;
      pageUrl?: string;
    }
    function create(props: {
      id: string;
      title: string;
      contexts: readonly string[];
      documentUrlPatterns?: readonly string[];
      targetUrlPatterns?: readonly string[];
    }): void;
    function removeAll(): Promise<void>;
    const onClicked: Event<(info: OnClickData, tab?: Tab) => void>;
  }

  namespace sidebarAction {
    function open(): Promise<void>;
  }

  namespace scripting {
    function executeScript<Args extends unknown[], Result>(details: {
      target: { tabId: number };
      func: (...args: Args) => Result;
      args?: Args;
    }): Promise<Array<{ result?: Result; error?: unknown }>>;
  }

  namespace storage {
    interface StorageArea {
      get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    }
    const local: StorageArea;
    const session: StorageArea;
    const onChanged: Event<
      (
        changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
        areaName: string,
      ) => void
    >;
  }

  namespace tabs {
    function get(tabId: number): Promise<Tab>;
    function query(query: {
      active?: boolean;
      windowId?: number;
    }): Promise<Tab[]>;
    function create(props: {
      url: string;
      windowId?: number;
      openerTabId?: number;
    }): Promise<Tab>;
    /** Resolves to a data URL; needs the all-sites host permission. */
    function captureTab(
      tabId: number,
      options?: {
        format?: 'png' | 'jpeg';
        quality?: number;
        /** CSS pixels, relative to the page; omitted = the visible viewport. */
        rect?: { x: number; y: number; width: number; height: number };
        /** Image pixels per CSS pixel; defaults to devicePixelRatio. */
        scale?: number;
      },
    ): Promise<string>;
    const onActivated: Event<
      (info: { tabId: number; windowId: number }) => void
    >;
    const onUpdated: Event<
      (
        tabId: number,
        changeInfo: { url?: string; title?: string; status?: string },
        tab: Tab,
      ) => void
    >;
    const onRemoved: Event<(tabId: number, info: { windowId: number }) => void>;
  }

  namespace windows {
    function getCurrent(): Promise<{ id?: number; incognito: boolean }>;
  }

  namespace permissions {
    interface Permissions {
      origins?: string[];
    }
    function contains(permissions: Permissions): Promise<boolean>;
    function request(permissions: Permissions): Promise<boolean>;
  }
}
