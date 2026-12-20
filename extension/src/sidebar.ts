// The sidebar shell: one embed iframe per tab with a chat, the consent bar,
// and the only place page-read consent is decided. The embed never names a
// tab: a read always captures the tab its iframe is bound to.
import type {
  EmbedToShell,
  PageReadMode,
  PageReadRequest,
  PageReadResult,
  ShellToEmbed,
} from '../../src/lib/browserExtension/protocol.ts';
import { connectEmbed, type EmbedConnection } from './bridge.ts';
import { captureTab, screenshotTab } from './capture.ts';
import {
  captureMatches,
  decideExplicitCapture,
  decidePageRead,
  isReadable,
  originOf,
  type ReadDecision,
} from './policy.ts';
import type { QueuedAction } from './queue.ts';
import {
  ALL_SITES,
  loadSettings,
  saveSettings,
  type Settings,
} from './settings.ts';
import {
  embedPath,
  isFreshChat,
  keepsFrame,
  removeTab,
  setChat,
  setLive,
  tabChat,
  type TabChats,
} from './tabChats.ts';

interface Frame {
  tabId: number;
  iframe: HTMLIFrameElement;
  connection: EmbedConnection;
  /** Page-read approvals already handled (the embed re-requests on reconnect). */
  handled: Set<string>;
  /** URL of the last capture attached from this tab, for the "page changed" hint. */
  attachedUrl?: string;
}

interface ConsentRequest extends PageReadRequest {
  tabId: number;
  url: string;
  title: string;
}

const CONSENT_ASKS: Record<PageReadMode, string> = {
  text: 'to read',
  viewport: 'a screenshot of',
  fullPage: 'a full-page screenshot of',
};

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;

let settings: Settings;
let windowId: number;
let isPrivate = false;
let activeTabId: number | null = null;
let chats: TabChats = {};
const frames = new Map<number, Frame>();
const consents: ConsentRequest[] = [];
const chatsKey = () => `chats:${windowId}`;

function toast(message: string) {
  const node = el('toast');
  node.textContent = message;
  node.hidden = false;
  setTimeout(() => (node.hidden = true), 6000);
}

function showPlaceholder(text: string | null) {
  el('placeholder').hidden = text === null;
  el('placeholder-text').textContent = text ?? '';
}

