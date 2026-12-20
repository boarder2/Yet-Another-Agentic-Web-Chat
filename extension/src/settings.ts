// Extension settings in storage.local.
import { DEFAULT_DENYLIST, type ReadSettings } from './policy.ts';

export interface Settings extends ReadSettings {
  /** YAAWC's base URL, normalized; empty until configured. */
  baseUrl: string;
  /** Origins the user chose "Always on this site" for (never in private windows). */
  siteGrants: string[];
  /** Where context-menu actions bound for the sidebar start: the tab's chat or a new one. */
  menuChat: 'current' | 'new';
}

export const DEFAULT_SETTINGS: Settings = {
  baseUrl: '',
  askBeforeRead: true,
  denylist: DEFAULT_DENYLIST,
  siteGrants: [],
  menuChat: 'current',
};

export async function loadSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return { ...DEFAULT_SETTINGS, ...(stored as Partial<Settings>) };
}

export const saveSettings = (patch: Partial<Settings>) =>
  browser.storage.local.set(patch);

/** Host access for agent reads and the sidebar's Attach this page. */
export const ALL_SITES = { origins: ['<all_urls>'] };
