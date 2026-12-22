import { cleanupCancelToken, registerCancelToken } from '@/lib/cancel-tokens';
import db from '@/lib/db';
import { chats, messages as messagesSchema, workspaces } from '@/lib/db/schema';
import { getFileDetails } from '@/lib/utils/files';
import {
  getPersonaInstructionsOnly,
  getMethodologyInstructions,
} from '@/lib/utils/prompts';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Document } from '@langchain/core/documents';
import { SystemMessage } from '@langchain/core/messages';
import { loadChatHistory } from './history';
import { monitorChatHistory } from '@/lib/monitors/history';
import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { EventEmitter } from 'stream';
import { CachedEmbeddings } from '@/lib/utils/cachedEmbeddings';
import { retrieveRelevantMemories } from '@/lib/utils/memoryRetrieval';
import {
  getSettings,
  getBooleanSetting,
  getStringSetting,
} from '@/lib/settings/server';
import { buildMemorySection } from '@/lib/prompts/memory/memoryContext';
import { processExtraction } from '@/lib/utils/memoryExtraction';
import { distillQueryForEmbedding } from '@/lib/utils/queryDistillation';
import { SimplifiedAgent } from '@/lib/search/simplifiedAgent';
import { createTurnTracker } from '@/lib/tokens/tracker';
import { emitStreamEvent, onStreamEvent } from '@/lib/streaming/events';
import { buildWorkspaceSystemPromptSuffix } from '@/lib/workspaces/composeSystemPrompt';
import {
  WORKSPACE_MODEL_UNAVAILABLE_MESSAGE,
  parseWorkspaceModelOverride,
  workspaceModelOverrideRefs,
} from '@/lib/workspaces/types';
import { fileTools, workspaceFamily } from '@/lib/tools/workspace';
import { resolveSkillsForChat } from '@/lib/skills/resolve';
import {
  findInvokedSkillNames,
  persistInvokedSkills,
} from '@/lib/skills/invocation';
import { computeSanitizedContent } from '@/lib/db/sanitizedContent';
import { truncateFrom } from './truncate';
import {
  startRun,
  getRun,
  pushEvent,
  evictByChatId,
  type Run,
  type RunFollowup,
  type RunModelSnapshot,
} from '@/lib/runs/runHub';
import { attachRunHost } from '@/lib/runs/runHost';
import {
  parseModelReference,
  resolveChatAndEmbedding,
  resolveModelRefWithReference,
  type ModelRef,
} from '@/lib/providers/resolveModels';
import {
  PanelCoordinator,
  type ResolvedExecutor,
} from '@/lib/search/panel/coordinator';
import { buildOrchestratorSynthesisContext } from '@/lib/prompts/panel/orchestrator';
import { validatePanelConfig, type PanelConfig } from '@/lib/types/panel';
import { buildMcpLangchainTools } from '@/lib/mcp/toolFactory';
import { TurnChartRegistry } from '@/lib/chart/turnChartRegistry';
import { deduplicateDocuments } from '@/lib/search/sourceRegistry';
import {
  agentBrowserTabSchema,
  createAgentRunConfig,
  type AgentBrowserTab,
} from '@/lib/search/agentRunConfig';
import {
  formatPageCapture,
  getPageCapture,
  pageCaptureDocument,
} from '@/lib/browserExtension/captures';
import { persistToolContextRow } from '@/lib/utils/persistToolContext';
import type { RunClock } from '@/lib/clock';

export type ChatTurnMessage = {
  messageId: string;
  chatId: string;
  content: string;
};

type ChatModel = ModelRef;
type SystemModel = ModelRef;

export type ChatTurnRequest = {
  message: ChatTurnMessage;
  focusMode: string;
  files: Array<string>;
  chatModel: ChatModel;
  systemModel?: SystemModel; // optional; defaults to chatModel
  selectedSystemPromptIds: string[]; // legacy name; treated as persona prompt IDs
  selectedMethodologyId?: string;
  userLocation?: string;
  userProfile?: string;
  messageImageIds?: string[];
  messageImages?: Array<{
    imageId: string;
    fileName: string;
    mimeType: string;
  }>;
  memoryEnabled?: boolean;
  memoryAutoDetection?: boolean;
  isPrivate?: boolean;
  workspaceId?: string | null;
  imageCapable?: boolean;
  invokedSkills?: string[];
  panel?: PanelConfig;
  /** The browser-extension tab this turn was sent from. */
  browserTab?: AgentBrowserTab;
  /** A page capture uploaded to `/api/page-captures` to attach to this turn. */
  pageCaptureId?: string;
};

