---
name: yaawc-api-endpoints
description: Generic HTTP route conventions and /api/chat run flow; defer subsystem routes to their specialized skills.
---

# API Endpoints & Data Flow

## Chat Endpoint (`POST /api/chat`)

**Source**: `src/app/api/chat/route.ts`

```typescript
{
  message: { messageId: string; chatId: string; content: string };
  focusMode: string;     // "webSearch" | "localResearch" | "chat"
  files: string[];
  chatModel: { provider: string; name: string; contextWindowSize?: number; reasoningEffort?: ReasoningEffort };
  systemModel?: { provider: string; name: string; contextWindowSize?: number; reasoningEffort?: ReasoningEffort };
  // Embedding model is NOT sent — resolved server-side from app_settings
  selectedSystemPromptIds: string[];  // persona prompt IDs (legacy name)
  selectedMethodologyId?: string;
  messageImageIds?: string[];
  messageImages?: Array<{ imageId: string; fileName: string; mimeType: string }>;
  // userLocation/userProfile/memory flags are server-authoritative (read from
  // app_settings, client values overwritten); private sessions strip them
  isPrivate?: boolean;
  workspaceId?: string | null;
  imageCapable?: boolean;
  invokedSkills?: string[];
  panel?: PanelConfig;   // see yaawc-agent-panel
  browserTab?: { url: string; title: string };  // browser-extension turns
  pageCaptureId?: string;  // from POST /api/page-captures; 410 once expired
}
```

**Idempotency**: if `message.messageId` already has a live run (`running`/`awaiting_user`), the request re-subscribes instead of starting a duplicate.

**Response**: NDJSON stream of typed `StreamEvent`s — the full vocabulary (types, payloads, `messageEnd`, `gone`) is owned by `yaawc-streaming-events`.

### Data flow

`POST /api/chat` is a thin wrapper over `startChatTurn` (`src/lib/chat/startTurn.ts`), which also starts a steered run's follow-up turn through the run's `followup` hook (`chatFollowup`).

```
POST /api/chat
  → idempotency check (getRun) → re-subscribe if live
  → resolve workspace; workspace.modelOverride overwrites body models (server-side pin —
    unresolvable pinned model = 400 with workspace-specific message)
  → validate model refs → resolveChatAndEmbedding() → request-local effective Chat/System refs + chatLlm, systemLlm, embedding
  → memory retrieval → handleHistorySave() → resolveSkillsForChat()
  → loadChatHistory() (compaction-aware; monitorChatHistory() bounds a monitor main chat)
  → new SimplifiedAgent + startRun() + attachRunHost() → searchAndAnswer() (fire-and-forget)
  → subscribe(run, 0, req.signal) → stream to client
```

If `systemModel` is omitted it falls back to the complete Chat reference, including effective reasoning effort. Malformed effort values return HTTP 400; valid stale values resolve against current capabilities without rewriting durable definitions. Backgrounded runs persist; clients reconnect via the stream route below. Interrupts pause the run (`awaiting_user`); resume via `/api/chat/runs/resume`.

## Run Management

| Endpoint                            | Method      | Purpose                                                                                                                   |
| ----------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `/api/chat/cancel`                  | POST        | Hard-cancel. `{ messageId }`                                                                                              |
| `/api/chat/compact`                 | POST        | Summarize history. `{ chatId, instructions?, chatModel?, systemModel? }` → `{ compactionSummary, tokensBefore/After }`    |
| `/api/chat/runs/active`             | GET         | Running/awaiting runs → `{ active, stale, unreadCount, monitorUnreadCount, awaitingAttentionCount }`                      |
| `/api/chat/runs/[messageId]/stream` | GET         | Re-attach to a run. `from=<seq>`, `chatId` → NDJSON stream or `{"type":"gone"}`                                           |
| `/api/chat/runs/resume`             | POST        | Resume paused run. `{ approvalId, response }` or `{ resumeMap }`                                                          |
| `/api/chat/steer`                   | POST/DELETE | Queue a steer `{ messageId, content }` → `{ steerId }`; withdraw `{ messageId, steerId }`. 409 once not accepted/received |
| `/api/approvals/pending`            | GET         | Pending interrupt approvals. `?chatId=`                                                                                   |

## Chats, Messages, Config

