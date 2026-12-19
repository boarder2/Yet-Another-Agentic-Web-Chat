// Context-menu actions → the `start` each sends to the tab's chat. Pure.
import type {
  CapturePayload,
  ShellToEmbed,
} from '../../src/lib/browserExtension/protocol.ts';

export type StartMessage = Extract<ShellToEmbed, { type: 'start' }>;

export const MENU_ITEMS = [
  { id: 'summarize-link', title: 'Summarize this link', contexts: ['link'] },
  { id: 'summarize-page', title: 'Summarize this page', contexts: ['page'] },
  {
    id: 'ask-selection',
    title: 'Ask YAAWC about selection',
    contexts: ['selection'],
  },
] as const;

export type MenuId = (typeof MENU_ITEMS)[number]['id'];

/** What a menu action needs captured from the tab before it can start. */
export const captureFor = (id: MenuId): 'page' | 'selection' | null =>
  id === 'summarize-page'
    ? 'page'
    : id === 'ask-selection'
      ? 'selection'
      : null;

export function startFor(
  id: MenuId,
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
            prompt: `Summarize ${info.linkUrl}`,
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
