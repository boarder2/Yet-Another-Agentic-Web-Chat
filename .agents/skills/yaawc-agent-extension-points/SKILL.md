---
name: yaawc-agent-extension-points
description: Add an agent tool, model provider, or focus mode; use yaawc-api-endpoints for routes.
---

# Agent Extension Points

Established recipes for extending agent tools, model providers, and focus modes. Match existing files in each directory. Generic HTTP routes belong to `yaawc-api-endpoints`; subsystem routes belong to their domain skill.

## Configured OpenAI-compatible providers

OpenAI-compatible endpoints are data, not code registrations. Manage them through `/api/providers/openai-compatible` or **Settings → AI Models → OpenAI-Compatible Providers**. Each named row stores a canonical HTTP(S) `/v1` URL, enabled and embeddings flags, the named reasoning-effort levels the endpoint accepts, and individually encrypted write-only headers. Discovery runs from the YAAWC server process/container via `GET /v1/models`; enabled rows supply streaming Chat Completions models, and the optional embeddings flag exposes every discovered ID. Do not add a dedicated provider registry, manual model-ID branch, or client-side fetch for one of these endpoints.

`/v1/models` advertises no reasoning capability, so a provider's supported effort levels are declared on its row and never inferred from a model name — the profile tables in `reasoningEffort.ts` stay first-party only. The declaration is copied onto each catalog entry, which is what gates the composer selectors, `/api/models` capability metadata, and stale-value clamping. A selected level then travels the shared effort contract (Chat Completions `reasoning_effort`, `off` → `none`) rather than a compatible-provider-specific request shape.

Provider requests must use the server/container-reachable URL, reject redirects, and keep upstream errors sanitized. Chat Completions request bodies omit message-level `name` fields on non-tool messages for compatibility with stricter endpoints; tool names and tool-call identifiers are preserved, and LangChain's internal messages are unchanged. See the provider route contract in `yaawc-api-endpoints` and the implementation under `src/lib/providers/openaiCompatible/`.

## New Agent Tool (`src/lib/tools/agents/`)

1. **Create the tool** with `defineTool` (`src/lib/tools/defineTool.ts`) — it validates against the typed `ToolContext` (`toolContext.ts`) and provides `runtime.persist(...)`:

```typescript
export const myTool = defineTool(
  async (input, runtime) => {
    const { systemLlm, embeddings, emitter } = runtime.context; // typed ToolContext
    const state = getCurrentTaskInput() as SimplifiedAgentStateType;
    // work…
    return new Command({
      update: {
        relevantDocuments: documents, // merges via append reducer
        messages: [new ToolMessage({ content: summary, tool_call_id: runtime.toolCallId })],
      },
    });
  },
  { name: 'my_tool', description: '…shown to the LLM…', schema: z.object({ … }) },
);
```

2. **Register** in `src/lib/tools/agents/index.ts`. Static arrays: `allAgentTools` (webSearch, no files), `webSearchTools` (excludes fileSearchTool), `fileSearchTools`, `coreTools` (chat mode — includes imageGeneration, chatHistorySearch, getChatMessages, readSkill). Interactive tools (`codeExecutionTool`, `askUserTool`, `editSkillTool`) are appended at runtime by `withInteractiveTools()` — use the dynamic getters (`getAllAgentTools()`, `getWebSearchTools()`, `getCoreTools()`, `getLocalResearchTools()`) when building tool lists at runtime.

3. **Icon/label**: add cases for the tool's `type` string in `getIcon()` and `formatToolMessage()` in `src/components/MessageActions/ToolCall.tsx`. Lifecycle events and widget rendering are automatic (see `yaawc-streaming-events`); tool attrs (`query`, `url`, …) are extracted by `handleToolStart` in `simplifiedAgent.ts`.

`search_yaawc_docs` is a built-in system tool, not a user-toggleable tool: append it only through the dynamic top-level getters so chats, private/workflow/scheduled runs, panel executors, and panel synthesis receive it. Keep it out of `allAgentTools` and other static deep-subagent arrays; the final capability-grounding prompt layer is assembled by `SimplifiedAgent`.

Run-context tools are appended in `getToolsForFocusMode()` from the run config rather than registered statically: the monitor tools (`runConfig.monitor`) and `read_page`/`screenshot_page` (`runConfig.browserTab`, interactive non-panel runs only; screenshots also need `runConfig.imageCapable` — `yaawc-browser-extension`).

Conventions: use `systemLlm` for internal LLM calls (never the chat LLM); emit extra events via `emitStreamEvent(runtime.context.emitter, …)` (like `todoListTool`); check `runtime.context.retrievalSignal?.aborted` in long loops for hard cancellation.

## New first-party LLM provider (`src/lib/providers/`)

Use this path only for a provider that needs a dedicated SDK, protocol, or maintained capability metadata. A first-party provider should:

1. Create `myProvider.ts` exporting `PROVIDER_INFO = { key, displayName }` and an async `loadMyProviderChatModels()` that fetches the model list from the provider API (not hardcoded), filters non-chat models, wraps each in the LangChain class (`ChatOpenAI`, …), and returns `{}` on any error (graceful degradation).
2. **API key is DB-backed, never config.toml** (the `MODELS` config block is legacy, read only by the one-time boot migration): add `'model.myprovider'` to `CREDENTIAL_KEYS` in `src/lib/credentials.ts`, an exported getter in `src/lib/config.ts` (`getMyProviderApiKey = () => getCredential('model.myprovider')`), and a field in Settings → API Keys (`ApiKeysSection` + `/api/config` plumbing).
3. Register: add to `PROVIDER_METADATA` in `src/lib/providers/metadata.ts` (a keyed object, deliberately import-free so client components can use it) and the `chatModelProviders` map in `src/lib/providers/index.ts`; optionally `embeddingModelProviders`.

## New Focus Mode

1. Add an entry (`key`, `title`, `description`) to `focusModes` in `src/lib/focusModes.ts` — the UI buttons render from this array, no component change needed.
2. Create the system prompt in `src/lib/prompts/simplifiedAgent/` (see `yaawc-prompt-system` for the layering).
3. In `src/lib/search/simplifiedAgent.ts`: add a `case` in `getToolsForFocusMode()` returning a tool set from the dynamic getters, and a `case` in the prompt-selection `switch` in `createEnhancedSystemPrompt()`.

The chat route passes the focus-mode string through without an allow-list check; unknown modes fall through to `webSearch` with a console warning. User-originated agents must retain the invariant `search_yaawc_docs` system tool and final capability-grounding guidance across every focus mode; do not add it to the user tool picker or deep-research subagents.
