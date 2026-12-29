/**
 * The chat a pathname shows: `/c/<id>`, `/workspaces/<ws>/c/<id>`, or the
 * browser extension's `/embed/chat/<id>`.
 *
 * Use the pathname, not layout segments or params: a freshly-started chat swaps
 * its URL in via history.replaceState (ChatWindow avoids a remount mid-stream),
 * which usePathname and window.location reflect but those do not.
 */
export const openChatId = (pathname: string | null): string | undefined =>
  pathname?.match(/\/(?:c|embed\/chat)\/([^/?#]+)/)?.[1];