const handleHistorySave = async (
  message: ChatTurnMessage,
  humanMessageId: string,
  focusMode: string,
  files: string[],
  messageImages?: Array<{
    imageId: string;
    fileName: string;
    mimeType: string;
  }>,
  isPrivate?: boolean,
  workspaceId?: string | null,
  pageCapture?: { url: string; title: string; truncated: boolean },
) => {
  const chat = await db.query.chats.findFirst({
    where: eq(chats.id, message.chatId),
  });

  if (!chat) {
    await db
      .insert(chats)
      .values({
        id: message.chatId,
        title: message.content,
        createdAt: Date.now(),
        focusMode: focusMode,
        files: files.map(getFileDetails),
        isPrivate: isPrivate ? 1 : 0,
        workspaceId: workspaceId ?? null,
      })
      .execute();
  }

  const messageExists = await db.query.messages.findFirst({
    where: eq(messagesSchema.messageId, humanMessageId),
  });

  if (messageExists) {
    // Edit equals nuke-and-rebuild from that point. Drops the edited user
    // row, any newer assistant/system rows, and any compaction checkpoints
    // whose summarized region the edit invalidates — plus the durable history
    // and per-message records those turns produced.
    truncateFrom(message.chatId, messageExists.id);
  }

  await db
    .insert(messagesSchema)
    .values({
      content: message.content,
      sanitizedContent: computeSanitizedContent(message.content),
      chatId: message.chatId,
      messageId: humanMessageId,
      role: 'user',
      metadata: JSON.stringify({
        createdAt: new Date(),
        ...(messageImages &&
          messageImages.length > 0 && { images: messageImages }),
        ...(pageCapture && { pageCapture }),
      }),
    })
    .execute();
};

/**
 * The composer choices a steered run's follow-up turn reuses. Resolved model
 * references replace the client's, so the follow-up runs on what this turn ran.
 */
export type FollowupTemplate = Omit<
  ChatTurnRequest,
  | 'message'
  | 'messageImageIds'
  | 'messageImages'
  | 'invokedSkills'
  | 'panel'
  | 'pageCaptureId'
>;

function followupTemplateOf({
  message: _message,
  messageImageIds: _messageImageIds,
  messageImages: _messageImages,
  invokedSkills: _invokedSkills,
  panel: _panel,
  pageCaptureId: _pageCaptureId,
  ...template
}: ChatTurnRequest): FollowupTemplate {
  return template;
}

const FOLLOWUP_FAILED = 'Failed to send your steering message.';

/**
 * A steerable run's follow-up: its unconsumed steers start the next turn in
 * `chatId` with `template`'s composer choices.
 */
export function chatFollowup(
  chatId: string,
  template: FollowupTemplate,
): RunFollowup {
  return async (content, clock, signal) => {
    try {
      const result = await startChatTurn(
        {
          ...template,
          message: {
            messageId: crypto.randomBytes(7).toString('hex'),
            chatId,
            content,
          },
        },
        clock,
        signal,
      );
      if (!('run' in result)) {
        return result.body.error ?? result.body.message ?? FOLLOWUP_FAILED;
      }
      // Stopped once already persisted: it ends like any stopped turn.
      if (signal.aborted) result.run.abortController.abort();
      return result.run;
    } catch (err) {
      console.error('[chat] follow-up turn failed to start:', err);
      return FOLLOWUP_FAILED;
    }
  };
}

export type StartTurnResult =
  { run: Run } | { status: number; body: Record<string, string> };

/**
 * Start (or rejoin) the chat turn for `body.message`: persist the user
 * message, resolve models and context, register the run in the hub, and fire
 * the agent. Shared by `POST /api/chat` and the follow-up turn that
 * unconsumed steers start; aborting `signal` before the user message is
 * persisted starts nothing.
 */
