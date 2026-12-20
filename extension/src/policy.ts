// Who may read which page. Pure: the sidebar shell and options page apply it.

export interface ReadSettings {
  /** Ask before the agent reads a page (default on). */
  askBeforeRead: boolean;
  /** Hosts never read or named to the agent; subdomains included. */
  denylist: string[];
}

export type ReadDecision =
  { action: 'allow' } | { action: 'ask' } | { action: 'deny'; reason: string };

export const DEFAULT_DENYLIST = [
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.yahoo.com',
  'mail.proton.me',
  'www.icloud.com',
  'paypal.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citi.com',
  'capitalone.com',
  'americanexpress.com',
  'usbank.com',
  'schwab.com',
  'fidelity.com',
  'vanguard.com',
];

// Firefox refuses extension scripts on these hosts.
const RESTRICTED_HOSTS = [
  'accounts-static.cdn.mozilla.net',
  'accounts.firefox.com',
  'addons.cdn.mozilla.net',
  'addons.mozilla.org',
  'api.accounts.firefox.com',
  'content.cdn.mozilla.net',
  'discovery.addons.mozilla.org',
  'install.mozilla.org',
  'oauth.accounts.firefox.com',
  'profile.accounts.firefox.com',
  'support.mozilla.org',
  'sync.services.mozilla.com',
];

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

const hostMatches = (host: string, entry: string) =>
  host === entry || host.endsWith(`.${entry}`);

/** Pages no script can capture: non-web schemes, Firefox's own hosts, PDFs. */
export function isRestricted(url: string): boolean {
  const u = parse(url);
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return true;
  if (RESTRICTED_HOSTS.includes(u.hostname)) return true;
  // The built-in PDF viewer keeps the document's URL but blocks scripts.
  return u.pathname.toLowerCase().endsWith('.pdf');
}

export function isDenylisted(url: string, denylist: string[]): boolean {
  const host = parse(url)?.hostname.toLowerCase();
  return !!host && denylist.some((entry) => hostMatches(host, entry));
}

/** Whether the tab may be named to the agent and offered to `read_page`. */
export function isReadable(url: string, settings: ReadSettings): boolean {
  return !isRestricted(url) && !isDenylisted(url, settings.denylist);
}

export const originOf = (url: string) => parse(url)?.origin ?? '';

/** An agent-initiated read. Private windows always ask; grants never apply there. */
export function decidePageRead(
  url: string,
  ctx: { private: boolean; settings: ReadSettings; siteGrants: string[] },
): ReadDecision {
  if (isRestricted(url)) {
    return { action: 'deny', reason: 'This page cannot be read.' };
  }
  if (isDenylisted(url, ctx.settings.denylist)) {
    return { action: 'deny', reason: 'This site is on the denylist.' };
  }
  if (ctx.private) return { action: 'ask' };
  if (ctx.siteGrants.includes(originOf(url))) return { action: 'allow' };
  return ctx.settings.askBeforeRead ? { action: 'ask' } : { action: 'allow' };
}

/**
 * Whether a capture taken for an agent read is still the site that was decided
 * on: the tab can navigate between the decision (or consent bar) and capture.
 */
export const captureMatches = (
  decidedUrl: string,
  capturedUrl: string,
  settings: ReadSettings,
) =>
  isReadable(capturedUrl, settings) &&
  originOf(capturedUrl) === originOf(decidedUrl);

/** A user action (menu, Attach this page) is consent; only restricted pages fail. */
export function decideExplicitCapture(url: string): ReadDecision {
  return isRestricted(url)
    ? { action: 'deny', reason: 'This page cannot be captured.' }
    : { action: 'allow' };
}

/** Parse the options page's denylist editor: one host per line. */
export function parseDenylist(text: string): string[] {
  const hosts = text
    .split('\n')
    .map((line) => line.trim().toLowerCase())
    .map((line) => parse(line.includes('://') ? line : `https://${line}`))
    .filter((u): u is URL => !!u && !!u.hostname)
    .map((u) => u.hostname);
  return [...new Set(hosts)];
}

/** A YAAWC base URL: http(s), no trailing slash, query, or hash. */
export function normalizeBaseUrl(input: string): string | null {
  const u = parse(input.trim());
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}
