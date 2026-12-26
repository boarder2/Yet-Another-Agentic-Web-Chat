'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from 'react';
import {
  reduceStreamEvent,
  initialChatStreamState,
  sweepStatus,
  type ChatStreamState,
  type StreamAction,
} from '@/lib/streaming/reducer';
import {
  normalizeStreamEvent,
  type UnknownStreamEvent,
} from '@/lib/streaming/events';
import type { StreamEffect } from '@/lib/streaming/effects';
import type {
  Message,
  File,
  ImageAttachment,
  PendingExecution,
  PendingQuestion,
  PendingEditApproval,
  PendingSkillEditApproval,
  PendingScheduleChangeApproval,
  PendingMonitorChangeApproval,
  PendingMcpApproval,
} from '@/lib/streaming/chatState';
import type { MonitorChangeApprovalPayload } from '@/lib/monitors/changes';
// The chat message vocabulary is defined once in the streaming module; re-export
// the app-facing types so existing `@/components/ChatWindow` importers resolve.
export type {
  Message,
  File,
  ImageAttachment,
  ModelStats,
  TokenUsage,
  CompactionData,
} from '@/lib/streaming/chatState';
import {
  PANEL_SELECTION_KEY,
  isPanelSelectionReady,
  type PanelSelection,
} from '@/lib/panel/panelSelection';
import { ChartSpecContext } from '@/lib/chart/ChartSpecContext';
import { ArtifactViewerContext } from '@/lib/artifacts/ArtifactViewerContext';
import { useArtifactBridge } from '@/lib/artifacts/ArtifactBridgeContext';
import {
  useEmbedBridge,
  type EmbedStart,
  type PageReadResponse,
} from '@/lib/browserExtension/EmbedBridgeProvider';
import {
  pageReadRequest,
  type PageReadRequest,
} from '@/lib/browserExtension/protocol';
import type { PageCaptureRef } from '@/lib/hooks/api/usePageCaptures';
import ArtifactPanel from './Artifacts/ArtifactPanel';
import { useArtifactPanel } from './Artifacts/useArtifactPanel';
import { ChartSpec, ChartSpecSchema } from '@/lib/chart/chartSpec';
import ChatActions from './ChatActions';
import Chat from './Chat';
import EmptyChat from './EmptyChat';
import MonitorChatBar from './Monitors/MonitorChatBar';
import CheckTranscriptBanner from './Monitors/CheckTranscriptBanner';
import { WORKSPACE_HEADER_HEIGHT } from './Workspaces/WorkspaceChatHeader';
import crypto from 'crypto';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { qk } from '@/lib/api/keys';
import { apiFetch, clientFetch } from '@/lib/api/client';
import { DEFAULT_TAB_TITLE } from '@/lib/tabTitle';
import type { ActiveRunsData } from '@/lib/hooks/api/useActiveRuns';
import { useMarkChatSeen } from '@/lib/hooks/api/useActiveRuns';
import { useSkills } from '@/lib/hooks/api/useSkills';
import { useMonitor } from '@/lib/hooks/api/useMonitors';
import { monitorActivityKey } from '@/lib/monitors/display';
import { useSearchParams, useRouter } from 'next/navigation';
import { getSuggestions } from '@/lib/actions';
import { SKILL_TOKEN_SCAN_REGEX } from '@/lib/skills/validation';
import { Radar, Settings } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { ListEmptyState, ListLoading } from '@/components/ui/List';
import { useSettingsModal } from '@/components/settings/SettingsModalProvider';
import { subscribeSettingsHydrated } from '@/lib/settings/persist';
import NextError from 'next/error';
import {
  useLocalStorageBoolean,
  useLocalStorageString,
  writeLocalStorageBatch,
} from '@/lib/hooks/useLocalStorage';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/models/presets';
import { placeCompactionMarkers } from '@/lib/utils/compactionMarkers';
import { isReasoningEffort } from '@/lib/providers/reasoningEffort';

interface ChatModelProvider {
  name: string;
  provider: string;
}

const SEND_LOCATION_KEY = 'personalization.sendLocationEnabled';
const SEND_PROFILE_KEY = 'personalization.sendProfileEnabled';

/**
 * The assistant row a run writes: the first after its user message. Rows a
 * writer inserts mid-run (a monitor's updates and notices) can follow it.
 */
function runAssistantIndex(messages: Message[], userMessageId: string) {
  const userIdx = messages.findIndex((m) => m.messageId === userMessageId);
  if (userIdx === -1)
    return messages.findLastIndex((m) => m.role === 'assistant');
  return messages.findIndex((m, i) => i > userIdx && m.role === 'assistant');
}

const checkConfig = async (
  setChatModelProvider: (provider: ChatModelProvider) => void,
  setIsConfigReady: (ready: boolean) => void,
  setHasError: (hasError: boolean) => void,
  onOpenApiKeys: () => void,
) => {
  try {
    const providers = await clientFetch(`/api/models`, {
      headers: { 'Content-Type': 'application/json' },
    }).then(async (res) => {
      if (!res.ok)
        throw new Error(
          `Failed to fetch models: ${res.status} ${res.statusText}`,
        );
      return res.json();
    });

    const chatModelProviders = providers.chatModelProviders ?? {};
    // Read only now, with no await before the write below: settings that load
    // during the request must not be replaced by the default.
    let chatModel = localStorage.getItem('chatModel');
    let chatModelProvider = localStorage.getItem('chatModelProvider');
    const hasPersistedSelection =
      chatModel !== null || chatModelProvider !== null;

    // Only an entirely absent selection receives a first-model default. A
    // persisted reference that no longer exists remains visible to the caller
    // and is rejected by the server rather than being silently rewritten.
    if (!hasPersistedSelection) {
      const providerKeys = Object.keys(chatModelProviders);
      const firstProvider = providerKeys.find(
        (provider) => Object.keys(chatModelProviders[provider]).length > 0,
      );
      if (!firstProvider) {
        toast.error('No chat models available', {
          action: { label: 'Open settings', onClick: onOpenApiKeys },
        });
        return setHasError(true);
      }
      const firstModel = Object.keys(chatModelProviders[firstProvider])[0];
      if (!firstModel) {
        toast.error('No chat models available', {
          action: { label: 'Open settings', onClick: onOpenApiKeys },
        });
        return setHasError(true);
      }
      chatModelProvider = firstProvider;
      chatModel = firstModel;
      localStorage.setItem('chatModel', firstModel);
      localStorage.setItem('chatModelProvider', firstProvider);
    }

    setChatModelProvider({
      name: chatModel ?? '',
      provider: chatModelProvider ?? '',
    });

    setIsConfigReady(true);
  } catch (err) {
    console.error('An error occurred while checking the configuration:', err);
    setIsConfigReady(false);
    setHasError(true);
  }
};

type MonitorLink = { id: string; role: 'main' | 'check' };

/** Whether the server kept `content` as `messageId`, for a send that failed. */
const isMessageSaved = async (
  chatId: string,
  messageId: string,
  content: string,
) => {
  try {
    const data = await apiFetch<{
      messages: { messageId: string; content: string }[];
    }>(`/api/chats/${chatId}`);
    return data.messages.some(
      (m) => m.messageId === messageId && m.content === content,
    );
  } catch {
    return false;
  }
};

