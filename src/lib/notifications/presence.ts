/**
 * What each open YAAWC page in this browser is showing, so a desktop
 * notification fires only when none of them already has the user's attention.
 * Without BroadcastChannel, each page knows only about itself.
 */

import { openChatId } from '@/lib/utils/openChatId';

export interface PagePresence {
  focused: boolean;
  /** Unset while the page is hidden or shows no chat. */
  visibleChatId?: string;
}

const CHANNEL = 'yaawc-presence';
const QUERY = 'query';
const REPLY_WAIT_MS = 500;

/**
 * The extension's sidebar keeps an iframe per tab and hides the inactive ones
 * with `display: none`, which leaves visibilityState alone but has no width.
 */
export const isPageVisible = (): boolean =>
  document.visibilityState === 'visible' && window.innerWidth > 0;

const readPresence = (): PagePresence => ({
  focused: document.hasFocus(),
  visibleChatId: isPageVisible()
    ? openChatId(window.location.pathname)
    : undefined,
});

const openChannel = (): BroadcastChannel | null => {
  try {
    return new BroadcastChannel(CHANNEL);
  } catch {
    // Unsupported, or refused where storage is blocked (third-party frames).
    return null;
  }
};

/** Answer other pages' presence queries; returns the cleanup. */
export function answerPresenceQueries(): () => void {
  const channel = openChannel();
  if (channel) {
    channel.onmessage = (event) => {
      if (event.data === QUERY) channel.postMessage(readPresence());
    };
  }
  return () => channel?.close();
}

/** Every open page that answers in time, plus this one as it is afterwards. */
export async function queryPresence(): Promise<PagePresence[]> {
  const pages: PagePresence[] = [];
  const channel = openChannel();
  if (channel) {
    channel.onmessage = (event) => {
      if (event.data !== QUERY) pages.push(event.data);
    };
    channel.postMessage(QUERY);
    await new Promise((resolve) => setTimeout(resolve, REPLY_WAIT_MS));
    channel.close();
  }
  return [...pages, readPresence()];
}
