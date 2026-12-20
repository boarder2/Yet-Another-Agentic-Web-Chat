// Context-menu actions → the `start` each sends to the tab's chat, or the
// detached YAAWC tab a new-tab summary opens. Pure.
import type {
  CapturePayload,
  ShellToEmbed,
} from '../../src/lib/browserExtension/protocol.ts';

export type StartMessage = Extract<ShellToEmbed, { type: 'start' }>;

const WEB_PAGES = ['http://*/*', 'https://*/*'];

export const MENU_ITEMS = [
  { id: 'summarize-link', title: 'Summarize this link', contexts: ['link'] },
  {
    id: 'summarize-link-tab',
    title: 'Summarize this link in a new YAAWC tab',
    contexts: ['link'],
    targetUrlPatterns: WEB_PAGES,
  },
  { id: 'summarize-page', title: 'Summarize this page', contexts: ['page'] },
  {
    id: 'summarize-page-tab',
    title: 'Summarize this page in a new YAAWC tab',
    contexts: ['page'],
    documentUrlPatterns: WEB_PAGES,
  },
  {
    id: 'ask-selection',
    title: 'Ask YAAWC about selection',
    contexts: ['selection'],
  },
] as const;

export type MenuId = (typeof MENU_ITEMS)[number]['id'];
export type DetachedId = 'summarize-link-tab' | 'summarize-page-tab';
export type SidebarId = Exclude<MenuId, DetachedId>;

/** New-tab summaries open a plain YAAWC tab the extension never links to. */
export const isDetached = (id: MenuId): id is DetachedId =>
  id === 'summarize-link-tab' || id === 'summarize-page-tab';

const summarize = (url: string) => `Summarize ${url}`;

/**
 * A new chat on `?q=`, which sends at once in Web Search: the YAAWC server
 * fetches the URL, so it sees what an anonymous visitor would.
 */
export function detachedUrl(
  id: DetachedId,
  info: { linkUrl?: string; pageUrl?: string },
  baseUrl: string,
  isPrivate: boolean,
): string | null {
  const target = id === 'summarize-link-tab' ? info.linkUrl : info.pageUrl;
  if (!target) return null;
  const params = new URLSearchParams({ q: summarize(target) });
  if (isPrivate) params.set('private', '1');
  return `${baseUrl}/?${params}`;
}

/** What a menu action needs captured from the tab before it can start. */
export const captureFor = (id: SidebarId): 'page' | 'selection' | null =>
  id === 'summarize-page'
    ? 'page'
    : id === 'ask-selection'
      ? 'selection'
      : null;

export function startFor(
  id: SidebarId,
  info: { linkUrl?: string },
  capture?: CapturePayload,
): StartMessage | null {
  switch (id) {
    case 'summarize-link':
      // Chat focus has no url_fetch, so a link summary needs Web Search.
      return info.linkUrl
        ? {
            v: 1,
            type: 'start',
            prompt: summarize(info.linkUrl),
            focusMode: 'webSearch',
            autoSend: true,
          }
        : null;
    case 'summarize-page':
      return capture
        ? {
            v: 1,
            type: 'start',
            prompt: 'Summarize this page',
            capture,
            autoSend: true,
          }
        : null;
    case 'ask-selection':
      // Attaches and focuses the composer; the user writes the question.
      return capture ? { v: 1, type: 'start', capture, autoSend: false } : null;
  }
}
