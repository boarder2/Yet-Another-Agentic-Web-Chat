'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import {
  parseShellMessage,
  type CapturePayload,
  type EmbedToShell,
  type ShellToEmbed,
} from './protocol';
import {
  useUploadPageCapture,
  type PageCaptureRef,
} from '@/lib/hooks/api/usePageCaptures';

export type TabContext = { url: string; title: string; readable: boolean };

export type EmbedStart = {
  prompt?: string;
  attachment?: PageCaptureRef;
  focusMode?: string;
  autoSend: boolean;
};

export type PageReadResponse = { pageCaptureId: string } | { denied: string };

/** What the chat does with shell requests; registered once it can send. */
export interface EmbedHandlers {
  start(request: EmbedStart): void;
  pageRead(approvalId: string, response: PageReadResponse): void;
}

export interface EmbedBridge {
  /** The sidebar is in a private window: new chats start private. */
  isPrivate: boolean;
  tab: TabContext | null;
  /** A capture attached to the next message. */
  attachment: PageCaptureRef | null;
  setAttachment(attachment: PageCaptureRef | null): void;
  post(message: EmbedToShell): void;
  setHandlers(handlers: EmbedHandlers | null): void;
}

const EmbedBridgeContext = createContext<EmbedBridge | null>(null);

/** The browser-extension bridge, or null outside the embed. */
export const useEmbedBridge = () => useContext(EmbedBridgeContext);

/**
 * Owns the embed's end of the bridge: accepts the shell's `hello` (only from
 * the parent window on a `moz-extension:` origin) and its `MessagePort`,
 * uploads the captures the shell sends, and hands requests to the chat.
 */
export default function EmbedBridgeProvider({
  chatId,
  allowAnyParentOrigin,
  children,
}: {
  chatId?: string;
  /** e2e only: a test page on the app's own origin stands in for the shell. */
  allowAnyParentOrigin: boolean;
  children: React.ReactNode;
}) {
  const portRef = useRef<MessagePort | null>(null);
  const handlersRef = useRef<EmbedHandlers | null>(null);
  const queueRef = useRef<Array<(handlers: EmbedHandlers) => void>>([]);
  const [isPrivate, setIsPrivate] = useState(false);
  const [tab, setTab] = useState<TabContext | null>(null);
  const [attachment, setAttachment] = useState<PageCaptureRef | null>(null);
  const { mutateAsync: uploadCapture } = useUploadPageCapture();

  const post = useCallback(
    (message: EmbedToShell) => portRef.current?.postMessage(message),
    [],
  );

  const deliver = useCallback((fn: (handlers: EmbedHandlers) => void) => {
    if (handlersRef.current) fn(handlersRef.current);
    else queueRef.current.push(fn);
  }, []);

  const setHandlers = useCallback((handlers: EmbedHandlers | null) => {
    handlersRef.current = handlers;
    if (handlers) queueRef.current.splice(0).forEach((fn) => fn(handlers));
  }, []);

  const upload = useCallback(
    async (capture: CapturePayload): Promise<PageCaptureRef | null> => {
      try {
        return await uploadCapture(capture);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Could not attach the page.',
        );
        return null;
      }
    },
    [uploadCapture],
  );

  const onShellMessage = useCallback(
    async (message: ShellToEmbed) => {
      switch (message.type) {
        case 'tabContext':
          setTab({
            url: message.url,
            title: message.title,
            readable: message.readable,
          });
          return;
        case 'start': {
          const attached = message.capture
            ? await upload(message.capture)
            : undefined;
          if (attached === null) return;
          deliver((h) =>
            h.start({
              prompt: message.prompt,
              attachment: attached,
              focusMode: message.focusMode,
              autoSend: message.autoSend,
            }),
          );
          return;
        }
        case 'pageRead': {
          const { result } = message;
          let response: PageReadResponse;
          if ('denied' in result) {
            response = { denied: result.denied };
          } else {
            const uploaded = await upload(result.capture);
            response = uploaded
              ? { pageCaptureId: uploaded.id }
              : { denied: 'The page could not be captured.' };
          }
          deliver((h) => h.pageRead(message.approvalId, response));
          return;
        }
      }
    },
    [deliver, upload],
  );

  const onShellMessageRef = useRef(onShellMessage);
  useEffect(() => {
    onShellMessageRef.current = onShellMessage;
  }, [onShellMessage]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (portRef.current || event.source !== window.parent) return;
      if (window.parent === window) return;
      if (!allowAnyParentOrigin && !event.origin.startsWith('moz-extension:')) {
        return;
      }
      const hello = parseShellMessage(event.data);
      const port = event.ports[0];
      if (hello?.type !== 'hello' || !port) return;

      portRef.current = port;
      setIsPrivate(hello.private);
      port.onmessage = (e) => {
        const message = parseShellMessage(e.data);
        if (message && message.type !== 'hello') {
          void onShellMessageRef.current(message);
        }
      };
      port.postMessage({ v: 1, type: 'ready', chatId: chatId ?? null });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [allowAnyParentOrigin, chatId]);

  const bridge = useMemo<EmbedBridge>(
    () => ({
      isPrivate,
      tab,
      attachment,
      setAttachment,
      post,
      setHandlers,
    }),
    [isPrivate, tab, attachment, post, setHandlers],
  );

  return (
    <EmbedBridgeContext.Provider value={bridge}>
      {children}
    </EmbedBridgeContext.Provider>
  );
}
