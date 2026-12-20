import { connectEmbed } from './bridge.ts';
import { normalizeBaseUrl, parseDenylist } from './policy.ts';
import { ALL_SITES, loadSettings, saveSettings } from './settings.ts';

const el = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const baseUrl = el<HTMLInputElement>('base-url');
const ask = el<HTMLInputElement>('ask');
const denylist = el<HTMLTextAreaElement>('denylist');
const menuChat = el<HTMLSelectElement>('menu-chat');
const status = (text: string) => (el('status').textContent = text);

async function renderAccess() {
  const granted = await browser.permissions.contains(ALL_SITES);
  el('grant-status').textContent = granted ? 'Granted' : 'Not granted';
  el('grant').hidden = granted;
}

async function init() {
  const settings = await loadSettings();
  baseUrl.value = settings.baseUrl;
  ask.checked = settings.askBeforeRead;
  denylist.value = settings.denylist.join('\n');
  menuChat.value = settings.menuChat;
  await renderAccess();
}

el('save').addEventListener('click', async () => {
  const normalized = normalizeBaseUrl(baseUrl.value);
  if (!normalized) return status('Enter an http:// or https:// address.');
  baseUrl.value = normalized;
  const hosts = parseDenylist(denylist.value);
  denylist.value = hosts.join('\n');
  await saveSettings({
    baseUrl: normalized,
    askBeforeRead: ask.checked,
    denylist: hosts,
    menuChat: menuChat.value === 'new' ? 'new' : 'current',
  });
  status('Saved.');
});

// Loads the embed hidden and completes the bridge handshake: proves YAAWC is
// reachable from this browser, allows the sidebar to frame it, and answers.
el('test').addEventListener('click', () => {
  const normalized = normalizeBaseUrl(baseUrl.value);
  if (!normalized) return status('Enter an http:// or https:// address.');
  status('Connecting…');
  const iframe = document.createElement('iframe');
  iframe.hidden = true;
  iframe.src = `${normalized}/embed/chat`;
  document.body.append(iframe);
  const connection = connectEmbed(iframe, {
    origin: new URL(normalized).origin,
    private: false,
    onMessage: (message) => {
      if (message.type !== 'ready') return;
      status('Connected.');
      connection.close();
      iframe.remove();
    },
    onTimeout: () => {
      status(
        'Could not connect. Check the address, that YAAWC is running and reachable from this browser, and that it is up to date.',
      );
      connection.close();
      iframe.remove();
    },
  });
});

el('grant').addEventListener('click', () => {
  void browser.permissions.request(ALL_SITES).then(renderAccess);
});

el('clear-grants').addEventListener('click', async () => {
  await saveSettings({ siteGrants: [] });
  status('Forgot all "Always on this site" choices.');
});

void init();
