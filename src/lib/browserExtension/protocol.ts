// Bridge messages between the browser extension's sidebar shell and the embed.
// Imported by the extension as a plain ES module, so it must stay import-free.

export const BRIDGE_VERSION = 1;

/**
 * A one-shot snapshot of the bound tab: rendered HTML, a selection, or a
 * screenshot (a PNG/JPEG data URL; `cropped` when a full page was cut short).
 */
export type CapturePayload = {
  url: string;
  title: string;
  capturedAt: number;
} & (
  | { html: string; selection?: never; screenshot?: never; cropped?: never }
  | { selection: string; html?: never; screenshot?: never; cropped?: never }
  | { screenshot: string; cropped: boolean; html?: never; selection?: never }
);

/** What an agent page read asks the shell for. */
export type PageReadMode = 'text' | 'viewport' | 'fullPage';

const PAGE_READ_MODES: readonly unknown[] = ['text', 'viewport', 'fullPage'];

export const isPageReadMode = (v: unknown): v is PageReadMode =>
  PAGE_READ_MODES.includes(v);

/** The page read an agent asked for, as an approval payload carries it. */
export type PageReadRequest = {
  approvalId: string;
  reason: string;
  mode: PageReadMode;
};

/** Read a request from an untrusted approval payload; legacy ones are text. */
export const pageReadRequest = (
  approvalId: string,
  payload: Record<string, unknown>,
): PageReadRequest => ({
  approvalId,
  reason: String(payload.reason ?? ''),
  mode: isPageReadMode(payload.mode) ? payload.mode : 'text',
});
const SCREENSHOT_DATA_URL =
  /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/;

export type PageReadResult = { capture: CapturePayload } | { denied: string };

export type ShellToEmbed =
  | { v: 1; type: 'hello'; private: boolean }
  | { v: 1; type: 'tabContext'; url: string; title: string; readable: boolean }
  | {
      v: 1;
      type: 'start';
      prompt?: string;
      capture?: CapturePayload;
      focusMode?: string;
      autoSend: boolean;
    }
  | { v: 1; type: 'pageRead'; approvalId: string; result: PageReadResult };

export type EmbedToShell =
  | { v: 1; type: 'ready'; chatId: string | null }
  | { v: 1; type: 'chatChanged'; chatId: string }
  | ({ v: 1; type: 'requestPageRead' } & PageReadRequest)
  | { v: 1; type: 'runState'; live: boolean };

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isId = (v: unknown): v is string => isStr(v) && v.length > 0;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const optStr = (v: unknown) => v === undefined || isStr(v);

function envelope(data: unknown): Rec | null {
  return isRec(data) && data.v === BRIDGE_VERSION && isStr(data.type)
    ? data
    : null;
}

export function parseCapturePayload(data: unknown): CapturePayload | null {
  if (!isRec(data) || !isStr(data.url) || !isStr(data.title)) return null;
  if (typeof data.capturedAt !== 'number') return null;
  const base = {
    url: data.url,
    title: data.title,
    capturedAt: data.capturedAt,
  };
  const bodies = [data.html, data.selection, data.screenshot];
  if (bodies.filter((b) => b !== undefined).length !== 1) return null;
  if (isStr(data.html)) return { ...base, html: data.html };
  if (isStr(data.selection)) return { ...base, selection: data.selection };
  if (
    isStr(data.screenshot) &&
    SCREENSHOT_DATA_URL.test(data.screenshot) &&
    isBool(data.cropped)
  ) {
    return { ...base, screenshot: data.screenshot, cropped: data.cropped };
  }
  return null;
}

function parsePageReadResult(data: unknown): PageReadResult | null {
  if (!isRec(data)) return null;
  if (isStr(data.denied)) return { denied: data.denied };
  const capture = parseCapturePayload(data.capture);
  return capture ? { capture } : null;
}

/** Validate a message the embed received; malformed or unknown → null. */
export function parseShellMessage(data: unknown): ShellToEmbed | null {
  const m = envelope(data);
  if (!m) return null;
  switch (m.type) {
    case 'hello':
      return isBool(m.private)
        ? { v: 1, type: 'hello', private: m.private }
        : null;
    case 'tabContext':
      return isStr(m.url) && isStr(m.title) && isBool(m.readable)
        ? {
            v: 1,
            type: 'tabContext',
            url: m.url,
            title: m.title,
            readable: m.readable,
          }
        : null;
    case 'start': {
      if (!isBool(m.autoSend) || !optStr(m.prompt) || !optStr(m.focusMode)) {
        return null;
      }
      const capture =
        m.capture === undefined ? undefined : parseCapturePayload(m.capture);
      if (capture === null) return null;
      return {
        v: 1,
        type: 'start',
        autoSend: m.autoSend,
        ...(m.prompt !== undefined && { prompt: m.prompt as string }),
        ...(m.focusMode !== undefined && { focusMode: m.focusMode as string }),
        ...(capture && { capture }),
      };
    }
    case 'pageRead': {
      const result = parsePageReadResult(m.result);
      return isId(m.approvalId) && result
        ? { v: 1, type: 'pageRead', approvalId: m.approvalId, result }
        : null;
    }
    default:
      return null;
  }
}

/** Validate a message the shell received; malformed or unknown → null. */
export function parseEmbedMessage(data: unknown): EmbedToShell | null {
  const m = envelope(data);
  if (!m) return null;
  switch (m.type) {
    case 'ready':
      return m.chatId === null || isId(m.chatId)
        ? { v: 1, type: 'ready', chatId: m.chatId }
        : null;
    case 'chatChanged':
      return isId(m.chatId)
        ? { v: 1, type: 'chatChanged', chatId: m.chatId }
        : null;
    case 'requestPageRead':
      return isId(m.approvalId) && isStr(m.reason) && isPageReadMode(m.mode)
        ? {
            v: 1,
            type: 'requestPageRead',
            approvalId: m.approvalId,
            reason: m.reason,
            mode: m.mode,
          }
        : null;
    case 'runState':
      return isBool(m.live) ? { v: 1, type: 'runState', live: m.live } : null;
    default:
      return null;
  }
}