| Endpoint                                                  | Method            | Purpose                                                                                                                                                                                                                       |
| --------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/chats`                                              | GET               | List. `limit`, `offset`, `q`, `pinned=1`, `scheduled=0/1`, `workspaceId(s)` → `{ chats, total, hasMore, … }`                                                                                                                  |
| `/api/chats/[id]`                                         | GET/PATCH/DELETE  | One chat; PATCH renames (locks title against auto-regeneration)                                                                                                                                                               |
| `/api/chats/[id]/messages/[messageId]`                    | DELETE            | Truncate the conversation from one of the person's own messages → `{ artifactIds }` (pages destroyed outright); 400 for the opening message or an assistant row, 409 while the chat's durable run marker or a hub run is live |
| `/api/chats/[id]/messages/[messageId]/preview`            | GET               | `{ items, more, artifactIds }` — the removal set a delete applies, for its confirmation dialog; identical rejection contract                                                                                                  |
| `/api/chats/[id]/seen`                                    | POST              | Mark latest run viewed → `{ historyCount }`                                                                                                                                                                                   |
| `/api/chats/search`                                       | GET               | Full-text search                                                                                                                                                                                                              |
| `/api/messages/[messageId]`                               | GET               | One message                                                                                                                                                                                                                   |
| `/api/config`                                             | GET               | Server configuration and provider metadata                                                                                                                                                                                    |
| `/api/auth/session`                                       | GET/POST/DELETE   | Public. `{ passwordSet, authenticated, encryptionConfigured }` / sign in / sign out                                                                                                                                           |
| `/api/auth/password`                                      | POST/PATCH/DELETE | Set or reset with the passphrase / change / turn off (the last two need a session and the current password)                                                                                                                   |
| `/api/models`                                             | GET               | Available models per provider and provider metadata                                                                                                                                                                           |
| `/api/providers/openai-compatible` (+`[id]`, `[id]/test`) | CRUD/Test         | Named provider definitions with redacted headers; discovery test bypasses enabled filtering                                                                                                                                   |
| `/api/tools`                                              | GET               | Tool listing                                                                                                                                                                                                                  |
| `/api/suggestions`                                        | POST              | Follow-ups. `{ chatHistory, chatModel?, selectedSystemPromptIds? }`                                                                                                                                                           |
| `/api/autocomplete`                                       | GET               | OpenSearch suggestions. `?q=`                                                                                                                                                                                                 |
| `/api/system-prompts(/[id])`                              | CRUD              | Persona/methodology prompts                                                                                                                                                                                                   |
| `/api/uploads/images(/[id])`                              | POST/GET          | Upload (multipart) / serve images — see `yaawc-image-attachments`                                                                                                                                                             |
| `/api/uploads`                                            | POST              | Document upload for file search: extract → chunk → embed → `{ files: [{ fileName, fileExtension, fileId }] }`                                                                                                                 |
| `/api/tts(/stream)`                                       | GET/POST          | Voice list / speech synthesis (Kokoro, `mode: read\|narrate` — narrate LLM-rewrites and caches per message)                                                                                                                   |
| `/api/images`, `/api/videos`                              | POST              | Image / video search                                                                                                                                                                                                          |
| `/api/opensearch`                                         | GET               | OpenSearch description XML                                                                                                                                                                                                    |

## Subsystem Routes

Domain skills own their route contracts and failure semantics:

- `/api/workspaces/*`, `/api/chats/[id]/files*` — `yaawc-workspace-files`
- `/api/monitors/*` — `yaawc-monitors`
- `/api/artifacts/*` — `yaawc-artifacts`
- `/api/workflows/*`, `/api/schedules/*` — `yaawc-automation`
- `/api/skills/*` — `yaawc-runtime-skills`
- `/api/dashboard/*` — `yaawc-dashboard-widgets`
- `/api/mcp/*` — `yaawc-mcp-integration`
- `/api/providers/openai-compatible/*` — named OpenAI-compatible provider CRUD/Test; headers are write-only and encrypted in `openai_compatible_providers`
- `/api/uploads/images/*` — `yaawc-image-attachments`
- `/api/settings` — `yaawc-settings-persistence`
- `/api/page-captures` — `yaawc-browser-extension`

Memory routes remain generic CRUD under `/api/memories/*`; preserve scoped filtering, paging, wipe-all semantics, and `/reindex` behavior.

## Adding a route

Use Next.js App Router named `GET`/`POST`/`PATCH`/`PUT`/`DELETE` exports. Parse and validate at the boundary, with `route()` and `parseBody(req, zodSchema)` from `src/lib/api/route.ts` for JSON routes (malformed or invalid input is a 400), return structured JSON errors with the established status code, and keep domain logic in `src/lib/` rather than the route. Streaming responses use `TransformStream` and the existing typed NDJSON/SSE vocabulary.

For UI callers, add a TanStack Query hook under `src/lib/hooks/api/` using `apiFetch` and keys from `qk`; mutations invalidate their owned keys. Add the lowest-level test that proves the route boundary.

## Conventions

- `src/proxy.ts` runs on every path and is the only place the password is enforced. With a password set, a route is private unless `src/lib/auth/gate.ts` lists its exact path; without a session, API calls get a 401 marked `X-YAAWC-Auth: required` and pages redirect to `/login?next=`. Add a path to that list only when its caller cannot send a cookie and it exposes nothing private. The proxy shares no module state with routes, so it reads the hash per request.
- `src/proxy.ts` refuses cross-site writes with a 403: a non-GET/HEAD/OPTIONS request that carries an `Origin` must match `Host`, `X-Forwarded-Host`, or `BASE_URL`. Never change state in a `GET` handler; the check skips it.
- Export named HTTP method functions; catch expected failures and return structured `NextResponse.json()` errors.
- Never expose secrets or unscoped rows in response payloads.
- Streaming endpoints use `TransformStream` plus typed JSON lines; the chat vocabulary belongs to `yaawc-streaming-events`.
