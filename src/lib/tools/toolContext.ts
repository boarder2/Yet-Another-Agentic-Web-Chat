import { z } from 'zod';
import type { EventEmitter } from 'events';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { CachedEmbeddings } from '@/lib/utils/cachedEmbeddings';
import type { TokenTracker, Recorder } from '@/lib/tokens/tracker';
import type { CapabilityRuntimeFacts } from '@/lib/capabilities/availability';
import type { TurnChartRegistry } from '@/lib/chart/turnChartRegistry';
import type { SourceRegistry } from '@/lib/search/sourceRegistry';
import { runClockSchema } from '@/lib/clock';
import { agentMonitorConfigSchema } from '@/lib/search/agentRunConfig';

/**
 * Per-run context handed to every tool via LangChain's native `ToolRuntime`
 * (see `defineTool.ts`). Mirrors what `SimplifiedAgent` previously stuffed into
 * `RunnableConfig.configurable` — same fields, now typed and validated instead
 * of hand-parsed per tool. `thread_id` stays LangGraph-owned in `configurable`,
 * not here.
 */
export const toolContextSchema = z.object({
  emitter: z.custom<EventEmitter>(),
  retrievalSignal: z.custom<AbortSignal>().optional(),
  messageId: z.string().optional(),
  /** The assistant row this turn is writing into; what durable rows anchor to. */
  assistantMessageId: z.string().optional(),
  systemLlm: z.custom<BaseChatModel>(),
  workspaceId: z.string().nullable().optional(),
  embeddings: z.custom<CachedEmbeddings>(),
  interactiveSession: z.boolean(),
  fileIds: z.array(z.string()),
  chatId: z.string().optional(),
  isPrivate: z.boolean(),
  llm: z.custom<BaseChatModel>(),
  runId: z.string(),
  userLocation: z.string().optional(),
  userProfile: z.string().optional(),
  /** The turn's pinned clock; child runs inherit it. */
  clock: runClockSchema,
  tracker: z.custom<TokenTracker>(),
  chatRecorder: z.custom<Recorder>(),
  systemRecorder: z.custom<Recorder>(),
  /** Current turn's short-handle → private chart registry. */
  chartRegistry: z.custom<TurnChartRegistry>(),
  /** Numbers every source a tool returns, so its citation resolves. */
  sourceRegistry: z.custom<SourceRegistry>(),
  /** Set when the turn belongs to a monitor; gates the monitor tools. */
  monitor: agentMonitorConfigSchema.optional(),
  /**
   * Non-sensitive local facts used only for safe capability availability.
   * Deferred: resolving these hits settings/provider storage, and only the rare
   * status branch of `search_yaawc_docs` ever reads them.
   */
  capabilityFacts: z.custom<() => CapabilityRuntimeFacts>().optional(),
});

export type ToolContext = z.infer<typeof toolContextSchema>;