const loadMessages = async (
  chatId: string,
  setMessages: (messages: Message[]) => void,
  setIsMessagesLoaded: (loaded: boolean) => void,
  setFocusMode: (mode: string) => void,
  setNotFound: (notFound: boolean) => void,
  setFiles: (files: File[]) => void,
  setFileIds: (fileIds: string[]) => void,
  setIsPrivateSession?: (isPrivate: boolean) => void,
  setPinned?: (pinned: boolean) => void,
  setSelectedWorkspaceId?: (id: string | null) => void,
  setLoading?: (loading: boolean) => void,
  setTitle?: (title: string) => void,
): Promise<{
  activeRunMessageId?: string;
  activeRunStatus?: string | null;
  workspaceId?: string | null;
  loadedMessages?: Message[];
  /** A finished run the user hasn't seen — drives mark-seen and load scroll. */
  unread?: boolean;
  /** The monitor the chat belongs to, as its main chat or one of its checks. */
  monitor?: MonitorLink | null;
}> => {
  const res = await clientFetch(`/api/chats/${chatId}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
    },
  });

  if (res.status === 404) {
    setNotFound(true);
    setIsMessagesLoaded(true);
    return {};
  }

  const data = await res.json();

  const messages = data.messages.map((msg: unknown) => {
    return {
      ...(msg as Record<string, unknown>),
      ...JSON.parse((msg as Record<string, string>).metadata),
    };
  }) as Message[];

  // Each compaction is stored as a 'compaction' role row in the DB with metadata
  // containing positionId (the row id the marker follows).
  type RawMsg = Message & {
    id?: number;
    compactedUpTo?: number;
    positionId?: number;
    compactedMessageCount?: number;
    tokensBefore?: number;
    tokensAfter?: number;
    compactedAt?: string;
  };
  const rawMessages = messages as RawMsg[];

  const markers: { pos: number; marker: Message }[] = [];
  for (const row of rawMessages) {
    if (row.role !== 'compaction') continue;
    // Use positionId if available (last message at compact time), otherwise
    // fall back to compactedUpTo (last compacted message id).
    const pos = row.positionId ?? row.compactedUpTo ?? -1;
    const marker: Message = {
      messageId: row.messageId,
      chatId,
      createdAt: new Date(row.compactedAt || Date.now()),
      content: row.content,
      role: 'compaction',
      compaction: {
        summary: row.content,
        compactedMessageCount: row.compactedMessageCount || 0,
        tokensBefore: row.tokensBefore || 0,
        tokensAfter: row.tokensAfter || 0,
        compactedAt: row.compactedAt || '',
      },
    };
    markers.push({ pos, marker });
  }

  const finalMessages: Message[] = placeCompactionMarkers(
    rawMessages.filter((msg) => msg.role !== 'compaction'),
    markers,
  );

  const unread =
    data.chat.lastRunViewed === 0 && data.chat.lastRunStatus != null;

  // The chat's active-run marker is durable; assistant-row metadata is only a
  // render snapshot and can lag while a tool is the latest persisted event.
  // Normalize the trailing assistant row from that marker so attachToRun and
  // the composer continue to show the run as live after a remount.
  if (
    data.chat.activeRunMessageId &&
    data.chat.activeRunStatus !== 'awaiting_user'
  ) {
    const i = runAssistantIndex(finalMessages, data.chat.activeRunMessageId);
    if (i !== -1)
      finalMessages[i] = { ...finalMessages[i], runStatus: 'running' };
  }
  setMessages(finalMessages);

  // If a run is still active (e.g. we just remounted onto /c/[chatId] right
  // after firing off the first message), flip loading on in the same batch as
  // setMessages. attachToRun does this too, but it runs a microtask later — by
  // then the partial assistant row has already rendered its "completed" footer
  // (rewrite/images/videos/related), causing a visible flicker before loading
  // hides it again.
  const hasRunningAssistantRow = finalMessages.some(
    (m) => m.role === 'assistant' && m.runStatus === 'running',
  );
  if (setLoading && data.chat.activeRunMessageId && hasRunningAssistantRow) {
    setLoading(true);
  }

  console.debug(new Date(), 'app:messages_loaded');

  // The DB title is authoritative (auto-generated or renamed); fall back to the
  // first message only for a title-less legacy row.
  const chatTitle = data.chat.title || messages[0]?.content || '';
  if (setTitle) setTitle(chatTitle);

  const files = data.chat.files.map((file: Record<string, string>) => {
    return {
      fileName: file.name,
      fileExtension: file.name.split('.').pop(),
      fileId: file.fileId,
    };
  });

  setFiles(files);
  setFileIds(files.map((file: File) => file.fileId));

  setFocusMode(data.chat.focusMode);
  if (setIsPrivateSession) {
    setIsPrivateSession(data.chat.isPrivate === 1);
  }
  if (setPinned) {
    setPinned(data.chat.pinned === 1);
  }
  if (setSelectedWorkspaceId) {
    setSelectedWorkspaceId(data.chat.workspaceId ?? null);
  }
  setIsMessagesLoaded(true);
  return {
    activeRunMessageId: data.chat.activeRunMessageId ?? undefined,
    activeRunStatus: data.chat.activeRunStatus ?? null,
    workspaceId: data.chat.workspaceId ?? null,
    loadedMessages: finalMessages,
    unread,
    monitor: data.chat.monitorId
      ? { id: data.chat.monitorId, role: data.chat.monitorRole }
      : null,
  };
};

// Carries the first message across the home → workspace navigation. When a new
// chat is started from a non-workspace route with a workspace selected, the
// home instance stashes the send here and routes to the workspace's /c/new
// page; the shell-wrapped instance there picks it up and performs the actual
// send, so the chat mounts inside the workspace shell with no bare-chat flash.
let pendingWorkspaceFirstSend: {
  message: string;
  images?: ImageAttachment[];
  onRejected?: (error: string) => string;
} | null = null;

// Fields of ChatStreamState that affect what is rendered. A reducer transition
// that touches none of these (response-token and nested widget-token buffering)
// skips the re-render, matching the old handler's every-5-tokens commit cadence.
const RENDER_KEYS = [
  'messages',
  'liveModelStats',
  'liveContextGrew',
  'gatheringSources',
  'todoItems',
  'pendingSteers',
  'steerable',
  'pendingExecutions',
  'pendingQuestions',
  'pendingEditApprovals',
  'pendingSkillEditApprovals',
  'pendingScheduleChangeApprovals',
  'pendingMonitorChangeApprovals',
  'pendingMcpApprovals',
  'chartSpecsByMessage',
] as const satisfies readonly (keyof ChatStreamState)[];

const ChatWindow = ({
  id,
  workspaceId,
  tabTitle = DEFAULT_TAB_TITLE,
}: {
  id?: string;
  workspaceId?: string;
  /** The tab title of the page hosting this window, used while it shows no chat. */
  tabTitle?: string;
}) => {
  const searchParams = useSearchParams();
  const router = useRouter();
  const initialMessage = searchParams.get('q');
  const queryClient = useQueryClient();
  const { openSettings } = useSettingsModal();
  // Set inside the browser extension's sidebar (`/embed/chat`).
  const embed = useEmbedBridge();

  // Write-through for the MCP approval "Always allow" action: atomically merge
  // { [toolName]: { approval: 'never' } } into the server's toolConfig (server
  // does the json_patch merge — no read-modify-write race) so the tool auto-runs
  // on subsequent calls. Best-effort; failures toast but never block the
  // in-flight approval.
  const persistMcpAlwaysAllow = useCallback(
    async (serverId: string, toolName: string) => {
      try {
        await apiFetch(`/api/mcp/servers/${serverId}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            toolConfigPatch: { [toolName]: { approval: 'never' } },
          }),
        });
        // qk.mcpServers is a prefix of qk.mcpServer/qk.mcpServerTools, so this
        // invalidates the detail + tools queries too.
        queryClient.invalidateQueries({ queryKey: qk.mcpServers });
        toast.success(`Auto-run enabled for ${toolName}`);
      } catch {
        toast.error(`Couldn't save auto-run setting for ${toolName}`);
      }
    },
    [queryClient],
  );

  const [chatId, setChatId] = useState<string | undefined>(id);
  const [newChatCreated, setNewChatCreated] = useState(false);
  // Single source of truth for the chat title (DB `chats.title`). Drives the tab
  // title, the in-chat header, and export filenames; updated live by the
  // auto-title `setChatTitle` effect and by manual rename.
  const [title, setTitle] = useState('');

  // The tab title is this window's to own while it is the chat on screen: a
  // new chat swaps the URL with history.replaceState, so returning to an
  // already-mounted page changes no route tree and Next applies no metadata —
  // without this effect nothing else would put the page title back.
  useEffect(() => {
    document.title = title || tabTitle;
  }, [title, tabTitle]);

  const [chatModelProvider, setChatModelProvider] = useState<ChatModelProvider>(
    {
      name: '',
      provider: '',
    },
  );

  // Note: embedding and system models are only selectable in Settings (the
  // embedding model is a system-level setting resolved server-side from the DB);
  // we read the chat model from localStorage at send time.

  const [isConfigReady, setIsConfigReady] = useState(false);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    // checkConfig treats a missing chatModel/chatModelProvider in localStorage
    // as "unconfigured" and picks a fallback provider, persisting it back. Until
    // DB→localStorage hydration completes, an empty cache doesn't mean
    // unconfigured — it means not-yet-synced — so wait for hydration first;
    // otherwise this races hydrateSettingsFromDb and can permanently overwrite
    // the real selection with the wrong fallback.
    return subscribeSettingsHydrated(() => {
      checkConfig(setChatModelProvider, setIsConfigReady, setHasError, () =>
        openSettings('api-keys'),
      );
    });
  }, [openSettings]);

  const [loading, setLoading] = useState(false);
  const [scrollTrigger, setScrollTrigger] = useState(0);
  // Declared ahead of `runEffect`, which opens the panel on `openArtifact`.
  const artifactPanel = useArtifactPanel();

  // History's Artifacts tab links here with ?artifact=<id>; open the panel on
  // mount (ChatWindow is keyed per chat, so this fires on navigation with it).
  useEffect(() => {
    const id = searchParams.get('artifact');
    if (id) artifactPanel.open(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Consolidated stream state: one reducer transition per wire event, shared by
  // the live-send and reconnect/attach paths. `streamStateRef` is the
  // synchronous source of truth (the async stream loop reads it between
  // dispatches); `streamState` mirrors it for rendering.
  const [streamState, setStreamState] = useState<ChatStreamState>(
    initialChatStreamState,
  );
  const streamStateRef = useRef<ChatStreamState>(streamState);

  const applyStreamState = useCallback(
    (updater: (prev: ChatStreamState) => ChatStreamState) => {
      const next = updater(streamStateRef.current);
      streamStateRef.current = next;
      setStreamState(next);
    },
    [],
  );
  // Field-level setter that keeps the ref and rendered state in lock-step, so
  // the non-stream callers (initial load, seeds, optimistic approval answers)
  // can update one slice of stream state with the familiar setState signature.
  const setField = useCallback(
    <K extends keyof ChatStreamState>(
      key: K,
      value: SetStateAction<ChatStreamState[K]>,
    ) =>
      applyStreamState((s) => ({
        ...s,
        [key]:
          typeof value === 'function'
            ? (value as (p: ChatStreamState[K]) => ChatStreamState[K])(s[key])
            : value,
      })),
    [applyStreamState],
  );

  const {
    messages,
    liveModelStats,
    liveContextGrew,
    gatheringSources,
    todoItems,
    pendingSteers,
    steerable,
    pendingExecutions,
    pendingQuestions,
    pendingEditApprovals,
    pendingSkillEditApprovals,
    pendingScheduleChangeApprovals,
    pendingMonitorChangeApprovals,
    pendingMcpApprovals,
    chartSpecsByMessage,
  } = streamState;

  // Non-stream message writes (initial load, rewrite/delete, suggestions) fold
  // through the reducer's `set_messages` action, keeping one write path for the
  // consolidated messages slice.
  const setMessages = useCallback(
    (v: SetStateAction<Message[]>) =>
      applyStreamState(
        (s) =>
          reduceStreamEvent(s, {
            type: 'set_messages',
            updater:
              typeof v === 'function'
                ? (v as (prev: Message[]) => Message[])
                : () => v,
          }).state,
      ),
    [applyStreamState],
  );
  const setPendingExecutions = (
    v: SetStateAction<Record<string, PendingExecution[]>>,
  ) => setField('pendingExecutions', v);
  const setPendingQuestions = (
    v: SetStateAction<Record<string, PendingQuestion[]>>,
  ) => setField('pendingQuestions', v);
  const setPendingEditApprovals = (
    v: SetStateAction<Record<string, PendingEditApproval[]>>,
  ) => setField('pendingEditApprovals', v);
  const setPendingMcpApprovals = (
    v: SetStateAction<Record<string, PendingMcpApproval[]>>,
  ) => setField('pendingMcpApprovals', v);
  const setChartSpecsByMessage = (
    v: SetStateAction<Record<string, Record<string, ChartSpec>>>,
  ) => setField('chartSpecsByMessage', v);

  const [compacting, setCompacting] = useState(false);
  // Text the stream hands back to the composer (undelivered steers).
  const [composerDraft, setComposerDraft] = useState<{ text: string }>();

  const [files, setFiles] = useState<File[]>([]);
  const [fileIds, setFileIds] = useState<string[]>([]);

  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);

  const [imageCapable] = useLocalStorageBoolean('imageCapable', false);

  const [focusMode, setFocusMode] = useState('webSearch');
  const [systemPromptIds, setSystemPromptIds] = useState<string[]>([]);
  const [selectedMethodologyId, setSelectedMethodologyId] = useState<
    string | null
  >(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(
    () => workspaceId ?? searchParams.get('workspace'),
  );

  // Enabled user skills for slash-command invocation and autocomplete
  const { data: enabledSkills = [] } = useSkills(selectedWorkspaceId, true);
  const enabledUserSkillNames = useMemo(
    () => new Set(enabledSkills.map((s) => s.name)),
    [enabledSkills],
  );

  const [isMessagesLoaded, setIsMessagesLoaded] = useState(false);

  const [notFound, setNotFound] = useState(false);

  const [isPrivateSession, setIsPrivateSession] = useState(
    () => searchParams.get('private') === '1',
  );

  // On a brand-new chat the private toggle navigates by flipping the ?private=
  // query param. useState's initializer only runs on mount, so sync the state
  // from the URL on those navigations. Restrict to before the first send: an
  // existing chat (id set) gets its flag from the DB via loadMessages, and once
  // a message is sent the URL is replaced without the param (see history
  // .replaceState below), which must not clear an active private session.
  const privateParam = searchParams.get('private') === '1';
  const [prevPrivateParam, setPrevPrivateParam] = useState(privateParam);
  if (privateParam !== prevPrivateParam) {
    setPrevPrivateParam(privateParam);
    if (id === undefined && messages.length === 0) {
      setIsPrivateSession(privateParam);
    }
  }

  // A private window's sidebar starts private chats (told by the bridge's
  // handshake, which lands after mount).
  const embedPrivate = !!embed?.isPrivate;
  const [prevEmbedPrivate, setPrevEmbedPrivate] = useState(embedPrivate);
  if (embedPrivate !== prevEmbedPrivate) {
    setPrevEmbedPrivate(embedPrivate);
    if (embedPrivate && id === undefined) setIsPrivateSession(true);
  }

  const [pinned, setPinned] = useState(false);
  const [monitorLink, setMonitorLink] = useState<MonitorLink | null>(null);
  const { data: monitor } = useMonitor(monitorLink?.id);

  // Default to all-false so capability-gated UI stays hidden until the
  // config response arrives. Showing and then hiding would flash.
  const [searchCapabilitiesRegular, setSearchCapabilitiesRegular] = useState<{
    web: boolean;
    images: boolean;
    videos: boolean;
    autocomplete: boolean;
  }>({ web: false, images: false, videos: false, autocomplete: false });
  const [searchCapabilitiesPrivate, setSearchCapabilitiesPrivate] = useState<{
    web: boolean;
    images: boolean;
    videos: boolean;
    autocomplete: boolean;
  }>({ web: false, images: false, videos: false, autocomplete: false });

  useEffect(() => {
    let cancelled = false;
    clientFetch('/api/config')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (data.searchCapabilitiesRegular) {
          setSearchCapabilitiesRegular(data.searchCapabilitiesRegular);
        }
        if (data.searchCapabilitiesPrivate) {
          setSearchCapabilitiesPrivate(data.searchCapabilitiesPrivate);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const [sendLocation, setSendLocation] = useLocalStorageBoolean(
    SEND_LOCATION_KEY,
    false,
  );
  const [sendPersonalization, setSendPersonalization] = useLocalStorageBoolean(
    SEND_PROFILE_KEY,
    false,
  );
  const [personalizationLocation] = useLocalStorageString(
    'personalization.location',
    '',
  );
  const [personalizationAbout] = useLocalStorageString(
    'personalization.about',
    '',
  );

  useEffect(() => {
    if (personalizationLocation.trim() === '' && sendLocation) {
      setSendLocation(false);
    }
  }, [personalizationLocation, sendLocation, setSendLocation]);

  useEffect(() => {
    if (personalizationAbout.trim() === '' && sendPersonalization) {
      setSendPersonalization(false);
    }
  }, [personalizationAbout, sendPersonalization, setSendPersonalization]);

  // Aborts the in-flight run/attach stream fetch. On unmount we abort it so the
  // server-side subscriber is dropped immediately: run completion then sees no
  // live subscriber and correctly leaves the thread unread. Without this the
  // reader loop keeps the request open after navigation, making the run look
  // "still watched" and marking it read.
  const streamAbortRef = useRef<AbortController | null>(null);
  // Set while a send awaits the server's answer; `hidden` records that the tab
  // was hidden meanwhile.
  const pendingSendRef = useRef<{ hidden: boolean } | null>(null);
  // The active run's user message id (run key). Tracked so resume-submit
  // handlers can re-attach to the stream after answering an approval — needed
  // when the run was reconstructed (server restart / hub eviction) and no live
  // subscription exists, otherwise the resumed response never streams to the
  // client and the Stop button never appears.
  const activeRunMessageIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  // Utility: read a newline-delimited JSON stream and dispatch each object to handler.
  const readStream = async (
    reader: ReadableStreamDefaultReader<Uint8Array>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handler: (data: Record<string, any>) => Promise<void> | void,
  ) => {
    const decoder = new TextDecoder('utf-8');
    let partialChunk = '';
    while (true) {
      let value: Uint8Array | undefined;
      let done: boolean;
      try {
        ({ value, done } = await reader.read());
      } catch (err) {
        // Aborted on unmount/navigation — stop quietly; the run continues
        // server-side and the unread state is settled at completion.
        if (err instanceof DOMException && err.name === 'AbortError') return;
        throw err;
      }
      if (done) break;
      partialChunk += decoder.decode(value, { stream: true });
      try {
        const lines = partialChunk.split('\n');
        for (const line of lines) {
          if (!line.trim()) continue;
          const json = JSON.parse(line);
          await handler(json);
        }
        partialChunk = '';
      } catch (_error) {
        console.warn('Incomplete JSON, waiting for next chunk...');
      }
    }
  };

  // messageEnd asks (via a fetchSuggestions effect) for follow-up suggestions on
  // a completed, sourced answer that has none yet.
  const fetchSuggestions = async (messageId: string) => {
    if (localStorage.getItem('autoSuggestions') === 'false') return;
    const msgs = streamStateRef.current.messages;
    const target = msgs.find((m) => m.messageId === messageId);
    if (
      target?.role === 'assistant' &&
      target.sources &&
      target.sources.length > 0 &&
      !target.suggestions
    ) {
      const suggestions = await getSuggestions(msgs);
      setMessages((prev) =>
        prev.map((m) =>
          m.messageId === messageId ? { ...m, suggestions } : m,
        ),
      );
    }
  };

  // Latest-ref to attachToRun (declared below) for the follow-up turn effect.
  const attachToRunRef = useRef<(userMessageId: string) => void>(() => {});

  // Interpret one reducer effect. The reducer stays pure; every side effect it
  // requests is performed here.
  const runEffect = (effect: StreamEffect) => {
    switch (effect.kind) {
      case 'toastError':
        toast.error(effect.message);
        break;
      case 'setLoading':
        setLoading(effect.value);
        break;
      case 'bumpScroll':
        setScrollTrigger((prev) => prev + 1);
        break;
      case 'invalidateActiveRuns':
        queryClient.invalidateQueries({ queryKey: qk.activeRuns });
        break;
      case 'invalidateFiles':
        queryClient.invalidateQueries({ queryKey: qk.files(effect.scope) });
        break;
      case 'refreshSkills':
        queryClient.invalidateQueries({ queryKey: qk.skillsRoot });
        break;
      case 'openArtifact':
        artifactPanel.open(effect.artifactId, effect.version);
        break;
      case 'invalidateArtifacts':
        // The chat's list and the written artifact's version list both went
        // stale; both hang off `qk.artifactsRoot`, so one prefix invalidation
        // covers both.
        if (effect.chatId === chatId) {
          queryClient.invalidateQueries({ queryKey: qk.artifactsRoot });
        }
        break;
      case 'fetchSuggestions':
        void fetchSuggestions(effect.messageId);
        break;
      case 'restoreDraft':
        setComposerDraft({ text: effect.text });
        break;
      case 'attachRun':
        // The reducer already appended the run's placeholder row; the attach
        // supersedes the previous run's closing stream.
        attachToRunRef.current(effect.userMessageId);
        break;
      case 'requestPageRead':
        // Outside the embed nothing can answer; the card says where to.
        embed?.post({
          v: 1,
          type: 'requestPageRead',
          approvalId: effect.approvalId,
          reason: effect.reason,
          mode: effect.mode,
        });
        break;
      case 'setChatTitle':
        // Only the open chat's live title updates in place; the sidebar row is
        // refreshed via the invalidation below regardless.
        if (effect.chatId === chatId) {
          setTitle(effect.title);
        }
        queryClient.invalidateQueries({ queryKey: qk.chatsInfiniteRoot });
        break;
    }
  };

  // One dispatch for every wire event (live send + reconnect/attach). Updates
  // the ref synchronously so the stream loop's next read sees this transition,
  // mirrors it into React state for rendering, then runs the reducer's effects.
  const dispatch = (action: StreamAction | UnknownStreamEvent) => {
    const prev = streamStateRef.current;
    // Unknown/unhandled wire types fall through the reducer's default (no-op).
    const { state, effects } = reduceStreamEvent(prev, action as StreamAction);
    streamStateRef.current = state;
    if (RENDER_KEYS.some((k) => prev[k] !== state[k])) setStreamState(state);
    for (const effect of effects) runEffect(effect);
  };

  // Attach to an already-running run (e.g. after a page refresh).
  // The partial assistant row is already loaded in `messages`; we replay
  // the event buffer from the server and tail live events.
  const attachToRun = async (
    userMessageId: string,
    loadedMessages?: Message[],
  ) => {
    activeRunMessageIdRef.current = userMessageId;
    const msgs = loadedMessages ?? streamStateRef.current.messages;
    const partialMsg = msgs.find(
      (m) => m.role === 'assistant' && m.runStatus === 'running',
    );
    if (!partialMsg) return; // No running row — might already be interrupted

    const aiMessageId = partialMsg.messageId;

    setLoading(true);
    // Seed the reducer for the reconnect/attach path: replay stays gated until
    // the server's `replay_complete` sentinel (the seeded content already bakes
    // in the replayed events), then live post-resume tokens append.
    dispatch({
      type: 'stream_started',
      mode: 'attach',
      chatId,
      aiMessageId,
      seedContent: partialMsg.content ?? '',
    });

    streamAbortRef.current?.abort();
    const abortController = new AbortController();
    streamAbortRef.current = abortController;

    let res: Response;
    try {
      res = await clientFetch(
        `/api/chat/runs/${userMessageId}/stream?from=0&chatId=${chatId}`,
        { signal: abortController.signal },
      );
    } catch {
      // A superseding attach (e.g. StrictMode double-invoke or a rapid
      // re-subscribe) or an unmount aborted this fetch. The newer attach now
      // owns the loading state, so don't clear it here — doing so would leave
      // the resumed run streaming with no Stop button or loading indicators.
      if (abortController.signal.aborted) return;
      setLoading(false);
      return;
    }
    if (abortController.signal.aborted) return;
    if (!res.body) {
      setLoading(false);
      return;
    }
    const reader = res.body.getReader();

    await readStream(reader, (data) => dispatch(normalizeStreamEvent(data)));
    // Stream finished — drop the completed controller so a later tab-hide
    // doesn't treat it as an in-flight run (see the send path for details).
    if (streamAbortRef.current === abortController) {
      streamAbortRef.current = null;
    }
  };

  useEffect(() => {
    attachToRunRef.current = (userMessageId) => void attachToRun(userMessageId);
  });

  // Re-subscribe to the active run after answering an approval. Needed when the
  // run was reconstructed (server restart / hub eviction): no live SSE
  // subscription exists, so without this the resumed response never streams to
  // the client and the Stop button never appears. Re-marks the run's assistant
  // row as running (a prior `gone` cleared it) and re-opens the stream.
  const reattachToActiveRun = () => {
    const runMsgId = activeRunMessageIdRef.current;
    if (!runMsgId) return;
    const runIdx = runAssistantIndex(streamStateRef.current.messages, runMsgId);
    if (runIdx === -1) return;
    const msgs = streamStateRef.current.messages.map((m, i) =>
      i === runIdx ? { ...m, runStatus: 'running' as const } : m,
    );
    setMessages(msgs);
    attachToRun(runMsgId, msgs);
  };

  // Accept/reject approvals: settle the card, then resume the paused run.
  const decideApproval = async (
    slice:
      | 'pendingSkillEditApprovals'
      | 'pendingScheduleChangeApprovals'
      | 'pendingMonitorChangeApprovals',
    failure: string,
    approvalId: string,
    decision: 'accept' | 'reject',
    freeformText?: string,
  ) => {
    applyStreamState((s) => ({
      ...s,
      [slice]: sweepStatus<{ approvalId: string }>(
        s[slice],
        (a) => a.approvalId === approvalId,
        decision === 'reject' ? 'rejected' : 'accepted',
      ),
    }));
    try {
      const res = await clientFetch('/api/chat/runs/resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approvalId,
          response: { decision, freeformText },
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      reattachToActiveRun();
    } catch {
      toast.error(failure);
    }
  };

  // Background-unread: while a run is streaming, a backgrounded tab keeps its
  // fetch open, so the server still counts this client as "watching" and marks
  // the run read on completion. Drop the live stream when the tab is hidden
  // (same abort-the-fetch mechanism as the navigation cleanup above, see
  // streamAbortRef) so a run that finishes while hidden correctly stays unread.
  // On return, soft-reload from the DB to pick up whatever streamed while we
  // were disconnected, re-attaching if the run is still in flight.
  const markSeen = useMarkChatSeen();
  const suspendedForHiddenRef = useRef(false);
  // Latest-ref for the resume logic so the once-registered listener always runs
  // against the current closures — chatId is state and is assigned only after
  // the first send on a brand-new chat, so a value captured at mount would be
  // undefined and the resume would silently bail.
  const resumeFromHiddenRef = useRef<() => void>(() => {});
  // Refresh the closure after every render so it captures the current chatId.
  useEffect(() => {
    resumeFromHiddenRef.current = () => {
      if (!chatId) return;
      loadMessages(
        chatId,
        setMessages,
        setIsMessagesLoaded,
        setFocusMode,
        setNotFound,
        setFiles,
        setFileIds,
        setIsPrivateSession,
        setPinned,
        setSelectedWorkspaceId,
        setLoading,
        setTitle,
      )
        .then(({ activeRunMessageId, loadedMessages } = {}) => {
          if (activeRunMessageId) {
            attachToRun(activeRunMessageId, loadedMessages);
          } else {
            // Finished while hidden — clear the spinner the aborted stream left
            // on and mark the chat seen now that the user is looking at the
            // result. (The server only auto-marks seen when a subscriber was
            // connected at completion; we deliberately disconnected on hide, so
            // do it here.)
            setLoading(false);
            markSeen.mutate(chatId);
          }
        })
        .catch((err) => {
          // A failed reload (network blip on wake, server error) must still
          // clear the spinner the aborted stream left behind, or it hangs
          // forever; leave the chat unseen so the next visit retries.
          console.error('Resume-from-hidden reload failed:', err);
          setLoading(false);
        });
    };
  });
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // Disconnecting an unanswered send would miss its rejection.
        if (pendingSendRef.current) {
          pendingSendRef.current.hidden = true;
          return;
        }
        const ac = streamAbortRef.current;
        if (ac && !ac.signal.aborted) {
          ac.abort();
          suspendedForHiddenRef.current = true;
        }
        return;
      }
      if (!suspendedForHiddenRef.current) return;
      suspendedForHiddenRef.current = false;
      resumeFromHiddenRef.current();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () =>
      document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  // A monitor posts to its main chat on its own (updates, notices,
  // proposals). Reload once its activity moves on, but never mid-run: the
  // key is only taken as seen while idle, so a change during a run reloads
  // after it.
  const monitorActivity =
    monitorLink?.role === 'main' && monitor
      ? monitorActivityKey(monitor)
      : null;
  const seenMonitorActivity = useRef<string | null>(null);
  useEffect(() => {
    if (!monitorActivity || loading) return;
    if (
      seenMonitorActivity.current !== null &&
      seenMonitorActivity.current !== monitorActivity
    )
      resumeFromHiddenRef.current();
    seenMonitorActivity.current = monitorActivity;
  }, [monitorActivity, loading]);

  // One-time mount init: either load an existing chat or establish a fresh
  // chat id. The synchronous setState in the new-chat branch is intentional
  // initialization, not a render-driven update.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (
      chatId &&
      !newChatCreated &&
      !isMessagesLoaded &&
      messages.length === 0
    ) {
      loadMessages(
        chatId,
        setMessages,
        setIsMessagesLoaded,
        setFocusMode,
        setNotFound,
        setFiles,
        setFileIds,
        setIsPrivateSession,
        setPinned,
        setSelectedWorkspaceId,
        setLoading,
        setTitle,
      ).then(
        ({
          activeRunMessageId,
          activeRunStatus,
          workspaceId: chatWorkspaceId,
          loadedMessages,
          unread,
          monitor: link,
        } = {}) => {
          // If a workspace chat was opened on the non-workspace /c/[chatId] route
          // (e.g. a direct deep-link), route to the real workspace URL so it
          // mounts under the workspace layout instead of rendering bare.
          if (!workspaceId && chatWorkspaceId && !embed) {
            router.replace(`/workspaces/${chatWorkspaceId}/c/${chatId}`);
            return;
          }
          setMonitorLink(link ?? null);
          if (activeRunMessageId) {
            attachToRun(activeRunMessageId, loadedMessages);
          } else if (unread) {
            // Opening a finished, unseen run is what clears it: the server only
            // auto-marks seen when a subscriber was connected at completion, so
            // scheduled and background runs arrive here still unread.
            markSeen.mutate(chatId);
          }
          // For awaiting_user runs: directly fetch pending approvals from DB so the
          // input prompts are restored even if the SSE stream is gone (server restart).
          if (activeRunStatus === 'awaiting_user' && chatId) {
            clientFetch(`/api/approvals/pending?chatId=${chatId}`)
              .then((r) => r.json())
              .then(
                (data: {
                  pending?: Array<{
                    approvalId: string;
                    messageId: string;
                    toolKind: string;
                    payload: Record<string, unknown>;
                  }>;
                }) => {
                  if (!data.pending?.length) return;
                  // Bucket key MUST match the SSE-replay path (attachToRun keys
                  // by the running assistant message id, not the user message id
                  // that approval records carry). Using a different key would put
                  // the same approvals in a second bucket, defeating the
                  // questionId dedup below and double-counting the queue.
                  const runningAssistantId = (loadedMessages ?? []).find(
                    (m) => m.role === 'assistant' && m.runStatus === 'running',
                  )?.messageId;
                  // Group the restored approvals by bucket key, then seed each
                  // bucket in one `seed_approvals` reducer action. /api/approvals/
                  // pending is authoritative, so the reducer replaces that
                  // message's list; a concurrent SSE replay dedups by id.
                  const seeds = new Map<
                    string,
                    {
                      questions: PendingQuestion[];
                      executions: PendingExecution[];
                      editApprovals: PendingEditApproval[];
                      skillEditApprovals: PendingSkillEditApproval[];
                      scheduleChangeApprovals: PendingScheduleChangeApproval[];
                      monitorChangeApprovals: PendingMonitorChangeApproval[];
                      mcpApprovals: PendingMcpApproval[];
                      pageReads: PageReadRequest[];
                    }
                  >();
                  const bucket = (msgId: string) => {
                    const b = seeds.get(msgId) ?? {
                      questions: [],
                      executions: [],
                      editApprovals: [],
                      skillEditApprovals: [],
                      scheduleChangeApprovals: [],
                      monitorChangeApprovals: [],
                      mcpApprovals: [],
                      pageReads: [],
                    };
                    seeds.set(msgId, b);
                    return b;
                  };
                  for (const approval of data.pending) {
                    const key = runningAssistantId ?? approval.messageId;
                    const p = approval.payload;
                    if (approval.toolKind === 'ask_user') {
                      bucket(key).questions.push({
                        questionId: approval.approvalId,
                        question: p.question as string,
                        options: p.options as
                          { label: string; description?: string }[] | undefined,
                        multiSelect: p.multiSelect as boolean | undefined,
                        allowFreeformInput: p.allowFreeformInput as
                          boolean | undefined,
                        context: p.context as string | undefined,
                        toolCallId: p.toolCallId as string | undefined,
                        createdAt: p.createdAt as number | undefined,
                        status: 'pending',
                      });
                    } else if (approval.toolKind === 'code_execution') {
                      bucket(key).executions.push({
                        executionId: approval.approvalId,
                        code: p.code as string,
                        description: p.description as string | undefined,
                        toolCallId: p.toolCallId as string | undefined,
                        status: 'pending',
                      });
                    } else if (
                      approval.toolKind === 'workspace_edit' ||
                      approval.toolKind === 'workspace_create'
                    ) {
                      bucket(key).editApprovals.push({
                        approvalId: approval.approvalId,
                        toolCallId: p.toolCallId as string | undefined,
                        action: p.action as 'edit' | 'create',
                        workspaceId: p.workspaceId as string,
                        fileId: p.fileId as string | undefined,
                        file: p.file as string,
                        oldString: p.oldString as string | undefined,
                        newString: p.newString as string | undefined,
                        content: p.content as string | undefined,
                        replaceAll: p.replaceAll as boolean | undefined,
                        occurrences: p.occurrences as number | undefined,
                        workspaceAutoAccept: p.workspaceAutoAccept as boolean,
                        fileAutoAccept: p.fileAutoAccept as number | null,
                        createdAt: p.createdAt as number | undefined,
                        status: 'pending',
                      });
                    } else if (approval.toolKind === 'skill_edit') {
                      bucket(key).skillEditApprovals.push({
                        approvalId: approval.approvalId,
                        toolCallId: p.toolCallId as string | undefined,
                        action: p.action as 'create' | 'update' | 'delete',
                        name: p.name as string,
                        oldDescription: p.oldDescription as string,
                        newDescription: p.newDescription as string,
                        oldContent: p.oldContent as string,
                        newContent: p.newContent as string,
                        scope: p.scope as 'global' | 'workspace',
                        newScope: p.newScope as
                          'global' | 'workspace' | undefined,
                        oldDisableModelInvocation:
                          p.oldDisableModelInvocation as boolean | undefined,
                        disableModelInvocation: p.disableModelInvocation as
                          boolean | undefined,
                        workspaceId: p.workspaceId as string | null | undefined,
                        skillId: p.skillId as string | undefined,
                        createdAt: p.createdAt as number | undefined,
                        status: 'pending',
                      });
                    } else if (approval.toolKind === 'schedule_change') {
                      bucket(key).scheduleChangeApprovals.push({
                        approvalId: approval.approvalId,
                        toolCallId: p.toolCallId as string | undefined,
                        action: p.action as
                          'create' | 'update' | 'delete' | 'run_now',
                        scheduleId: p.scheduleId as string,
                        workflowId: p.workflowId as string,
                        name: p.name as string,
                        prompt: p.prompt as string,
                        cron: p.cron as string,
                        timezone:
                          (p.timezone as string | null | undefined) ?? null,
                        scheduleSummary: p.scheduleSummary as string,
                        chatModel:
                          p.chatModel as PendingScheduleChangeApproval['chatModel'],
                        systemModel:
                          (p.systemModel as PendingScheduleChangeApproval['systemModel']) ??
                          null,
                        enabled: p.enabled as boolean,
                        createdAt: p.createdAt as number | undefined,
                        status: 'pending',
                      });
                    } else if (approval.toolKind === 'monitor_change') {
                      bucket(key).monitorChangeApprovals.push({
                        ...(p as unknown as MonitorChangeApprovalPayload),
                        approvalId: approval.approvalId,
                        status: 'pending',
                      });
                    } else if (approval.toolKind === 'page_read') {
                      bucket(key).pageReads.push(
                        pageReadRequest(approval.approvalId, p),
                      );
                    } else if (approval.toolKind === 'mcp_tool') {
                      bucket(key).mcpApprovals.push({
                        approvalId: approval.approvalId,
                        toolCallId: p.toolCallId as string | undefined,
                        serverId: p.serverId as string | undefined,
                        serverName: p.serverName as string,
                        toolName: p.toolName as string,
                        namespacedName: p.namespacedName as string,
                        description: p.description as string,
                        arguments: (p.arguments ?? {}) as Record<
                          string,
                          unknown
                        >,
                        createdAt: p.createdAt as number | undefined,
                        status: 'pending',
                      });
                    }
                  }
                  for (const [messageId, b] of seeds) {
                    dispatch({
                      type: 'seed_approvals',
                      messageId,
                      ...(b.questions.length ? { questions: b.questions } : {}),
                      ...(b.executions.length
                        ? { executions: b.executions }
                        : {}),
                      ...(b.editApprovals.length
                        ? { editApprovals: b.editApprovals }
                        : {}),
                      ...(b.skillEditApprovals.length
                        ? { skillEditApprovals: b.skillEditApprovals }
                        : {}),
                      ...(b.scheduleChangeApprovals.length
                        ? {
                            scheduleChangeApprovals: b.scheduleChangeApprovals,
                          }
                        : {}),
                      ...(b.monitorChangeApprovals.length
                        ? { monitorChangeApprovals: b.monitorChangeApprovals }
                        : {}),
                      ...(b.mcpApprovals.length
                        ? { mcpApprovals: b.mcpApprovals }
                        : {}),
                      ...(b.pageReads.length ? { pageReads: b.pageReads } : {}),
                    });
                  }
                },
              )
              .catch(() => {
                // Non-critical: pending prompts can be restored from SSE replay
              });
          }
        },
      );
    } else if (!chatId) {
      setNewChatCreated(true);
      setIsMessagesLoaded(true);
      setChatId(crypto.randomBytes(20).toString('hex'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Remount is now safe (runs persist independently in the RunHub) so the
  // old replaceState hack and both reset effects are no longer needed.

  const isReady = isMessagesLoaded && isConfigReady;

  useEffect(() => {
    if (isReady) console.debug(new Date(), 'app:ready');
  }, [isReady]);

  // Hydrate chartSpecs from message metadata on initial load
  useEffect(() => {
    if (!isMessagesLoaded) return;
    const hydrated: Record<string, Record<string, ChartSpec>> = {};
    for (const msg of messages) {
      const specs = (msg as unknown as Record<string, unknown>).chartSpecs as
        Record<string, unknown> | undefined;
      if (specs && Object.keys(specs).length > 0) {
        const validSpecs: Record<string, ChartSpec> = {};
        for (const [id, spec] of Object.entries(specs)) {
          const result = ChartSpecSchema.safeParse(spec);
          if (result.success) validSpecs[id] = result.data;
        }
        if (Object.keys(validSpecs).length > 0) {
          hydrated[msg.messageId] = validSpecs;
        }
      }
    }
    if (Object.keys(hydrated).length > 0) {
      // Merge persisted specs from loaded messages with any already set live.
      setChartSpecsByMessage((prev) => ({ ...hydrated, ...prev }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMessagesLoaded]);

  const sendMessage = async (
    message: string,
    options?: {
      messageId?: string;
      suggestions?: string[];
      editMode?: boolean;
      images?: ImageAttachment[];
      focusMode?: string;
      pageCapture?: PageCaptureRef;
      /** The server saved nothing; returns the error to show. */
      onRejected?: (error: string) => string;
    },
  ) => {
    setScrollTrigger((x) => (x === 0 ? -1 : 0));
    // Special case: If we're just updating an existing message with suggestions
    if (options?.suggestions && options.messageId) {
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.messageId === options.messageId) {
            return { ...msg, suggestions: options.suggestions };
          }
          return msg;
        }),
      );
      return;
    }

    if (loading) return;
    if (!isConfigReady) {
      toast.error('Cannot send message before the configuration is ready');
      return;
    }

    // New chat started on a non-workspace route with a workspace selected: hand
    // the first message off to the workspace's /c/new page so the chat mounts
    // inside the workspace shell immediately (avoids a bare-chat flash before
    // redirecting). The shell-wrapped instance owns the run end-to-end.
    const targetWorkspaceId = workspaceId ?? selectedWorkspaceId;
    if (
      messages.length === 0 &&
      !embed &&
      !workspaceId &&
      targetWorkspaceId &&
      !options?.editMode &&
      !options?.messageId
    ) {
      const deferredImages =
        options?.images !== undefined
          ? options.images.length > 0
            ? options.images
            : undefined
          : pendingImages.length > 0
            ? [...pendingImages]
            : undefined;
      pendingWorkspaceFirstSend = {
        message,
        images: deferredImages,
        onRejected: options?.onRejected,
      };
      router.replace(`/workspaces/${targetWorkspaceId}/c/new`);
      return;
    }

    setLoading(true);
    // A returned draft lasts until the next send, so a remounted composer
    // still picks it up.
    setComposerDraft(undefined);

    // If the user is editing or rewriting a message, truncate local UI state.
    // The server handles DB truncation in handleHistorySave (authoritative).
    const rewriteIndex = messages.findIndex(
      (msg) => msg.messageId === options?.messageId,
    );
    const truncated = rewriteIndex === -1 ? [] : messages.slice(rewriteIndex);
    if (rewriteIndex !== -1) {
      setMessages((prev) => {
        return [...prev.slice(0, rewriteIndex)];
      });

      setScrollTrigger((prev) => prev + 1);
    }

    const messageId =
      options?.messageId ?? crypto.randomBytes(7).toString('hex');

    // In edit mode, use explicitly-provided images; otherwise use pendingImages
    const messageImages =
      options?.images !== undefined
        ? options.images.length > 0
          ? options.images
          : undefined
        : pendingImages.length > 0
          ? [...pendingImages]
          : undefined;
    const messageImageIds = messageImages?.map((img) => img.imageId);
    // An edit or regenerate re-sends text only.
    const pageCapture =
      options?.pageCapture ?? (options?.messageId ? null : embed?.attachment);

    const msgInvokedSkills: string[] = [];
    for (const m of message.matchAll(SKILL_TOKEN_SCAN_REGEX)) {
      const name = m[1];
      if (enabledUserSkillNames.has(name) && !msgInvokedSkills.includes(name)) {
        msgInvokedSkills.push(name);
      }
    }

    // Fresh turn: reset stream bookkeeping (received text, buffering, sources,
    // gathering/stats/progress). The assistant id is learned from the first
    // event that carries it; live events all carry their own id meanwhile.
    dispatch({
      type: 'stream_started',
      mode: 'live',
      chatId,
      aiMessageId: messageId,
    });

    setMessages((prevMessages) => [
      ...prevMessages,
      {
        content: message,
        messageId: messageId,
        chatId: chatId!,
        role: 'user',
        createdAt: new Date(),
        ...(messageImages && { images: messageImages }),
        ...(msgInvokedSkills.length > 0 && { invokedSkills: msgInvokedSkills }),
        ...(pageCapture && {
          pageCapture: {
            url: pageCapture.url,
            title: pageCapture.title,
            truncated: pageCapture.truncated,
          },
        }),
      },
    ]);

    setPendingImages([]);
    if (pageCapture) embed?.setAttachment(null);

    // Applied once the server accepts the send, so a rejected one leaves no
    // trace of a chat that was never created.
    const commitSend = () => {
      // If this is a new chat (no chatId in URL), replace the URL to include
      // the new chatId. Use history.replaceState rather than router.replace: a
      // real route navigation would unmount this streaming ChatWindow and mount
      // a fresh one (different page component + key) that reloads from the DB,
      // making the chat content visibly disappear and re-render mid-stream.
      // Next syncs usePathname/useSearchParams from history.replaceState, so the
      // URL updates in place while this instance keeps streaming uninterrupted.
      if (messages.length <= 1) {
        const wsId = workspaceId ?? selectedWorkspaceId;
        const newUrl = embed
          ? `/embed/chat/${chatId}`
          : wsId
            ? `/workspaces/${wsId}/c/${chatId}`
            : `/c/${chatId}`;
        window.history.replaceState(null, '', newUrl);
        embed?.post({ v: 1, type: 'chatChanged', chatId: chatId! });
        // The interim title (matches what chat creation writes to the DB) until
        // the auto-title `setChatTitle` effect replaces it when the first answer
        // completes.
        setTitle(message);
        // The chat row is created server-side on this first message; invalidate
        // the cached chat lists so history/sidebar show it instead of waiting
        // out the default staleTime.
        queryClient.invalidateQueries({ queryKey: qk.chatsRoot });
      }

      // Optimistically register this run in the active-runs cache. While this
      // chat stays open the entry is the foreground run and is filtered out of
      // the sidebar's in-progress flare; the moment the user navigates away it
      // becomes a backgrounded run, so seeding it here lets the flare surface
      // immediately instead of waiting for the next poll/refetch round-trip.
      queryClient.setQueryData<ActiveRunsData>(qk.activeRuns, (old) => {
        const base = old ?? {
          active: [],
          stale: [],
          unreadCount: 0,
          monitorUnreadCount: 0,
          awaitingAttentionCount: 0,
        };
        if (base.active.some((r) => r.chatId === chatId)) return base;
        return {
          ...base,
          active: [
            ...base.active,
            {
              chatId: chatId!,
              messageId,
              startedAt: Date.now(),
              status: 'running' as const,
            },
          ],
        };
      });
    };

    const contextWindowSize = parseInt(
      localStorage.getItem('contextWindowSize') ||
        String(DEFAULT_CONTEXT_WINDOW),
      10,
    );

    // Get the latest model selection from localStorage
    const currentChatModelProvider = localStorage.getItem('chatModelProvider');
    const currentChatModel = localStorage.getItem('chatModel');
    const hasPersistedChatModel =
      currentChatModelProvider !== null || currentChatModel !== null;

    // Use the most current model selection from localStorage. Preserve a
    // partial persisted selection so the server rejects it instead of filling
    // the missing half from an unrelated default.
    const modelProvider = hasPersistedChatModel
      ? (currentChatModelProvider ?? '')
      : chatModelProvider.provider;
    const modelName = hasPersistedChatModel
      ? (currentChatModel ?? '')
      : chatModelProvider.name;

    // An absent System selection means the server should use the complete Chat
    // reference, including its reasoning effort. Empty strings count as absent
    // (the picker batch-writes cleared roles as ''), while a partial persisted
    // selection is explicit and must remain invalid rather than falling back
    // to Chat.
    const systemModelProvider = localStorage.getItem('systemModelProvider');
    const systemModelName = localStorage.getItem('systemModel');
    const hasExplicitSystemModel =
      (systemModelProvider ?? '') !== '' || (systemModelName ?? '') !== '';
    const chatReasoningEffort = localStorage.getItem('chatReasoningEffort');
    const systemReasoningEffort = localStorage.getItem('systemReasoningEffort');

    const payload: Record<string, unknown> = {
      content: message,
      message: {
        messageId: messageId,
        chatId: chatId!,
        content: message,
      },
      chatId: chatId!,
      files: fileIds,
      focusMode: options?.focusMode ?? focusMode,
      chatModel: {
        name: modelName,
        provider: modelProvider,
        contextWindowSize,
        ...(isReasoningEffort(chatReasoningEffort)
          ? { reasoningEffort: chatReasoningEffort }
          : {}),
      },
      ...(hasExplicitSystemModel
        ? {
            systemModel: {
              name: systemModelName,
              provider: systemModelProvider,
              contextWindowSize,
              ...(isReasoningEffort(systemReasoningEffort)
                ? { reasoningEffort: systemReasoningEffort }
                : {}),
            },
          }
        : {}),
      selectedSystemPromptIds: systemPromptIds || [],
      selectedMethodologyId: selectedMethodologyId || undefined,
    };

    if (messageImageIds?.length) {
      payload.messageImageIds = messageImageIds;
      payload.messageImages = messageImages;
    }

    // Personalization (userLocation/userProfile) and memory toggles are
    // server-authoritative: the /api/chat route reads them from the DB
    // (app_settings) so they are no longer sent from the client.

    if (isPrivateSession) {
      payload.isPrivate = true;
    }

    if (selectedWorkspaceId) {
      payload.workspaceId = selectedWorkspaceId;
    }

    if (imageCapable) {
      payload.imageCapable = true;
    }

    if (msgInvokedSkills.length > 0) {
      payload.invokedSkills = msgInvokedSkills;
    }

    // Every embed turn names the bound tab, unless the extension marked it
    // unreadable (denylisted or restricted).
    if (embed?.tab?.readable) {
      payload.browserTab = { url: embed.tab.url, title: embed.tab.title };
    }
    if (pageCapture) {
      payload.pageCaptureId = pageCapture.id;
    }

    // Agent panel: when enabled (and the focus mode supports research), fan the
    // turn out across the selected executor models; the chat model synthesizes.
    if (focusMode === 'webSearch' || focusMode === 'localResearch') {
      try {
        const raw = localStorage.getItem(PANEL_SELECTION_KEY);
        if (raw) {
          const sel = JSON.parse(raw) as PanelSelection;
          if (Array.isArray(sel?.executors) && isPanelSelectionReady(sel)) {
            payload.panel = { executors: sel.executors };
          }
        }
      } catch {
        // ignore malformed panel selection
      }
    }

    streamAbortRef.current?.abort();
    const abortController = new AbortController();
    streamAbortRef.current = abortController;

    const pending = { hidden: false };
    pendingSendRef.current = pending;
    let res: Response | undefined;
    try {
      res = await clientFetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: abortController.signal,
      });
    } catch (err) {
      // Aborted on unmount/navigation — run continues server-side.
      if (err instanceof DOMException && err.name === 'AbortError') {
        pendingSendRef.current = null;
        return;
      }
      console.error('Failed to send the message:', err);
    }

    const stillHidden = () =>
      pending.hidden && document.visibilityState === 'hidden';

    if (!res?.ok) {
      const body = await res?.json().catch(() => ({}));
      const error =
        body?.error ?? body?.message ?? 'Failed to send the message.';
      // A 4xx is turned away before anything is saved; otherwise ask.
      const saved =
        (!res || res.status >= 500) &&
        (await isMessageSaved(chatId!, messageId, message));
      pendingSendRef.current = null;
      if (abortController.signal.aborted) return;
      // Nothing is streaming, so hiding the tab has nothing to resume.
      streamAbortRef.current = null;

      if (saved) {
        commitSend();
        dispatch({ type: 'error', data: error });
        if (stillHidden()) suspendedForHiddenRef.current = true;
        else resumeFromHiddenRef.current();
        return;
      }

      setMessages((prev) => [
        ...prev.filter((m) => m.messageId !== messageId),
        ...truncated,
      ]);
      // A regenerate re-sends what the thread already shows.
      if (message && (!options?.messageId || options.editMode)) {
        setComposerDraft({ text: message });
      }
      // An edit's images are its own; any others came from the composer.
      if (messageImages && !options?.editMode) {
        setPendingImages((current) => [...messageImages, ...current]);
      }
      // An expired capture cannot be sent again.
      if (!options?.messageId && pageCapture && res?.status !== 410) {
        embed?.setAttachment(pageCapture);
      }
      dispatch({ type: 'error', data: options?.onRejected?.(error) ?? error });
      return;
    }

    pendingSendRef.current = null;
    if (abortController.signal.aborted) return;
    commitSend();
    // Hidden while unanswered: disconnect now, so the run counts as unwatched.
    if (stillHidden()) {
      abortController.abort();
      suspendedForHiddenRef.current = true;
      return;
    }
    if (!res.body) throw new Error('No response body');

    await readStream(res.body.getReader(), (data) =>
      dispatch(normalizeStreamEvent(data)),
    );
    // Stream finished normally — drop the (now-complete) controller so a later
    // tab-hide doesn't mistake this dead controller for an in-flight run and
    // trigger a needless reload + mark-seen on return. Guard against a newer
    // send having already replaced it.
    if (streamAbortRef.current === abortController) {
      streamAbortRef.current = null;
    }
  };

  const rewrite = (messageId: string) => {
    const messageIndex = messages.findIndex(
      (msg) => msg.messageId === messageId,
    );
    if (messageIndex == -1) return;
    sendMessage(messages[messageIndex - 1].content, {
      messageId: messages[messageIndex - 1].messageId,
    });
  };

  // A delete truncates like a rewrite without re-sending: the server already
  // dropped the rows, so this folds the same slice into the local view. An
  // artifact the delete destroyed closes its viewer rather than 404 in it.
  const deleteMessage = (
    messageId: string,
    deletedArtifactIds: string[] = [],
  ) => {
    const messageIndex = messages.findIndex(
      (msg) => msg.messageId === messageId,
    );
    if (messageIndex === -1) return;
    setMessages((prev) => prev.slice(0, messageIndex));
    setScrollTrigger((prev) => prev + 1);
    if (
      artifactPanel.artifactId &&
      deletedArtifactIds.includes(artifactPanel.artifactId)
    ) {
      artifactPanel.close();
    }
  };

  const handleEditMessage = async (
    messageId: string,
    newContent: string,
    images?: ImageAttachment[],
  ) => {
    // Get the index of the message being edited
    const messageIndex = messages.findIndex(
      (msg) => msg.messageId === messageId,
    );
    if (messageIndex === -1) return;

    try {
      sendMessage(newContent, {
        messageId,
        editMode: true,
        images,
      });
    } catch (error) {
      console.error('Error updating message:', error);
      toast.error('Failed to update message');
    }
  };

  // Stable identity: passed down to memoized MarkdownRenderer via MessageBox.
  const handleThinkBoxToggle = useCallback(
    (messageId: string, thinkBoxId: string, expanded: boolean) => {
      setMessages((prev) =>
        prev.map((message) => {
          if (message.messageId === messageId) {
            const expandedThinkBoxes = new Set(
              message.expandedThinkBoxes || [],
            );
            if (expanded) {
              expandedThinkBoxes.add(thinkBoxId);
            } else {
              expandedThinkBoxes.delete(thinkBoxId);
            }
            return { ...message, expandedThinkBoxes };
          }
          return message;
        }),
      );
    },
    [setMessages],
  );

  useEffect(() => {
    if (isReady && initialMessage && isConfigReady) {
      // Check if we have an initial query and apply saved search settings
      const searchChatModelProvider = localStorage.getItem(
        'searchChatModelProvider',
      );
      const searchChatModel = localStorage.getItem('searchChatModel');

      // Apply saved chat model if present. One-shot setup before auto-sending
      // the initial query; the synchronous setState here is intentional. A
      // partial override stays partial so it cannot silently use the global
      // model for one half of the selection.
      const hasSearchModelOverride =
        searchChatModelProvider !== null || searchChatModel !== null;
      const previousProvider = localStorage.getItem('chatModelProvider');
      const previousModel = localStorage.getItem('chatModel');
      if (hasSearchModelOverride) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setChatModelProvider({
          name: searchChatModel ?? '',
          provider: searchChatModelProvider ?? '',
        });
        // Also update localStorage to ensure consistency.
        localStorage.setItem(
          'chatModelProvider',
          searchChatModelProvider ?? '',
        );
        localStorage.setItem('chatModel', searchChatModel ?? '');
      }

      sendMessage(initialMessage, {
        onRejected: (error) => {
          // The query is back in the composer; a reload must not resend it.
          const url = new URL(window.location.href);
          url.searchParams.delete('q');
          window.history.replaceState(null, '', url);

          // A half-set override is rejected as a malformed reference.
          const searchModelAtFault =
            hasSearchModelOverride &&
            (error === 'Invalid chat model' ||
              !searchChatModel ||
              !searchChatModelProvider);
          if (!searchModelAtFault) return error;
          writeLocalStorageBatch([
            ['chatModelProvider', previousProvider],
            ['chatModel', previousModel],
          ]);
          return `${error}. Check the Default Search model in Settings.`;
        },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConfigReady, isReady, initialMessage]);

  // Browser-extension embed: the shell's requests reach the chat only once it
  // can send; until then the bridge queues them.
  const answerPageRead = async (
    approvalId: string,
    response: PageReadResponse,
  ) => {
    try {
      await apiFetch('/api/chat/runs/resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId, response }),
      });
      reattachToActiveRun();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Could not share the page.',
      );
    }
  };
  const embedHandlers = {
    start: ({
      prompt,
      attachment,
      focusMode: requestedFocusMode,
      autoSend,
    }: EmbedStart) => {
      if (requestedFocusMode) setFocusMode(requestedFocusMode);
      if (autoSend && prompt) {
        if (loading) toast('Still answering. Your request sends next.');
        setHeldStarts((held) => [
          ...held,
          { prompt, attachment, focusMode: requestedFocusMode, autoSend },
        ]);
        return;
      }
      if (attachment) embed?.setAttachment(attachment);
      if (prompt) setComposerDraft({ text: prompt });
    },
    pageRead: answerPageRead,
  };
  // Auto-sends wait for an idle chat, one per run: a steer is text-only, so a
  // capture cannot ride on one.
  const [heldStarts, setHeldStarts] = useState<EmbedStart[]>([]);
  useEffect(() => {
    const [next, ...rest] = heldStarts;
    if (!next?.prompt || loading) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    sendMessage(next.prompt, {
      focusMode: next.focusMode,
      pageCapture: next.attachment,
    });
    setHeldStarts(rest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heldStarts, loading]);
  const latestEmbedHandlers = useRef(embedHandlers);
  useEffect(() => {
    latestEmbedHandlers.current = embedHandlers;
  });
  const setEmbedHandlers = embed?.setHandlers;
  useEffect(() => {
    if (!setEmbedHandlers || !isReady) return;
    setEmbedHandlers({
      start: (request) => latestEmbedHandlers.current.start(request),
      pageRead: (approvalId, response) =>
        latestEmbedHandlers.current.pageRead(approvalId, response),
    });
    return () => setEmbedHandlers(null);
  }, [setEmbedHandlers, isReady]);

  // Keeps the tab's iframe alive in the sidebar while the run is live or a
  // held start still has to send.
  const postToShell = embed?.post;
  const live = loading || heldStarts.length > 0;
  useEffect(() => {
    postToShell?.({ v: 1, type: 'runState', live });
  }, [postToShell, live]);

  // Pick up a first message handed off from the home route (see
  // pendingWorkspaceFirstSend) once this shell-wrapped /c/new instance is ready.
  useEffect(() => {
    if (isReady && isConfigReady && pendingWorkspaceFirstSend) {
      const pending = pendingWorkspaceFirstSend;
      pendingWorkspaceFirstSend = null;
      // One-shot auto-send of the handed-off message, mirroring the initial
      // query effect above.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      sendMessage(pending.message, {
        images: pending.images,
        onRejected: pending.onRejected,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConfigReady, isReady]);

  // Build a flat chartId → spec map for ChartSpecContext (must be before any early returns)
  const flatChartSpecs = useMemo(() => {
    const flat: Record<string, ChartSpec> = {};
    for (const specs of Object.values(chartSpecsByMessage)) {
      Object.assign(flat, specs);
    }
    return flat;
  }, [chartSpecsByMessage]);

  const chartSpecContextValue = useMemo(
    () => ({
      getChartSpecById: (id: string) => flatChartSpecs[id],
      getChartSpec: (id: string) => {
        const direct = flatChartSpecs[id];
        if (direct) return direct;
        // Legacy fallback for historical chat and dashboard `<Chart>` tags.
        // New chat placement is writer-authored by show_chart and references
        // the private id directly.
        return Object.values(flatChartSpecs).find((s) => s.title === id);
      },
    }),
    [flatChartSpecs],
  );

  const artifactViewerContextValue = useMemo(
    () => ({ openArtifact: artifactPanel.open }),
    [artifactPanel.open],
  );

  // Lets the workspace sidebar, which renders outside this tree, open a
  // document in this chat's panel rather than a new tab.
  const artifactBridge = useArtifactBridge();
  const registerOpen = artifactBridge?.registerOpen;
  useEffect(
    () => registerOpen?.(artifactPanel.open),
    [registerOpen, artifactPanel.open],
  );

  if (hasError) {
    return (
      <div className="relative">
        <ListEmptyState
          layout="page"
          className="min-h-screen"
          body="Failed to connect to the server. Please try again later."
          action={
            <IconButton
              icon={Settings}
              label="Settings"
              onClick={() => openSettings()}
              className="absolute right-5 top-5 lg:hidden"
            />
          }
        />
      </div>
    );
  }

  // Context usage chip: reflects estimated tokens that will be sent on the
  // next model call. Priority order:
  //   1. During a turn: liveModelStats.firstChatCallInputTokens (actual
  //      measured input for this turn's first LLM call) + liveAdd (context_grew
  //      inflation from tools that have already persisted rows this turn).
  //   2. After a turn: projectedNextInputTokens from the most recent completed
  //      assistant message — server-computed sum of all persisted rows + a
  //      fixed system-prompt estimate. This is the baseline for the next turn.
  //   3. Old messages (pre-dating projectedNextInputTokens): fall back to
  //      firstChatCallInputTokens + output length estimate.
  //   4. No modelStats at all: rough character-count estimate.
  // liveAdd is added in every case so context_grew events update the chip live.
  const contextUsage = (() => {
    const liveAdd = liveContextGrew?.totalEstimated ?? 0;

    // During a turn the stats event fires before messageEnd and sets
    // liveModelStats.firstChatCallInputTokens — use it as the live baseline.
    if (liveModelStats?.firstChatCallInputTokens) {
      return liveModelStats.firstChatCallInputTokens + liveAdd;
    }

    // After a turn, prefer projectedNextInputTokens (accounts for system rows
    // persisted this turn). Fall back to firstChatCallInputTokens for old
    // messages that predate this field.
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      // A compaction replaces everything before it, so if it's the most recent
      // entry (no turns since) its post-compaction estimate is the live usage.
      if (msg.role === 'compaction' && msg.compaction?.tokensAfter) {
        return msg.compaction.tokensAfter + liveAdd;
      }
      const stats = msg.modelStats;
      if (stats?.projectedNextInputTokens) {
        return stats.projectedNextInputTokens + liveAdd;
      }
      if (stats?.firstChatCallInputTokens) {
        const outputEstimate = Math.round((msg.content?.length || 0) / 4);
        return stats.firstChatCallInputTokens + outputEstimate + liveAdd;
      }
    }
    // Fallback: estimate from all message content
    const contentChars = messages.reduce(
      (sum, m) => sum + (m.content?.length || 0),
      0,
    );
    return Math.round(contentChars / 4) + 3000 + liveAdd;
  })();

  const handleCompact = async (instructions?: string) => {
    if (!chatId || compacting) return;
    setCompacting(true);
    try {
      const contextWindowSize = parseInt(
        localStorage.getItem('contextWindowSize') ||
          String(DEFAULT_CONTEXT_WINDOW),
        10,
      );

      const chatModelProvider = localStorage.getItem('chatModelProvider');
      const chatModel = localStorage.getItem('chatModel');
      const hasPersistedChatModel =
        chatModelProvider !== null || chatModel !== null;
      const systemModelProvider = localStorage.getItem('systemModelProvider');
      const systemModel = localStorage.getItem('systemModel');
      const hasExplicitSystemModel =
        (systemModelProvider ?? '') !== '' || (systemModel ?? '') !== '';
      const chatReasoningEffort = localStorage.getItem('chatReasoningEffort');
      const systemReasoningEffort = localStorage.getItem(
        'systemReasoningEffort',
      );

      const res = await clientFetch('/api/chat/compact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chatId,
          instructions,
          chatModel: hasPersistedChatModel
            ? {
                provider: chatModelProvider ?? '',
                name: chatModel ?? '',
                contextWindowSize,
                ...(isReasoningEffort(chatReasoningEffort)
                  ? { reasoningEffort: chatReasoningEffort }
                  : {}),
              }
            : undefined,
          systemModel: hasExplicitSystemModel
            ? {
                provider: systemModelProvider ?? '',
                name: systemModel ?? '',
                contextWindowSize,
                ...(isReasoningEffort(systemReasoningEffort)
                  ? { reasoningEffort: systemReasoningEffort }
                  : {}),
              }
            : undefined,
        }),
      });
      if (res.ok) {
        // Reload messages from the server so all compaction checkpoint rows
        // are displayed at their correct positions in history.
        await loadMessages(
          chatId,
          setMessages,
          setIsMessagesLoaded,
          setFocusMode,
          setNotFound,
          setFiles,
          setFileIds,
          setIsPrivateSession,
          setPinned,
          setSelectedWorkspaceId,
        );
        toast.success('Conversation compacted');
      } else {
        toast.error('Compaction failed');
      }
    } catch {
      toast.error('Compaction failed');
    } finally {
      setCompacting(false);
    }
  };

  return (
    <ChartSpecContext.Provider value={chartSpecContextValue}>
      <ArtifactViewerContext.Provider value={artifactViewerContextValue}>
        {isReady ? (
          notFound ? (
            <NextError statusCode={404} />
          ) : (
            <>
              {messages.length > 0 || monitorLink ? (
                <>
                  {monitorLink?.role !== 'check' && (
                    <ChatActions
                      chatId={chatId!}
                      messages={messages}
                      title={title}
                      onTitleChange={setTitle}
                      isPrivateSession={isPrivateSession}
                      pinned={pinned}
                      setPinned={setPinned}
                      workspaceId={selectedWorkspaceId ?? workspaceId}
                      isMonitor={monitorLink?.role === 'main'}
                    />
                  )}
                  {monitorLink?.role === 'main' && monitor && (
                    <MonitorChatBar
                      monitor={monitor}
                      top={workspaceId ? WORKSPACE_HEADER_HEIGHT : 0}
                      clearChatActions={!workspaceId}
                    />
                  )}
                  {monitorLink?.role === 'main' && messages.length === 0 && (
                    <ListEmptyState
                      layout="section"
                      icon={Radar}
                      title="No updates yet"
                    >
                      Checks post here when they find something worth reporting.
                    </ListEmptyState>
                  )}
                  <Chat
                    readOnlyNotice={
                      monitorLink?.role === 'check' ? (
                        <CheckTranscriptBanner monitor={monitor} />
                      ) : undefined
                    }
                    workspaceId={selectedWorkspaceId ?? workspaceId}
                    loading={loading}
                    messages={messages}
                    skillNames={enabledUserSkillNames}
                    sendMessage={sendMessage}
                    scrollTrigger={scrollTrigger}
                    rewrite={rewrite}
                    deleteMessage={deleteMessage}
                    fileIds={fileIds}
                    setFileIds={setFileIds}
                    files={files}
                    setFiles={setFiles}
                    focusMode={focusMode}
                    setFocusMode={setFocusMode}
                    handleEditMessage={handleEditMessage}
                    systemPromptIds={systemPromptIds}
                    setSystemPromptIds={setSystemPromptIds}
                    selectedMethodologyId={selectedMethodologyId}
                    setSelectedMethodologyId={setSelectedMethodologyId}
                    onThinkBoxToggle={handleThinkBoxToggle}
                    gatheringSources={gatheringSources}
                    sendLocation={sendLocation}
                    setSendLocation={setSendLocation}
                    sendPersonalization={sendPersonalization}
                    setSendPersonalization={setSendPersonalization}
                    personalizationLocation={personalizationLocation}
                    personalizationAbout={personalizationAbout}
                    todoItems={todoItems}
                    pendingSteers={pendingSteers}
                    steerable={steerable}
                    draft={composerDraft}
                    pendingExecutions={pendingExecutions}
                    onExecutionAction={(
                      executionId: string,
                      approved: boolean,
                    ) => {
                      setPendingExecutions((prev) => {
                        const updated: Record<string, PendingExecution[]> = {};
                        for (const [msgId, executions] of Object.entries(
                          prev,
                        )) {
                          updated[msgId] = executions.map((e) =>
                            e.executionId === executionId
                              ? {
                                  ...e,
                                  status: approved
                                    ? ('approved' as const)
                                    : ('denied' as const),
                                }
                              : e,
                          );
                        }
                        return updated;
                      });
                    }}
                    pendingQuestions={pendingQuestions}
                    onQuestionAnswer={async (
                      questionId: string,
                      response: {
                        selectedOptions?: string[];
                        freeformText?: string;
                      },
                    ) => {
                      setPendingQuestions((prev) => {
                        const updated: Record<string, PendingQuestion[]> = {};
                        for (const [msgId, questions] of Object.entries(prev)) {
                          updated[msgId] = questions.map((q) =>
                            q.questionId === questionId
                              ? {
                                  ...q,
                                  status: 'answered' as const,
                                  response,
                                }
                              : q,
                          );
                        }
                        return updated;
                      });
                      try {
                        const res = await clientFetch('/api/chat/runs/resume', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            approvalId: questionId,
                            response,
                          }),
                        });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        reattachToActiveRun();
                      } catch {
                        toast.error(
                          'Failed to send answer. The agent will continue on its own.',
                        );
                      }
                    }}
                    onQuestionSkip={async (questionId: string) => {
                      setPendingQuestions((prev) => {
                        const updated: Record<string, PendingQuestion[]> = {};
                        for (const [msgId, questions] of Object.entries(prev)) {
                          updated[msgId] = questions.map((q) =>
                            q.questionId === questionId
                              ? { ...q, status: 'skipped' as const }
                              : q,
                          );
                        }
                        return updated;
                      });
                      try {
                        const res = await clientFetch('/api/chat/runs/resume', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            approvalId: questionId,
                            response: { skipped: true },
                          }),
                        });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        reattachToActiveRun();
                      } catch {
                        toast.error(
                          'Failed to skip question. The agent will continue on its own.',
                        );
                      }
                    }}
                    pendingEditApprovals={pendingEditApprovals}
                    onEditDecide={async (
                      approvalId: string,
                      decision:
                        'accept' | 'accept_always' | 'reject' | 'always_prompt',
                      freeformText?: string,
                    ) => {
                      setPendingEditApprovals((prev) => {
                        const updated: Record<string, PendingEditApproval[]> =
                          {};
                        for (const [msgId, approvals] of Object.entries(prev)) {
                          updated[msgId] = approvals.map((a) =>
                            a.approvalId === approvalId
                              ? {
                                  ...a,
                                  status: (decision === 'reject' ||
                                  decision === 'always_prompt'
                                    ? 'rejected'
                                    : 'accepted') as 'accepted' | 'rejected',
                                }
                              : a,
                          );
                        }
                        return updated;
                      });
                      try {
                        const res = await clientFetch('/api/chat/runs/resume', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            approvalId,
                            response: { decision, freeformText },
                          }),
                        });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        reattachToActiveRun();
                      } catch {
                        toast.error(
                          'Failed to send edit decision. The agent will continue on its own.',
                        );
                      }
                    }}
                    pendingSkillEditApprovals={pendingSkillEditApprovals}
                    onSkillEditDecide={(...decision) =>
                      decideApproval(
                        'pendingSkillEditApprovals',
                        'Failed to send skill edit decision. The agent will continue on its own.',
                        ...decision,
                      )
                    }
                    pendingScheduleChangeApprovals={
                      pendingScheduleChangeApprovals
                    }
                    onScheduleChangeDecide={(...decision) =>
                      decideApproval(
                        'pendingScheduleChangeApprovals',
                        'Failed to send scheduled task decision. The agent will continue on its own.',
                        ...decision,
                      )
                    }
                    pendingMonitorChangeApprovals={
                      pendingMonitorChangeApprovals
                    }
                    onMonitorChangeDecide={(...decision) =>
                      decideApproval(
                        'pendingMonitorChangeApprovals',
                        'Failed to send monitor change decision. The agent will continue on its own.',
                        ...decision,
                      )
                    }
                    pendingMcpApprovals={pendingMcpApprovals}
                    onMcpToolDecide={async (
                      approvalId: string,
                      approved: boolean,
                      opts?: { alwaysAllow?: boolean },
                    ) => {
                      // Capture the target tool before we mutate state, so the
                      // "Always allow" write-through knows which server/tool to flip.
                      const target = Object.values(pendingMcpApprovals)
                        .flat()
                        .find((a) => a.approvalId === approvalId);
                      setPendingMcpApprovals((prev) => {
                        const updated: Record<string, PendingMcpApproval[]> =
                          {};
                        for (const [msgId, approvals] of Object.entries(prev)) {
                          updated[msgId] = approvals.map((a) =>
                            a.approvalId === approvalId
                              ? {
                                  ...a,
                                  status: (approved ? 'approved' : 'denied') as
                                    'approved' | 'denied',
                                }
                              : a,
                          );
                        }
                        return updated;
                      });
                      // Persist auto-run for this tool (best-effort, non-blocking).
                      if (
                        opts?.alwaysAllow &&
                        approved &&
                        target?.serverId &&
                        target.toolName
                      ) {
                        void persistMcpAlwaysAllow(
                          target.serverId,
                          target.toolName,
                        );
                      }
                      try {
                        const res = await clientFetch('/api/chat/runs/resume', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            approvalId,
                            response: { approved },
                          }),
                        });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        reattachToActiveRun();
                      } catch {
                        toast.error(
                          'Failed to send MCP tool decision. The agent will continue on its own.',
                        );
                      }
                    }}
                    pendingImages={pendingImages}
                    setPendingImages={setPendingImages}
                    imageCapable={imageCapable}
                    isPrivateSession={isPrivateSession}
                    searchCapabilities={
                      isPrivateSession
                        ? searchCapabilitiesPrivate
                        : searchCapabilitiesRegular
                    }
                    estimatedUsage={contextUsage}
                    messageCount={messages.length}
                    onCompact={handleCompact}
                    compacting={compacting}
                    enabledSkills={enabledSkills}
                  />
                </>
              ) : (
                <EmptyChat
                  sendMessage={sendMessage}
                  draft={composerDraft}
                  focusMode={focusMode}
                  setFocusMode={setFocusMode}
                  systemPromptIds={systemPromptIds}
                  setSystemPromptIds={setSystemPromptIds}
                  selectedMethodologyId={selectedMethodologyId}
                  setSelectedMethodologyId={setSelectedMethodologyId}
                  fileIds={fileIds}
                  setFileIds={setFileIds}
                  files={files}
                  setFiles={setFiles}
                  sendLocation={sendLocation}
                  setSendLocation={setSendLocation}
                  sendPersonalization={sendPersonalization}
                  setSendPersonalization={setSendPersonalization}
                  personalizationLocation={personalizationLocation}
                  personalizationAbout={personalizationAbout}
                  pendingImages={pendingImages}
                  setPendingImages={setPendingImages}
                  imageCapable={imageCapable}
                  isPrivateSession={isPrivateSession}
                  workspaceId={workspaceId}
                  selectedWorkspaceId={selectedWorkspaceId}
                  setSelectedWorkspaceId={
                    workspaceId ? undefined : setSelectedWorkspaceId
                  }
                  enabledSkills={enabledSkills}
                />
              )}
              {artifactPanel.artifactId && (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize artifact panel"
                    onPointerDown={artifactPanel.startResize}
                    className={`hidden w-1 cursor-col-resize transition-colors duration-150 hover:bg-accent md:fixed md:top-0 md:right-(--artifact-inset) md:z-40 md:block md:h-dvh ${
                      artifactPanel.isResizing ? 'bg-accent' : 'bg-surface-2'
                    }`}
                  />
                  <div
                    // Docked to the viewport's right edge, out of flow: the
                    // room it takes is reserved by `<main>`'s padding, off the
                    // same custom property. Below the split breakpoint the
                    // width is ignored and it covers the chat entirely.
                    className={`fixed inset-0 z-40 h-dvh w-full md:left-auto md:w-(--artifact-inset) ${
                      artifactPanel.isResizing ? 'pointer-events-none' : ''
                    }`}
                  >
                    <ArtifactPanel
                      // Remount per artifact so no view state carries across.
                      key={artifactPanel.artifactId}
                      chatId={chatId!}
                      workspaceId={selectedWorkspaceId ?? workspaceId}
                      artifactId={artifactPanel.artifactId}
                      version={artifactPanel.version}
                      onSelectArtifact={artifactPanel.open}
                      onClose={artifactPanel.close}
                    />
                  </div>
                </>
              )}
            </>
          )
        ) : (
          <ListLoading layout="page" size={32} className="min-h-screen" />
        )}
      </ArtifactViewerContext.Provider>
    </ChartSpecContext.Provider>
  );
};

export default ChatWindow;