export async function startChatTurn(
  body: ChatTurnRequest,
  clock: RunClock,
  signal?: AbortSignal,
): Promise<StartTurnResult> {
  const startTime = Date.now();
  const { message, selectedSystemPromptIds } = body;

  if (
    message.content === '' &&
    !(body.messageImageIds && body.messageImageIds.length > 0)
  ) {
    return {
      status: 400,
      body: {
        message: 'Please provide a message to process',
      },
    };
  }

  // Validate panel config up front (when present). An invalid panel is a 400;
  // an absent panel leaves the single-model path byte-for-byte unchanged.
  let panelConfig = body.panel;
  let resolvedPanelExecutors: Array<ResolvedExecutor | null> | null = null;
  if (panelConfig !== undefined && panelConfig !== null) {
    const check = validatePanelConfig(panelConfig);
    if (!check.ok) {
      return { status: 400, body: { error: check.error } };
    }
  }

  if (
    body.browserTab !== undefined &&
    !agentBrowserTabSchema.safeParse(body.browserTab).success
  ) {
    return { status: 400, body: { error: 'Invalid browserTab' } };
  }

  const humanMessageId =
    message.messageId ?? crypto.randomBytes(7).toString('hex');

  // Fast-path idempotency: if this messageId already has a live run, re-subscribe
  // instead of starting a duplicate. Covers both an in-flight run and one paused
  // at an interrupt (awaiting_user) — a resubmit of the same message must not
  // orphan the paused checkpoint/approvals by overwriting the run.
  const existingRun = getRun(humanMessageId);
  if (
    existingRun &&
    (existingRun.status === 'running' || existingRun.status === 'awaiting_user')
  ) {
    return { run: existingRun };
  }

  const pageCapture = body.pageCaptureId
    ? getPageCapture(body.pageCaptureId)
    : undefined;
  if (body.pageCaptureId && !pageCapture) {
    return {
      status: 410,
      body: { error: 'The attached page expired. Attach it again.' },
    };
  }
  // Screenshots only answer an agent's screenshot_page.
  if (pageCapture?.screenshot) {
    return {
      status: 400,
      body: { error: 'A screenshot cannot be attached to a message.' },
    };
  }
  const pageCaptureContext = pageCapture
    ? formatPageCapture(pageCapture, 'user')
    : undefined;
  const pageCaptureDocs = pageCapture
    ? deduplicateDocuments([pageCaptureDocument(pageCapture)])
    : [];
  const pageTurnContext = (documents: Document[]) =>
    pageCapture &&
    formatPageCapture(
      pageCapture,
      'user',
      documents.find(({ metadata }) => metadata.url === pageCapture.url)
        ?.metadata.sourceId,
    );

  // --- Workspace context (load early so workspaceId is available for model-
  // override enforcement and memory scoping). Load workspaceId from the CHAT
  // RECORD (authoritative), not the request body. For a new chat the row is
  // created in handleHistorySave (fire-and-forget below), so fall back to
  // body.workspaceId only for the very first message. ---
  const existingChat = await db.query.chats.findFirst({
    where: eq(chats.id, message.chatId),
  });
  if (existingChat?.monitorRole === 'check') {
    return {
      status: 403,
      body: { error: 'A monitor check transcript cannot be continued.' },
    };
  }
  const resolvedWorkspaceId: string | null =
    existingChat?.workspaceId ?? body.workspaceId ?? null;
  let resolvedWorkspace: typeof workspaces.$inferSelect | null = null;
  if (resolvedWorkspaceId) {
    resolvedWorkspace =
      (await db.query.workspaces.findFirst({
        where: eq(workspaces.id, resolvedWorkspaceId),
      })) ?? null;
  }

  // A workspace with a pinned model set overrides whatever the client sent —
  // enforced server-side so a stale client or direct API call can't bypass it.
  if (
    resolvedWorkspace &&
    resolvedWorkspace.modelOverride !== null &&
    resolvedWorkspace.modelOverride !== undefined
  ) {
    let override;
    try {
      override = parseWorkspaceModelOverride(resolvedWorkspace.modelOverride);
    } catch (error) {
      return {
        status: 400,
        body: {
          error:
            error instanceof Error
              ? error.message
              : 'Invalid workspace model override',
        },
      };
    }
    const refs = workspaceModelOverrideRefs(override);
    body.chatModel = refs.chatModel;
    body.systemModel = refs.systemModel;
    body.imageCapable = override.imageCapable ?? false;
  }

  try {
    // An omitted chat model is resolved to the first available model below;
    // a supplied reference must remain exact so stale selections cannot be
    // replaced by that default.
    if (body.chatModel !== undefined && body.chatModel !== null) {
      body.chatModel = parseModelReference(body.chatModel);
    }
    if (body.systemModel !== undefined && body.systemModel !== null) {
      body.systemModel = parseModelReference(body.systemModel);
    }
  } catch (error) {
    return {
      status: 400,
      body: {
        error:
          error instanceof Error ? error.message : 'Invalid model reference',
      },
    };
  }

  let chatLlm: BaseChatModel | undefined;
  let systemLlm: BaseChatModel | undefined;
  let embedding: CachedEmbeddings;
  let modelSnapshot: RunModelSnapshot | undefined;

  try {
    const resolved = await resolveChatAndEmbedding({
      chatModel: body.chatModel,
      systemModel: body.systemModel,
    });
    chatLlm = resolved.chatLlm;
    systemLlm = resolved.systemLlm;
    embedding = resolved.embedding;
    modelSnapshot = resolved;
    // Keep request-local effective references in the durable snapshot; the
    // source workspace/preset/workflow definition is never rewritten.
    body.chatModel = resolved.chatModelRef;
    body.systemModel = resolved.systemModelRef;
  } catch (e: unknown) {
    // A pin only sets the chat/system model (never embedding, and system
    // falls back to chat), so the pin is at fault iff the chat model failed —
    // don't misattribute an embedding-config error to the workspace pin.
    const pinAtFault =
      !!resolvedWorkspace?.modelOverride &&
      e instanceof Error &&
      e.message === 'Invalid chat model';
    const msg = pinAtFault
      ? WORKSPACE_MODEL_UNAVAILABLE_MESSAGE
      : e instanceof Error
        ? e.message
        : 'Invalid model';
    return { status: 400, body: { error: msg } };
  }

  if (panelConfig) {
    const resolvedExecutors = await Promise.all(
      panelConfig.executors.map(({ imageCapable: _imageCapable, ...ref }) =>
        resolveModelRefWithReference(ref, { isolate: true }),
      ),
    );
    // Capture the isolated model instances before the run is registered. A
    // provider can be edited or disabled while this request is streaming;
    // active executors must continue using the snapshot they started with.
    resolvedPanelExecutors = resolvedExecutors.map((resolved) =>
      resolved ? { ref: resolved.ref, llm: resolved.model } : null,
    );
    panelConfig = {
      ...panelConfig,
      // Unknown models remain in the config so the existing panel error path
      // can report them; available models retain their live effective effort.
      executors: panelConfig.executors.map((ref, index) => {
        const effective = resolvedExecutors[index]?.ref;
        return effective
          ? {
              ...effective,
              ...(ref.imageCapable !== undefined
                ? { imageCapable: ref.imageCapable }
                : {}),
            }
          : ref;
      }),
    };
    body.panel = panelConfig;
  }

  const aiMessageId = crypto.randomBytes(7).toString('hex');

  // Token tracker for this turn — created before model resolution's usage
  // (query distillation) so root recorders exist for every downstream user.
  const stream = new EventEmitter();
  const { tracker, chatRecorder, systemRecorder } = createTurnTracker(
    stream,
    body.chatModel,
    body.systemModel,
  );
  const chartRegistry = new TurnChartRegistry();

  // System instructions deprecated; only use persona prompts
  const personaInstructionsContent = await getPersonaInstructionsOnly(
    selectedSystemPromptIds || [],
  );
  const methodologyInstructions = await getMethodologyInstructions(
    body.selectedMethodologyId ?? null,
  );

  // --- Cancellation logic ---
  const abortController = new AbortController();
  registerCancelToken(message.messageId, abortController);

  const retrievalController = new AbortController();

  // Client disconnect only removes a subscriber from the fan-out set; the run
  // is cancelled via POST /api/chat/cancel.

  // --- Ambient settings are server-authoritative (read from the DB, not the
  // request body). Memory toggles and personalization are configured in
  // Settings and applied passively, so the server owns them; private sessions
  // strip them entirely. Per-request composer choices (models, prompts, vision)
  // stay in the body. ---
  // Instance-wide auto-title toggle (default on). Read server-side like the
  // memory flags below; applies to every focus mode, panel, and private chat.
  let autoTitleEnabled = true;
  {
    const settings = getSettings([
      'memoryEnabled',
      'memoryRetrievalEnabled',
      'memoryAutoDetectionEnabled',
      'personalization.sendLocationEnabled',
      'personalization.sendProfileEnabled',
      'personalization.location',
      'personalization.about',
      'autoTitleEnabled',
    ]);
    autoTitleEnabled = getBooleanSetting(settings, 'autoTitleEnabled', true);
    const priv = !!body.isPrivate;
    // Defaults are OFF to match the Settings UI (which treats an absent key as
    // unchecked). Memory only runs after the user explicitly opts in.
    const memoryMaster = getBooleanSetting(settings, 'memoryEnabled', false);
    const memoryRetrieval = getBooleanSetting(
      settings,
      'memoryRetrievalEnabled',
      false,
    );
    const memoryAutoDetection = getBooleanSetting(
      settings,
      'memoryAutoDetectionEnabled',
      false,
    );
    const sendLocation = getBooleanSetting(
      settings,
      'personalization.sendLocationEnabled',
      false,
    );
    const sendProfile = getBooleanSetting(
      settings,
      'personalization.sendProfileEnabled',
      false,
    );

    body.memoryEnabled = !priv && memoryMaster && memoryRetrieval;
    body.memoryAutoDetection = !priv && memoryMaster && memoryAutoDetection;
    body.userLocation =
      !priv && sendLocation
        ? getStringSetting(settings, 'personalization.location', '')
        : undefined;
    body.userProfile =
      !priv && sendProfile
        ? getStringSetting(settings, 'personalization.about', '')
        : undefined;
  }

  // --- Memory retrieval ---
  let memorySection = '';
  let memoriesUsed: Array<{ id: string; content: string }> = [];

  if (body.memoryEnabled) {
    try {
      // Distill long queries before embedding to avoid exceeding model token limits.
      // Short queries are returned unchanged with zero usage.
      let queryForEmbedding = message.content;
      if (systemLlm) {
        const distillResult = await distillQueryForEmbedding(
          message.content,
          systemLlm,
          abortController.signal,
        );
        queryForEmbedding = distillResult.query;
        systemRecorder.record(distillResult.usage);
        if (distillResult.usage.total_tokens > 0) {
          console.log(
            `[memoryRetrieval] Query distilled (${message.content.length} → ${queryForEmbedding.length} chars), tokens input: ${distillResult.usage.input_tokens}, tokens output: ${distillResult.usage.output_tokens}, total tokens: ${distillResult.usage.total_tokens}\nDistilled query: "${queryForEmbedding}"`,
          );
        }
      }

      const relevantMemories = await retrieveRelevantMemories(
        queryForEmbedding,
        embedding,
        { workspaceId: resolvedWorkspaceId },
      );
      if (relevantMemories.length > 0) {
        memorySection = buildMemorySection(relevantMemories);
        memoriesUsed = relevantMemories.map((m) => ({
          id: m.id,
          content: m.content,
        }));
      }
    } catch (err) {
      console.warn(
        'Memory retrieval failed, continuing without memories:',
        err,
      );
    }
  }

  let workspaceSuffix = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const workspaceExtraTools: any[] = [];
  if (resolvedWorkspaceId) {
    try {
      workspaceSuffix = await buildWorkspaceSystemPromptSuffix({
        workspaceId: resolvedWorkspaceId,
      });

      workspaceExtraTools.push(
        ...fileTools(workspaceFamily, { visionCapable: !!body.imageCapable }),
      );
    } catch (err) {
      console.warn('Failed to build workspace context:', err);
    }
  }

  if (signal?.aborted) {
    cleanupCancelToken(message.messageId);
    return { status: 499, body: { error: 'Request cancelled by user' } };
  }

  // Save user message to DB first, so the DB is authoritative before we read from it
  await handleHistorySave(
    message,
    humanMessageId,
    body.focusMode,
    body.files,
    body.messageImages,
    body.isPrivate,
    body.workspaceId,
    pageCapture && {
      url: pageCapture.url,
      title: pageCapture.title,
      truncated: pageCapture.truncated,
    },
  );

  if (pageCaptureContext) {
    await persistToolContextRow({
      chatId: message.chatId,
      parentMessageId: humanMessageId,
      kind: 'page_capture',
      invoker: 'user',
      body: pageCaptureContext,
      metadataExtras: { url: pageCapture!.url },
    });
  }

  // Resolve invoked skill set (UI hints + server-side /skill-name scan).
  // We need this both for persistence below and for the agent prompt later.
  const allSkillsForChat = await resolveSkillsForChat(resolvedWorkspaceId);
  const invokedSkillNames = findInvokedSkillNames(
    allSkillsForChat,
    message.content,
    body.invokedSkills,
  );

  // SimplifiedAgent separately injects the resolved bodies into this turn.
  await persistInvokedSkills({
    chatId: message.chatId,
    parentMessageId: humanMessageId,
    skills: allSkillsForChat,
    names: invokedSkillNames,
  });

  // The current user message reaches the agent as the query, so replaying it
  // in history would send it twice.
  const history =
    existingChat?.monitorRole === 'main'
      ? await monitorChatHistory(
          message.chatId,
          body.chatModel?.contextWindowSize,
          humanMessageId,
        )
      : await loadChatHistory(message.chatId, {
          excludeMessageId: humanMessageId,
        });

  // Build a stable thread_id for LangGraph checkpointing: messageId:startedAt
  // Using startedAt avoids collisions on regenerate/retry of the same user message.
  const runStartedAt = Date.now();
  const threadId = `${humanMessageId}:${runStartedAt}`;
  const runConfig = createAgentRunConfig({
    chatModelRef: body.chatModel,
    systemModelRef: body.systemModel ?? body.chatModel,
    focusMode: body.focusMode,
    fileIds: body.files ?? [],
    personaInstructions: personaInstructionsContent,
    methodologyInstructions,
    userLocation: body.userLocation ?? null,
    userProfile: body.userProfile ?? null,
    workspaceId: resolvedWorkspaceId,
    isPrivate: body.isPrivate ?? false,
    chatId: message.chatId,
    messageId: humanMessageId,
    aiMessageId,
    interactiveSession: true,
    workspaceSuffix,
    memoryEnabled: body.memoryEnabled ?? false,
    clock,
    panel: panelConfig ?? null,
    ...(body.browserTab && { browserTab: body.browserTab }),
    ...(body.imageCapable && { imageCapable: true }),
    ...(existingChat?.monitorRole === 'main' &&
      existingChat.monitorId && {
        monitor: {
          id: existingChat.monitorId,
          mainChatId: message.chatId,
          mode: 'interactive' as const,
        },
      }),
  });

  const handler = new SimplifiedAgent({
    dependencies: {
      chatLlm,
      systemLlm: systemLlm!,
      embeddings: embedding,
      emitter: stream,
      tokenTracking: { tracker, chatRecorder, systemRecorder },
    },
    run: runConfig,
    context: {
      signal: abortController.signal,
      retrievalSignal: retrievalController.signal,
      threadId,
      memorySection,
      invokedSkillNames,
      chartRegistry,
    },
  });

  // Register run in hub (idempotent — isNew=false if already live)
  const { run, isNew } = startRun({
    chatId: message.chatId,
    messageId: humanMessageId,
    aiMessageId,
    threadId,
    emitter: stream,
    abortController,
    retrievalController,
    chartRegistry,
    configSnapshot: runConfig,
    modelSnapshot,
    // Panel turns fan out across executors, so there is no one agent to steer.
    followup: panelConfig
      ? undefined
      : chatFollowup(message.chatId, followupTemplateOf(body)),
  });

  if (isNew) {
    try {
      // Wire event listeners + insert empty assistant row
      await attachRunHost({
        run,
        startTime,
        userMessageId: humanMessageId,
        usedLocation: body.userLocation ? body.userLocation.length > 0 : false,
        usedPersonalization: body.userProfile
          ? body.userProfile.length > 0
          : false,
        memoriesUsed,
        configSnapshot: runConfig,
        titleGen: {
          systemLlm: systemLlm!,
          systemRecorder,
          tracker,
          autoTitleEnabled,
        },
      });
    } catch (err) {
      // Clean up the dangling run entry before rethrowing
      evictByChatId(run.chatId);
      throw err;
    }

    // Build combined extra tools: workspace tools + MCP tools.
    // MCP discovery is non-fatal; a failure omits those tools for this turn only.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const extraTools: any[] = [...workspaceExtraTools];
    try {
      const mcpTools = await buildMcpLangchainTools({
        workspaceId: resolvedWorkspaceId,
      });
      extraTools.push(...mcpTools);
    } catch (e) {
      console.warn('[mcp] Failed to build MCP tools for this turn:', e);
    }
    const workspaceTools = extraTools.length > 0 ? extraTools : undefined;

    if (panelConfig) {
      // Panel mode: run executors to completion, merge their sources, then
      // fire the chat model as an ordinary agent run augmented with the
      // executors' answers + merged citation set, synthesizing the final
      // answer. Fired in an async IIFE (not awaited) so the HTTP response can
      // subscribe immediately.
      (async () => {
        try {
          // Use the isolated executor instances captured before the run was
          // registered. Unavailable references stay out of execution rather
          // than being replaced by a default model.
          const executors: ResolvedExecutor[] = (
            resolvedPanelExecutors ?? []
          ).filter((e): e is ResolvedExecutor => e !== null);
          if (executors.length < 2) {
            throw new Error(
              'Fewer than 2 panel executor models could be resolved.',
            );
          }

          const coordinator = new PanelCoordinator({
            executors,
            systemLlm: systemLlm!,
            embeddings: embedding,
            parentEmitter: stream,
            signal: abortController.signal,
            messageId: message.messageId,
            retrievalSignal: retrievalController.signal,
            userLocation: body.userLocation,
            userProfile: body.userProfile,
            memorySection,
            personaInstructions: personaInstructionsContent,
            methodologyInstructions,
            clock,
            tracker,
            systemModelRef: body.systemModel ?? body.chatModel,
          });

          const { executorResults, mergedSources } = await coordinator.run(
            pageCaptureContext
              ? `${pageCaptureContext}\n\n${message.content}`
              : message.content,
            history,
            body.files,
            body.focusMode,
            body.messageImageIds,
          );

          // Inject the synthesis context as a system turn ahead of the query.
          const synthesisContext = buildOrchestratorSynthesisContext({
            userPrompt: message.content,
            executorResults,
            mergedSources,
          });
          const orchestratorHistory = [
            ...history,
            new SystemMessage(synthesisContext),
          ];

          const initialDocuments = deduplicateDocuments([
            ...mergedSources,
            ...pageCaptureDocs,
          ]);
          await handler.searchAndAnswer({
            query: message.content,
            history: orchestratorHistory,
            messageImageIds: body.messageImageIds,
            extraTools: workspaceTools,
            initialDocuments,
            turnContext: pageTurnContext(initialDocuments),
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error('[panel] coordination failed:', err);
          emitStreamEvent(stream, { type: 'agent_error', data: msg });
        }
      })();
    } else {
      // Fire agent (not awaited — runs independently until end/error)
      handler.searchAndAnswer({
        query: message.content,
        history,
        messageImageIds: body.messageImageIds,
        extraTools: workspaceTools,
        initialDocuments: pageCaptureDocs,
        turnContext: pageTurnContext(pageCaptureDocs),
      });
    }

    // Post-response automatic memory extraction (fire-and-forget)
    // If a workspace is active, only run if autoMemoryEnabled is explicitly ON (=1).
    const autoMemoryAllowed =
      body.memoryAutoDetection &&
      (!resolvedWorkspace || resolvedWorkspace.autoMemoryEnabled === 1);
    if (autoMemoryAllowed && systemLlm) {
      const capturedChatId = message.chatId;
      const capturedWorkspaceId = resolvedWorkspaceId;
      onStreamEvent(stream, (event) => {
        if (event.type !== 'agent_end') return;
        // Re-query the chat to get the authoritative workspaceId — handleHistorySave
        // runs fire-and-forget, so by stream end the row should exist.
        db.query.chats
          .findFirst({ where: eq(chats.id, capturedChatId) })
          .then((chat) => {
            const wsId = chat?.workspaceId ?? capturedWorkspaceId;
            return processExtraction(
              message.content,
              '', // assistant response text is captured in runHost
              systemLlm!,
              embedding,
              capturedChatId,
              wsId,
            );
          })
          .then((result) => {
            if (result.saved > 0 || result.updated > 0) {
              pushEvent(run, {
                type: 'memory_updated',
                data: {
                  saved: result.saved,
                  updated: result.updated,
                  memoryIds: result.memories.map((m) => m.id),
                },
              });
            }
            if (result.blocked > 0) {
              console.log(
                `Memory extraction: ${result.blocked} blocked (sensitive content)`,
              );
            }
          })
          .catch((err) => {
            console.warn('Post-response memory extraction failed:', err);
          });
      });
    }
  }
  return { run };
}