async function updateChats(next: TabChats) {
  chats = next;
  await browser.storage.session.set({ [chatsKey()]: chats });
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

// ── frames ──────────────────────────────────────────────────────────────────

function createFrame(tabId: number): Frame {
  const iframe = document.createElement('iframe');
  iframe.src = settings.baseUrl + embedPath(chats, tabId);
  iframe.hidden = tabId !== activeTabId;
  el('frames').append(iframe);
  const frame: Frame = {
    tabId,
    iframe,
    handled: new Set(),
    connection: connectEmbed(iframe, {
      origin: new URL(settings.baseUrl).origin,
      private: isPrivate,
      onMessage: (message) => {
        void onEmbedMessage(frame, message);
      },
      onTimeout: () => {
        if (frames.get(tabId) === frame && tabId === activeTabId) {
          showPlaceholder(
            `Can't reach YAAWC at ${settings.baseUrl}, or it refused to load in the sidebar.`,
          );
        }
      },
    }),
  };
  frames.set(tabId, frame);
  void sendTabContext(frame);
  return frame;
}

function removeFrame(tabId: number) {
  const frame = frames.get(tabId);
  if (!frame) return;
  frame.connection.close();
  frame.iframe.remove();
  frames.delete(tabId);
}

/** Drop a hidden tab's embed unless its run is live or it awaits consent. */
function pruneFrame(tabId: number) {
  const awaitingConsent = consents.some((c) => c.tabId === tabId);
  if (!awaitingConsent && !keepsFrame(chats, tabId, tabId === activeTabId)) {
    removeFrame(tabId);
  }
}

async function sendTabContext(frame: Frame) {
  const tab = await browser.tabs.get(frame.tabId).catch(() => null);
  if (!tab) return;
  const url = tab.url ?? '';
  const readable = isReadable(url, settings);
  // An unreadable tab is not named to YAAWC at all.
  frame.connection.send({
    v: 1,
    type: 'tabContext',
    url: readable ? url : '',
    title: readable ? (tab.title ?? '') : '',
    readable,
  });
}

function activate(tabId: number) {
  activeTabId = tabId;
  showPlaceholder(null);
  if (!frames.has(tabId)) createFrame(tabId);
  for (const frame of frames.values()) {
    frame.iframe.hidden = frame.tabId !== tabId;
  }
  for (const id of [...frames.keys()]) pruneFrame(id);
  void renderHint();
}

function sendTo(tabId: number, message: ShellToEmbed): Frame {
  const frame = frames.get(tabId) ?? createFrame(tabId);
  frame.connection.send(message);
  return frame;
}

// ── embed messages ──────────────────────────────────────────────────────────

async function onEmbedMessage(frame: Frame, message: EmbedToShell) {
  const { tabId } = frame;
  switch (message.type) {
    case 'ready':
      if (tabId === activeTabId) showPlaceholder(null);
      if (message.chatId)
        await updateChats(setChat(chats, tabId, message.chatId));
      return;
    case 'chatChanged':
      await updateChats(setChat(chats, tabId, message.chatId));
      return;
    case 'runState':
      await updateChats(setLive(chats, tabId, message.live));
      if (!message.live) pruneFrame(tabId);
      return;
    case 'requestPageRead':
      await handleReadRequest(frame, message);
      return;
  }
}

function answer(frame: Frame, approvalId: string, result: PageReadResult) {
  frame.connection.send({ v: 1, type: 'pageRead', approvalId, result });
}

/** Capture the bound tab, unless it left the site `decidedUrl` was decided on. */
async function readAndAnswer(
  frame: Frame,
  { approvalId, mode }: PageReadRequest,
  decidedUrl: string,
) {
  try {
    const capture =
      mode === 'text'
        ? await captureTab(frame.tabId, 'page')
        : await screenshotTab(frame.tabId, mode === 'fullPage');
    // A screenshot's URL is measured before its pixels, so check the tab too.
    const tab = await browser.tabs.get(frame.tabId).catch(() => null);
    const urls = [capture.url, tab?.url ?? ''];
    if (!urls.every((u) => captureMatches(decidedUrl, u, settings))) {
      throw new Error('The page changed before it could be read.');
    }
    answer(frame, approvalId, { capture });
  } catch (err) {
    answer(frame, approvalId, {
      denied:
        err instanceof Error ? err.message : 'The page could not be read.',
    });
  }
}

const hasSiteAccess = () => browser.permissions.contains(ALL_SITES);

/** Text reads and screenshots share one policy, grants included; no site access asks. */
async function policyFor(url: string): Promise<ReadDecision> {
  const decision = decidePageRead(url, {
    private: isPrivate,
    settings,
    siteGrants: settings.siteGrants,
  });
  return decision.action === 'allow' && !(await hasSiteAccess())
    ? { action: 'ask' }
    : decision;
}

async function handleReadRequest(frame: Frame, request: PageReadRequest) {
  const { approvalId } = request;
  if (frame.handled.has(approvalId)) return;
  frame.handled.add(approvalId);

  const tab = await browser.tabs.get(frame.tabId).catch(() => null);
  if (!tab) return answer(frame, approvalId, { denied: 'The tab was closed.' });
  const url = tab.url ?? '';
  const decision = await policyFor(url);
  if (decision.action === 'deny') {
    return answer(frame, approvalId, { denied: decision.reason });
  }
  if (decision.action === 'allow') return readAndAnswer(frame, request, url);
  consents.push({
    ...request,
    tabId: frame.tabId,
    url,
    title: tab.title ?? url,
  });
  await renderConsent();
}

/**
 * Keep a tab's pending reads naming the page it shows. Leaving their site
 * re-decides them, so a denylisted or always-allowed site skips the bar.
 */
async function refreshConsents(tabId: number) {
  const frame = frames.get(tabId);
  if (!frame || !consents.some((c) => c.tabId === tabId)) return;
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  const url = tab.url ?? '';
  const decision = await policyFor(url);
  // No awaits from here until the bar re-renders, so a click sees one queue.
  const settled: ConsentRequest[] = [];
  for (const c of consents.filter((c) => c.tabId === tabId)) {
    if (decision.action !== 'ask' && originOf(c.url) !== originOf(url)) {
      consents.splice(consents.indexOf(c), 1);
      settled.push(c);
    } else {
      Object.assign(c, { url, title: tab.title ?? url });
    }
  }
  await renderConsent();
  for (const c of settled) {
    if (decision.action === 'deny') {
      answer(frame, c.approvalId, { denied: decision.reason });
    } else {
      void readAndAnswer(frame, c, url);
    }
  }
}

// ── consent bar ─────────────────────────────────────────────────────────────

async function renderConsent() {
  const request = consents[0];
  el('consent').hidden = !request;
  if (!request) return;
  const access = await hasSiteAccess();
  const where =
    request.tabId === activeTabId ? 'this page' : 'a page in another tab';
  el('consent-text').textContent =
    `YAAWC wants ${CONSENT_ASKS[request.mode]} ${where}: “${request.title}” (${hostOf(request.url)}).`;
  el('consent-reason').textContent = request.reason
    ? `Reason given: ${request.reason}`
    : '';
  el('consent-access').hidden = access;
  el('grant').hidden = access;
  el<HTMLButtonElement>('allow-once').disabled = !access;
  el<HTMLButtonElement>('allow-always').disabled = !access;
  el('allow-always').hidden = isPrivate;
}

async function settleConsent(
  decide: (frame: Frame, c: ConsentRequest) => Promise<void> | void,
) {
  const request = consents.shift();
  if (!request) return;
  const frame = frames.get(request.tabId);
  if (frame) await decide(frame, request);
  await renderConsent();
  pruneFrame(request.tabId);
}

el('grant').addEventListener('click', () => {
  // Called directly in the click so Firefox treats it as a user action.
  void browser.permissions.request(ALL_SITES).then(renderConsent);
});
el('allow-once').addEventListener('click', () =>
  settleConsent((frame, c) => readAndAnswer(frame, c, c.url)),
);
el('allow-always').addEventListener('click', () =>
  settleConsent(async (frame, c) => {
    if (!isPrivate) {
      const siteGrants = [
        ...new Set([...settings.siteGrants, originOf(c.url)]),
      ];
      settings = { ...settings, siteGrants };
      await saveSettings({ siteGrants });
    }
    await readAndAnswer(frame, c, c.url);
  }),
);
el('deny').addEventListener('click', () =>
  settleConsent((frame, c) =>
    answer(frame, c.approvalId, { denied: 'The user declined.' }),
  ),
);

// ── toolbar ─────────────────────────────────────────────────────────────────

async function renderHint() {
  const frame = activeTabId === null ? undefined : frames.get(activeTabId);
  const tab = frame
    ? await browser.tabs.get(frame.tabId).catch(() => null)
    : null;
  el('hint').hidden = !frame?.attachedUrl || frame.attachedUrl === tab?.url;
}

async function attachActivePage() {
  // Requested first, inside the click, so the prompt counts as a user action.
  const granted = await browser.permissions.request(ALL_SITES);
  const tabId = activeTabId;
  if (tabId === null) return;
  if (!granted) return toast('Attaching a page needs access to websites.');
  const tab = await browser.tabs.get(tabId);
  const decision = decideExplicitCapture(tab.url ?? '');
  if (decision.action === 'deny') return toast(decision.reason);
  try {
    const capture = await captureTab(tabId, 'page');
    sendTo(tabId, {
      v: 1,
      type: 'start',
      capture,
      autoSend: false,
    }).attachedUrl = capture.url;
    await renderHint();
  } catch (err) {
    toast(err instanceof Error ? err.message : 'This page cannot be captured.');
  }
}

el('attach').addEventListener('click', () => void attachActivePage());
el('reattach').addEventListener('click', () => void attachActivePage());

async function newChat(tabId: number) {
  await updateChats(setChat(setLive(chats, tabId, false), tabId, null));
  removeFrame(tabId);
  if (tabId === activeTabId) activate(tabId);
}

el('new-chat').addEventListener('click', () => {
  if (activeTabId !== null) void newChat(activeTabId);
});

el('open').addEventListener('click', () => {
  const chatId =
    activeTabId === null ? null : tabChat(chats, activeTabId).chatId;
  if (!chatId) return toast('This tab has no chat yet.');
  void browser.tabs.create({ url: `${settings.baseUrl}/c/${chatId}` });
});

const openOptions = () => void browser.runtime.openOptionsPage();
el('options').addEventListener('click', openOptions);
el('placeholder-options').addEventListener('click', openOptions);

// ── browser events ──────────────────────────────────────────────────────────

async function pullQueued() {
  const actions = (await browser.runtime.sendMessage({
    kind: 'takeQueued',
    windowId,
  })) as QueuedAction[] | undefined;
  for (const action of actions ?? []) {
    if ('error' in action) {
      toast(action.error);
      continue;
    }
    if (settings.menuChat === 'new' && !isFreshChat(chats, action.tabId)) {
      await newChat(action.tabId);
    }
    const frame = sendTo(action.tabId, action.start);
    if (action.start.capture) frame.attachedUrl = action.start.capture.url;
  }
  await renderHint();
}

browser.runtime.onMessage.addListener((message) => {
  if ((message as { kind?: string }).kind === 'queued') void pullQueued();
});

browser.tabs.onActivated.addListener(({ tabId, windowId: w }) => {
  if (w === windowId && settings.baseUrl) activate(tabId);
});

browser.tabs.onUpdated.addListener((tabId, change) => {
  if (!change.url && !change.title) return;
  const frame = frames.get(tabId);
  if (frame) void sendTabContext(frame);
  if (tabId === activeTabId) void renderHint();
  void refreshConsents(tabId);
});

browser.tabs.onRemoved.addListener((tabId) => {
  const pending = consents.filter((c) => c.tabId === tabId);
  const frame = frames.get(tabId);
  for (const c of pending) {
    consents.splice(consents.indexOf(c), 1);
    if (frame) answer(frame, c.approvalId, { denied: 'The tab was closed.' });
  }
  void renderConsent();
  void updateChats(removeTab(chats, tabId));
  // Give the embed a moment to resume the run with the refusal.
  if (pending.length > 0) setTimeout(() => removeFrame(tabId), 5000);
  else removeFrame(tabId);
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.baseUrl) {
    location.reload();
    return;
  }
  void loadSettings().then((next) => {
    settings = next;
    for (const frame of frames.values()) void sendTabContext(frame);
  });
});

async function init() {
  settings = await loadSettings();
  const win = await browser.windows.getCurrent();
  windowId = win.id!;
  isPrivate = win.incognito;
  const stored = await browser.storage.session.get(chatsKey());
  chats = (stored[chatsKey()] as TabChats | undefined) ?? {};
  if (!settings.baseUrl) {
    showPlaceholder('Set your YAAWC address in the options to start.');
    return;
  }
  const [tab] = await browser.tabs.query({ active: true, windowId });
  if (tab?.id !== undefined) activate(tab.id);
  await pullQueued();
}

void init();
