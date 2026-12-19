// The shell's end of the bridge handshake with an embed iframe.
import {
  parseEmbedMessage,
  type EmbedToShell,
  type ShellToEmbed,
} from '../../src/lib/browserExtension/protocol.ts';

export const HANDSHAKE_TIMEOUT_MS = 8000;
const RETRY_MS = 250;

export interface EmbedConnection {
  send(message: ShellToEmbed): void;
  close(): void;
}

/**
 * Offer the embed a MessagePort (`hello`) until it answers `ready`; the embed
 * may not be listening when the frame loads. Only YAAWC's origin receives the
 * port, so a redirect elsewhere never gets the channel.
 */
export function connectEmbed(
  iframe: HTMLIFrameElement,
  opts: {
    origin: string;
    private: boolean;
    onMessage(message: EmbedToShell): void;
    onTimeout(): void;
  },
): EmbedConnection {
  let port: MessagePort | null = null;
  const queue: ShellToEmbed[] = [];
  const started = Date.now();
  let timedOut = false;

  // Keeps offering after the timeout notice: a slow first load still connects.
  const timer = setInterval(() => {
    if (!timedOut && Date.now() - started > HANDSHAKE_TIMEOUT_MS) {
      timedOut = true;
      opts.onTimeout();
    }
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => {
      const message = parseEmbedMessage(event.data);
      if (!message) return;
      if (!port && message.type === 'ready') {
        port = channel.port1;
        clearInterval(timer);
        queue.splice(0).forEach((m) => port!.postMessage(m));
      }
      if (port === channel.port1) opts.onMessage(message);
    };
    iframe.contentWindow?.postMessage(
      { v: 1, type: 'hello', private: opts.private },
      opts.origin,
      [channel.port2],
    );
  }, RETRY_MS);

  return {
    send(message) {
      if (port) port.postMessage(message);
      else queue.push(message);
    },
    close() {
      clearInterval(timer);
      port?.close();
    },
  };
}
