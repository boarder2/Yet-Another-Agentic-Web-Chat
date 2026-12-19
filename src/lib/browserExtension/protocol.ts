// Bridge messages between the browser extension's sidebar shell and the embed.
// Imported by the extension as a plain ES module, so it must stay import-free.

export const BRIDGE_VERSION = 1;

/** A one-shot snapshot of the bound tab: rendered HTML or a selection. */
export type CapturePayload = {
  url: string;
  title: string;
  capturedAt: number;
} & ({ html: string; selection?: never } | { selection: string; html?: never });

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
  | { v: 1; type: 'requestPageRead'; approvalId: string; reason: string }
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
  if (isStr(data.html) && data.selection === undefined) {
    return { ...base, html: data.html };
  }
  if (isStr(data.selection) && data.html === undefined) {
    return { ...base, selection: data.selection };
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
      return isId(m.approvalId) && isStr(m.reason)
        ? {
            v: 1,
            type: 'requestPageRead',
            approvalId: m.approvalId,
            reason: m.reason,
          }
        : null;
    case 'runState':
      return isBool(m.live) ? { v: 1, type: 'runState', live: m.live } : null;
    default:
      return null;
  }
}
