# Topic Monitors — Implementation Plan

Status: approved design, not started. Branch: `feature/topic-monitors` (worktree `.claude/worktrees/topic-monitors`, based on `develop`).

This document is the single source of truth for building Topic Monitors. It is written for an orchestrating agent that will drive the implementation to completion, including tests and docs, mostly by delegating stages to subagents. Read all of it before starting. Delete this file in the final stage once `docs/capabilities/monitors.md` and the `yaawc-monitors` skill exist (capability docs describe current behavior only; this plan is history).

---

## 1. Product definition (locked decisions)

These were decided with the user. Do not re-litigate them; if implementation reveals one is infeasible, stop and ask the user via `AskUserQuestion`.

1. **A monitor is a natural-language prompt plus a cadence.** There are no monitor "kinds" (no story/event/source/threshold types, no numeric threshold logic). Everything the monitor does is driven by its prompt.
2. **Each monitor owns a dedicated, long-running main chat.** Updates land there. The user can converse in it like any chat (ask follow-ups, request changes).
3. **Each monitor has persistent storage the agent manages**: chat-owned files (a generalization of workspace files), always auto-accepted, readable and writable by both checks and interactive turns, and viewable/editable by the user.
4. **Checks run headlessly on the cadence, each in its own hidden check chat.** The full transcript of every check (silent or not) is auditable in a separate check log, never in the main chat.
5. **Silence is the default.** A check posts to the main chat only when the agent decides something is worth reporting.
6. **Check transcripts are purged** by a separate, global setting: `monitorCheckRetentionDays`, default **7**. This covers every check (silent, update, error, skipped). Updates already posted to the main chat are kept. Main chats are exempt from all chat retention.
7. **Change rules** (prompt, cadence, timezone, status):

   | Change                                            | During a check (headless) | During an interactive turn in the main chat | User via UI |
   | ------------------------------------------------- | ------------------------- | ------------------------------------------- | ----------- |
   | Reduce cadence (strictly less frequent, see §5.4) | Auto-apply + notice       | Auto-apply + notice                         | Direct      |
   | Pause / complete                                  | Auto-apply + notice       | Auto-apply + notice                         | Direct      |
   | Increase or re-time cadence, change timezone      | Proposal only             | Approval interrupt                          | Direct      |
   | Edit prompt                                       | Proposal only             | Approval interrupt                          | Direct      |
   | Resume (paused/completed → active)                | Proposal only             | Approval interrupt                          | Direct      |

   "Notice" = a writer-authored notification in the main chat that marks it unread and offers **Undo**. Every applied change creates a revision. User-initiated changes (UI, accepted proposals, undo) apply directly and produce no notice.

8. **Workspace-owned when created in a workspace**: the monitor and its chats carry the workspace id and run with the workspace's instructions, files (read-only from the monitor's perspective), and MCP scope. Monitor storage is separate from workspace files.
9. **Delivery is in-app only** for v1: unread state on the main chat, plus a Monitors page acting as the inbox. No push/email/webhook.
10. **Search recency filter** is a prerequisite and ships as a general improvement to web search.

### Out of scope for v1

External notifications; adaptive cadence the agent may _increase_; feedback/rating of updates; digest mode; monitors in private sessions; panel (multi-model) monitors; numeric threshold logic; a global minimum cadence floor.

---

## 2. Glossary (add to `CONTEXT.md` in the docs stage)

- **Monitor** — a standing prompt + cadence + storage + main chat. _Avoid_: watcher, alert, tracker.
- **Main chat** — the monitor's user-facing chat; receives updates, notices, proposals; hosts interactive turns.
- **Check** — one scheduled (or "Check now") headless execution of a monitor. _Avoid_: poll, run (ambiguous with agent runs).
- **Check chat** — the hidden chat holding one check's full transcript.
- **Check log** — the per-monitor list of checks with outcomes, linking to check chats.
- **Update** — a check's answer copied into the main chat because the check's outcome was `update`.
- **Notice** — a writer-authored main-chat entry recording an agent-applied reducing change, with Undo.
- **Proposal** — a pending, user-resolvable change created by a check (it cannot ask for approval headlessly).
- **Monitor storage** — the monitor's chat-owned files.

---

## 3. Architecture overview

```
cron (scheduler) ──► runMonitorCheck(monitorId, trigger)
                       │  skip if monitor not active / main chat has a live run / check already running
                       ▼
                 create check chat (hidden, monitorRole='check') + monitor_checks row
                       ▼
                 SimplifiedAgent (headless, interactiveSession=false)
                   context.monitor = { id, mainChatId, mode: 'check', checkId }
                   system prompt + monitor section (prompt, cadence, times, storage index, rules)
                   history = bounded main-chat history
                   tools = web-search toolset + monitor storage tools + set_check_outcome + change_monitor
                       ▼
                 fold events (shared headless folding, extracted from scheduled runner)
                       ▼
     outcome=update ─► copy final answer (+sources, charts) into main chat, mark unread
     outcome=silent ─► nothing in main chat
     change_monitor  ─► reducing: apply + notice  |  otherwise: proposal widget in main chat
                       ▼
                 finalize monitor_checks row + monitors.lastCheck*

Main chat interactive turn: normal startChatTurn path with context.monitor = { mode: 'interactive' }
  → same monitor section + storage tools + change_monitor (non-reducing changes interrupt for approval)
```

Key reuse points (read before designing anything new):

| Need                                 | Reuse                                                                                                                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Headless execution + event folding   | `src/lib/scheduledTasks/runner.ts` (`executeScheduleRun`) — extract the folding into a shared module (Stage 2)                                                                |
| Cron registration, boot sweep        | `src/lib/scheduledTasks/scheduler.ts`, `src/instrumentation.ts`                                                                                                               |
| Cron validation/description          | `src/lib/scheduledTasks/validation.ts`, presets in `presets.ts`; `cron` package (`CronTime`) for fire enumeration — no new dependency                                         |
| Approval interrupt + apply on accept | `schedule_change` flow: `scheduledTaskTools.ts` (`interrupt`, `stateFingerprint`), `src/lib/runs/runHost.ts` (toolKind handling ~L430/518/618), `approvalRequests` table enum |
| Chat-managed CRUD tool pattern       | `src/lib/tools/agents/scheduledTaskTools.ts`, registered in `ALWAYS_ON_TOOLS` (`src/lib/tools/agents/index.ts`)                                                               |
| File storage with CAS                | `src/lib/workspaces/files.ts`, `paths.ts`, tools in `src/lib/tools/workspace/`, UI `FilesTab`/`FileViewer`                                                                    |
| Widget envelopes                     | `src/lib/widgets/envelope.ts` (`WidgetKind`), dispatched by `MarkdownRenderer`                                                                                                |
| Unread state                         | `chats.lastRunViewed` (0 = unread) — already drives History unread badges                                                                                                     |
| History building                     | `src/lib/utils/buildHistory.ts` (merges adjacent same-role messages; skips `system`/`compaction`)                                                                             |
| Retention                            | `src/lib/retention/cleanup.ts`, `deleteChat.ts`, settings getters in `src/lib/settings/server.ts`, UI `src/app/settings/sections/RetentionSection.tsx`                        |
| Run config / tool context            | `src/lib/search/agentRunConfig.ts` (`createAgentRunConfig`, zod-encoded snapshot)                                                                                             |
| Model refs                           | `ModelRef`, `resolveChatAndEmbedding` (`src/lib/providers/resolveModels.ts`), `parseModelRef`                                                                                 |
| Clock                                | `clockInZone` / `getRequestClock` (`src/lib/clock.ts`)                                                                                                                        |

---

## 4. Data model

Edit `src/lib/db/schema.ts` only, then `npm run db:generate`. Never hand-write `drizzle/`. Schema changes must be serialized (one stage at a time) because generated migrations conflict.

### 4.1 `chats` (new columns)

- `monitorId: text` — set on a monitor's main chat and all its check chats.
- `monitorRole: text enum ['main','check']`.

### 4.2 `monitors`

| column                                                                                                         | notes                                                           |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `id` text pk uuid                                                                                              |                                                                 |
| `chatId` text not null, unique                                                                                 | main chat                                                       |
| `title` text not null                                                                                          |                                                                 |
| `prompt` text not null                                                                                         |                                                                 |
| `cronExpression` text not null, `timezone` text not null                                                       | validated with existing helpers                                 |
| `chatModel` json `ModelRef` not null, `systemModel` json `ModelRef \| null`                                    | used by checks; resolved at fire time like schedules            |
| `workspaceId` text null                                                                                        | ownership                                                       |
| `status` enum `active \| paused \| completed`                                                                  |                                                                 |
| `statusReason` text null                                                                                       | e.g. agent reason, "workspace deleted"                          |
| `revision` integer not null default 1                                                                          | bumps on every applied change; proposal staleness discriminator |
| `lastCheckAt`, `lastCheckStatus` enum `silent \| update \| skipped \| error`, `lastCheckError`, `lastUpdateAt` |                                                                 |
| `createdAt`, `updatedAt`                                                                                       |                                                                 |

### 4.3 `monitor_revisions`

`id`, `monitorId`, `revision` (unique with monitorId), snapshot of `prompt`, `cronExpression`, `timezone`, `status`, `actor` enum `user \| agent`, `source` enum `create \| ui \| chat_approval \| check_auto \| interactive_auto \| proposal_accept \| undo`, `reason` text null, `checkId` text null, `createdAt`. Retained for the monitor's lifetime (small).

### 4.4 `monitor_checks`

`id`, `monitorId`, `chatId` (check chat; null for skipped), `trigger` enum `cron \| manual \| create`, `status` enum `running \| silent \| update \| skipped \| error`, `skipReason`, `error`, `modelStats` json, `filesChanged` json (`string[]`), `startedAt`, `finishedAt`. Purged with check chats.

### 4.5 `monitor_proposals`

`id`, `monitorId`, `checkId`, `changes` json (`{ prompt?, cronExpression?, timezone?, status? }`), `reason`, `baseRevision` integer, `status` enum `pending \| accepted \| declined \| stale`, `createdAt`, `resolvedAt`. A proposal is stale when `monitors.revision !== baseRevision` at resolve time (409). Not tied to `approval_requests` (those require a live thread/tool call).

### 4.6 Chat-owned files (generalize `workspace_files`)

- Add nullable `chatId`; make `workspaceId` nullable; exactly one is set (enforce in the files façade; add a CHECK constraint only if drizzle supports it cleanly).
- Add unique index `(chatId, name)`; keep `(workspaceId, name)` (SQLite treats NULLs as distinct, so both work).
- Introduce `type FileScope = { kind: 'workspace'; id: string } | { kind: 'chat'; id: string }` and thread it through `files.ts`, `paths.ts`, extraction cache, and the tools. Blob path for chat scope: `<root>/_chats/<chatId>/<fileId>/<sha>`; verify `paths.ts` containment guards, `migrateBlobs.ts`, and workspace deletion never treat `_chats` as a workspace directory.
- Monitor storage is scoped to the **main chat id** (check chats resolve to it via `context.monitor.mainChatId`).

---

## 5. Behavior specifications

### 5.1 Check lifecycle (`src/lib/monitors/runner.ts`)

1. Load monitor; skip (no row) if missing. If `status !== 'active'` and trigger is `cron`, no-op. Manual "Check now" on a paused/completed monitor is refused (API 409).
2. Concurrency: per-monitor in-process lock. If a check is already running → manual returns 409, cron records nothing (cron uses `waitForCompletion`). If the main chat has `activeRunMessageId` set → insert `monitor_checks` row `status='skipped'`, `skipReason='main chat busy'`, update `lastCheckStatus`, return.
3. Create check chat: `monitorId`, `monitorRole='check'`, `workspaceId` = monitor's, title `"<monitor title> — check <ISO minute>"`, focus mode `webSearch`, not private. Insert user message = synthesized check instruction (see 5.3). Insert running assistant row. Insert `monitor_checks` row `running`.
4. Run `SimplifiedAgent` headlessly using the shared headless folding (Stage 2) with `interactiveSession: false`, `memoryEnabled: false`, `clock = clockInZone(monitor.timezone)`, `workspaceId = monitor.workspaceId` (with workspace instructions composed as a normal workspace chat would — verify `composeSystemPrompt.ts` / `workspaceSuffix`), `context.monitor = { id, mainChatId, mode: 'check', checkId }`.
5. History: the main chat's messages through `buildHistory`, bounded to the most recent N turns/token budget (pick N via the model's context window helpers; document the choice). Purpose: the agent sees prior updates and the user's instructions given in conversation.
6. On `agent_end`: persist the check chat answer like a scheduled run. Then by outcome (from `set_check_outcome`, default `silent` if never called — record a `noOutcome` flag in the check row for audit):
   - `update` → insert an assistant message into the main chat containing the final answer content, its `sources`, `chartSpecs`, `modelStats`, plus a trailing `yaawc:monitor_check` envelope `{ checkId, checkChatId }` linking the audit transcript. Set main chat `lastRunViewed=0`; set `lastUpdateAt`.
   - `silent` → nothing in the main chat.
7. Finalize check row (`status`, `finishedAt`, `modelStats`, `filesChanged`) and `monitors.lastCheck*`.
8. On any error: best-effort failure answer in the check chat, check row `error`, `monitors.lastCheckStatus='error'`, `lastCheckError`. Errors do **not** post to the main chat in v1 (visible on the Monitors page/header). Three consecutive errors → no automatic action in v1 (note in docs).
9. Boot sweep: any `monitor_checks` with `status='running'` → `error` ("interrupted by restart"), clear the check chat's active markers.

First check: on create, run a check immediately (`trigger='create'`, user may opt out in the UI; the tool always runs it). The monitor section tells the agent that a first check should establish a baseline in storage and post a concise "current state" update.

### 5.2 Main chat interactive turns

Normal `startChatTurn` path. When the chat has `monitorRole='main'`, the run config gets `monitor = { id, mainChatId: chatId, mode: 'interactive' }`, which adds the monitor prompt section and monitor tools. Steering and follow-ups behave as in any chat. Starting a turn while a check runs is allowed; storage writes are protected by CAS (a losing write returns a conflict tool result).

### 5.3 Prompt composition (`yaawc-prompt-system` skill)

Add a monitor section, present only when `context.monitor` is set, containing: monitor title and prompt; cadence (cron + `describeCronExpression`) and timezone; now, last check time, last update time; storage index (names, sizes, updatedAt); mode-specific guidance:

- **check**: read storage first; compare findings against storage and prior updates; call `set_check_outcome` exactly once; `update` only for genuinely new, significant information per the prompt; keep storage current (e.g. a state summary, seen items); use `change_monitor` to slow down/pause/complete when appropriate (e.g. event happened → post update then complete); any other change becomes a proposal the user must accept.
- **interactive**: the user is talking to the monitor; changes go through `change_monitor`.
  The check chat's user message: `Run the scheduled check for monitor "<title>".` (the prompt itself lives in the section, so edits apply without rewriting history).

### 5.4 Cadence reduction (`src/lib/monitors/cadence.ts`, pure)

`isCadenceReduction(old: {cron, tz}, next: {cron, tz}, now: Date): { ok: true } | { ok: false; reason: string }`.
Enumerate fire times in `[now, now + 30 days)` for both using `cron`'s `CronTime` (verify the v4 API: `new CronTime(expr, tz).sendAt(n)` / `getNextDateFrom`), with a hard enumeration cap. A change is a reduction iff **both**:

- `nextCount < oldCount` (strictly fewer fires), and
- `minGap(next) >= minGap(old)` (no tighter spacing; treat a single fire as gap = ∞ and zero fires as count 0).
  Invalid cron/tz → not a reduction. Changing only the timezone is never a reduction.

### 5.5 `change_monitor` tool (`src/lib/tools/agents/monitorTools.ts`)

Available only when `context.monitor` is set. Args: `{ prompt?, cron?, timezone?, status?: 'paused'|'completed'|'active', reason: string }` (at least one change). Server-side classification (`classifyMonitorChange`, pure, unit-tested):

- **Reducing** = only `status ∈ {paused, completed}` and/or a cadence change passing §5.4 (with unchanged timezone). Apply in a transaction: update monitor, bump `revision`, insert revision (`actor='agent'`, `source=check_auto|interactive_auto`), re-register cron (unregister on pause/complete), append a **notice** to the main chat (`yaawc:monitor_notice` envelope: `{ monitorId, revision, change: { from, to }, reason, checkId? }`), set main chat unread. Return a tool result describing what was applied.
- **Non-reducing**:
  - mode `check` → create a `monitor_proposals` row, append a `yaawc:monitor_proposal` envelope `{ proposalId }` to the main chat, set unread; return "proposal created, awaiting user".
  - mode `interactive` → approval interrupt with a new `approvalRequests.toolKind` `'monitor_change'` (add to the enum; mirror `schedule_change` in `runHost.ts`, `agentStreamDriver.ts`, `streaming/events.ts`, `reducer.ts`, `ChatWindow.tsx`), stale-discriminator = monitor `revision`; apply on accept with `actor='user'`, `source='chat_approval'`.
- Validation errors (bad cron/tz, empty prompt) return as tool results for retry, never throw.
- A mixed change (some reducing, some not) is treated as non-reducing as a whole.

### 5.6 `set_check_outcome` tool

Check mode only. Args `{ outcome: 'update' | 'silent', reason: string }`. Calling twice → error result. Recorded on the check row (`reason` shown in the check log).

### 5.7 Monitor storage tools

Generalize the workspace file tools into a scope-parameterized factory so both families share code: `workspace_*` (existing names/behavior/approvals unchanged) and `monitor_ls`, `monitor_read`, `monitor_grep`, `monitor_create_file`, `monitor_edit`, `monitor_delete_file`. Monitor tools: scope = `{ kind: 'chat', id: context.monitor.mainChatId }`; **no approval, no interactive-session requirement**; CAS still mandatory; same size/line limits; emit `workspace_file_changed`-equivalent event (generalize the event with a scope) so open UIs refresh. Track changed file names into the check row's `filesChanged`.

In a workspace-owned monitor, the existing `workspace_*` read tools remain available; `workspace_create_file`/`workspace_edit` stay approval-gated and are therefore unavailable headlessly (existing behavior).

### 5.8 `manage_monitors` tool (create from any chat)

Pattern: `manage_scheduled_tasks`. Actions `list` and `create` only. In `ALWAYS_ON_TOOLS`, gated on `interactiveSession` (unavailable in panels, subagents, checks, scheduled runs) and refused in private chats. `create` args `{ title, prompt, cron, timezone? }` → approval interrupt (`toolKind 'monitor_change'`, payload `{ op: 'create', ... }`) → on accept: create main chat (workspace = launching chat's workspace; models inherited from the launching chat's persisted run snapshot, like schedules), monitor row, revision 1 (`source='create'`), register cron, start the first check fire-and-forget. Tool result includes the new chat id so the answer can link it.

### 5.9 Widgets (envelope kinds)

Add `monitor_check`, `monitor_notice`, `monitor_proposal` to `WidgetKind`/`WIDGET_KINDS`; writer-appended only (model-streamed `yaawc:` fences are already neutralized). Components (design-system primitives only):

- `monitor_check`: small "View check transcript" link → check log entry (shows "transcript purged" if the check chat no longer exists).
- `monitor_notice`: "Monitor slowed from <desc> to <desc>" / "Monitor paused/completed", reason, link to check, **Undo** button → `POST /api/monitors/[id]/revisions/[rev]/revert` (disabled with explanation if superseded: revert only the latest revision).
- `monitor_proposal`: renders the diff (prompt diff, cadence before/after) and reason; Accept/Decline; live state via a query hook (`pending/accepted/declined/stale`).

### 5.10 Unread and inbox

Every main-chat write by the system (update, notice, proposal) sets `chats.lastRunViewed=0`. Viewing the chat clears it via the existing mechanism. The Monitors page sorts unread first and shows a count badge in the sidebar nav entry.

### 5.11 Retention

- Global settings keys `retentionMonitorChecksDays` (default 7, integer ≥ 1). Server getter in `src/lib/settings/server.ts`; UI field in `RetentionSection.tsx`.
- `runRetentionCleanup` gains a monitor-check pass: delete check chats (`monitorRole='check'`) and `monitor_checks` rows older than the cutoff (skipped rows by `startedAt`), via `deleteChatWithOrphanCleanup`. Never delete a running check.
- All existing chat purges (`purgeByPolicy` for regular chats and scheduled runs) must exclude `monitorId IS NOT NULL`.

### 5.12 Visibility of chats

- Check chats: excluded from `/api/chats` list, History, history search (`src/lib/db/chatSearch.ts`), `chatHistorySearchTool`, `getChatMessagesTool`, and the workspace chat list. Reachable only through the check log (read-only view; the composer is hidden and the chat cannot be continued).
- Main chats: listed normally in History/workspace with a monitor indicator.

### 5.13 Deletion and workspace lifecycle

- Deleting a monitor (Monitors page) or its main chat (History) deletes: monitor, revisions, proposals, check rows, all check chats, the main chat, and its storage files/blobs; unregisters cron. The delete confirmation states this.
- Workspace deletion: mirror whatever happens to the workspace's chats today (read `src/lib/workspaces/delete.ts`). If chats are deleted, monitors are deleted as above. If chats are detached, set `workspaceId=null`, `status='paused'`, `statusReason='workspace deleted'`, revision + notice. Archive does not affect monitors.

### 5.14 API (`yaawc-api-endpoints` skill; hooks in `src/lib/hooks/api/`, keys in `qk`)

| Route                                                               | Purpose                                                                                                                                                               |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /api/monitors`                                            | list (with unread + last check), create (`{ title, prompt, cron, timezone, chatModel, systemModel, workspaceId?, runFirstCheck }`; default tz from `getRequestClock`) |
| `GET/PATCH/DELETE /api/monitors/[id]`                               | read, user edit (direct apply, revision `actor='user'`, `source='ui'`), delete                                                                                        |
| `POST /api/monitors/[id]/check`                                     | Check now; 409 if running or not active                                                                                                                               |
| `GET /api/monitors/[id]/checks`                                     | check log                                                                                                                                                             |
| `GET /api/monitors/[id]/revisions`, `POST …/revisions/[rev]/revert` | history; revert latest revision (user action; creates a new revision with `source='undo'`)                                                                            |
| `GET/POST /api/monitors/[id]/proposals/[pid]`                       | read; `{ decision: 'accept' \| 'decline' }`; 409 when stale                                                                                                           |
| `/api/monitors/[id]/files…`                                         | list/create/read/raw/replace/delete mirroring workspace file routes via shared handlers (CAS: missing `expectedSha` → 400, stale → 409 `currentSha`)                  |

All apply paths (UI PATCH, proposal accept, approval accept, agent auto, revert) go through one service module `src/lib/monitors/service.ts` (`applyMonitorChange(monitorId, changes, { actor, source, reason, checkId, expectedRevision? })`) that validates, writes monitor + revision in a transaction, and re-registers cron. DRY with `src/lib/scheduledTasks/service.ts` idioms.

### 5.15 UI (`yaawc-design-system` + `yaawc-frontend-architecture` skills)

- **Sidebar nav**: "Monitors" entry with unread count.
- **`/monitors` page**: list (title, status, cadence description, last check + status, unread dot, workspace chip), "New monitor" (Modal with title, prompt textarea, cadence via existing schedule presets/custom cron, timezone, models via `ModelField`, workspace `Select`, "Run first check now" toggle).
- **Main chat header bar** (when `monitorRole='main'`): status pill, cadence, last check, buttons: Check now, Pause/Resume, Edit (Modal: prompt, cadence, tz, models + revision history list), Files (reuse `FilesTab`/`FileViewer` with chat scope), Check log.
- **Check log**: drawer or `/monitors/[id]/checks` list (time, trigger, status, reason, tokens, files changed); selecting one opens the read-only check chat view.
- **Settings → Retention**: monitor check transcript days.

---

## 6. Stages

Each stage: read the listed skills first, implement, add tests, pass the gate, commit on `feature/topic-monitors` with a descriptive message (repo commit style: imperative sentence summary). Do not push or open a PR without the user's say-so.

**Stage gate (every stage):** `npx tsc --noEmit`, `npm run lint`, `npm run test:unit`. Stages touching routes/UI also run the relevant Playwright projects. Final stage runs `npm run test`.

**Environment:** the worktree has no `config.toml`; copy the main checkout's `/workspaces/YAAWC/config.toml` if absent (never overwrite an existing one). Use a dedicated `DATA_DIR=$HOME/.local/share/yaawc-topic-monitors-dev` (outside the repo, so nothing in it can be committed) for every `db:push`/dev/build command, never the developer's real data directory. E2E uses its own isolated DB automatically.

### Stage 1 — Search recency filter

Skills: `yaawc-agent-extension-points`.

- `WebSearchOpts.timeRange?: 'day' | 'week' | 'month' | 'year'`; add `timeRange` to `SearchCapabilities` per provider.
- SearXNG: `time_range` param (verify which values the configured SearXNG version accepts; `week` may be unsupported in old versions — map or drop). Brave Search: `freshness` (`pd/pw/pm/py`). Brave LLM / Mojeek: implement if their APIs support it, else capability `false` and ignore.
- `simpleWebSearchTool` (and any other web-search tool calling `provider.webSearch`): optional `timeRange` arg; description says it may be ignored by providers lacking support; persist it in the tool widget attrs.
- Tests: unit tests for per-provider param mapping (mock fetch/URL building). Update `docs/capabilities/chat-and-research.md`.

### Stage 2 — Extract headless run folding (refactor, no behavior change)

Skills: `yaawc-automation`, `yaawc-streaming-events`, `yaawc-agent-runtime`.

- Move the event folding + assistant-row persistence from `executeScheduleRun` into a shared module (e.g. `src/lib/runs/headlessRun.ts`) returning `{ content, sources, searchQuery, searchUrl, modelStats, chartSpecs }` and accepting a run config + agent deps. `runner.ts` calls it; behavior identical.
- Tests: existing scheduled-runner tests must pass unchanged; add a unit test for the folding (tool widgets, chart placement, spoofed-fence neutralization, error path) if not already covered.

### Stage 3 — Chat-owned files

Skills: `yaawc-workspace-files`, `yaawc-database`.

- Schema (§4.6), `FileScope` through `files.ts`/`paths.ts`/extraction cache; scope-parameterized tool factory (§5.7) keeping `workspace_*` behavior byte-identical; generalized file-changed event.
- Shared route handlers so `/api/workspaces/[id]/files…` and (later) `/api/monitors/[id]/files…` share code; `FilesTab`/`FileViewer` take a scope prop.
- Tests: unit — path safety for chat scope (traversal, `_chats` containment), CAS conflict for chat scope, no cross-scope read (workspace tool cannot read chat file and vice versa); existing workspace-file unit and `e2e/api/workspace-files.spec.ts` stay green.

### Stage 4 — Monitor data model, cadence logic, service

Skills: `yaawc-database`, `yaawc-automation`.

- Schema §4.1–4.5; `src/lib/monitors/cadence.ts` (§5.4), `classifyMonitorChange` (§5.5), `service.ts` (`createMonitor`, `applyMonitorChange`, `revertRevision`, `resolveProposal`, `deleteMonitor`), cron registration (`src/lib/monitors/scheduler.ts` or extend the existing scheduler — prefer a small module reusing its helpers) wired into `initScheduler`/instrumentation, boot sweep (§5.1.9).
- Tests (unit): cadence reduction table — hourly→daily ✓; daily→hourly ✗; daily 09:00→daily 15:00 ✗ (re-time); daily→weekdays ✓; weekdays→daily ✗; daily→weekly ✓; `*/5 * * * *`→`0 * * * *` ✓; burst (`*/5 9 1 * *`) vs daily ✗ (min gap); tz-only change ✗; invalid cron ✗. Classification: pause/complete reducing; resume non-reducing; prompt non-reducing; mixed non-reducing. Service: revision bump + snapshot, revert of latest only, proposal stale detection, delete cascade.

### Stage 5 — Check runner + check-mode tools

Skills: `yaawc-agent-runtime`, `yaawc-prompt-system`, `yaawc-agent-extension-points`, `yaawc-streaming-events`, `yaawc-mcp-integration`.

- `src/lib/monitors/runner.ts` (§5.1), run-config/tool-context `monitor` field (zod snapshot in `agentRunConfig.ts`), monitor prompt section (§5.3), tools `set_check_outcome`, `change_monitor` (check-mode branch: auto-apply + notice, or proposal), monitor storage tools wired into the check toolset, envelope kinds + writer helpers (§5.9, server side only).
- Verify MCP behavior headlessly for workspace-owned monitors: approval-requiring MCP tools must be unavailable or return an unavailable result, never hang.
- Main-chat message shape spike (do first): confirm the chat UI (`Chat.tsx`, `ChatWindow.tsx`, message sections) renders consecutive assistant messages without a preceding user message, and that rewind/delete/steer/regenerate behave sanely on them. If not, choose the least invasive fix (e.g. render system-authored assistant messages as standalone sections) and document it in the stage commit. `buildHistory` already merges adjacent same-role messages.
- Test provider variants in `src/lib/providers/test.ts` (document each in `e2e/CLAUDE.md`'s table): `test-monitor-silent` (lists storage, creates/edits a storage file, outcome silent, answers), `test-monitor-update` (outcome update, fixed answer with a citation-free body), `test-monitor-change` (calls `change_monitor` with args scripted from a marker in the monitor prompt, e.g. `SCRIPT:<cron>|<timezone>|<status>|<prompt>`), `test-monitor-create` (`manage_monitors` create scripted by the user prompt `<title>|<prompt>|<cron>`, pausing at approval; on resume, fixed answer).
- Tests: unit — runner outcome folding (silent → no main-chat row; update → main-chat row with sources/charts + `monitor_check` envelope + unread; error → check row error, no main-chat row; default silent when no outcome; busy main chat → skipped row; concurrent check → refused), `change_monitor` both branches, boot sweep.

### Stage 6 — Interactive main chat + approvals

Skills: `yaawc-streaming-events`, `yaawc-agent-runtime`, `yaawc-api-endpoints`.

- `monitor` run-config for main-chat turns in `startTurn.ts`; `change_monitor` interactive branch with `monitor_change` approval kind end-to-end (enum, runHost apply/staleness, driver, events, reducer, ChatWindow approval UI reusing the `schedule_change` approval card pattern).
- Tests: unit for the apply/stale path in runHost; e2e/api — approval accept applies (revision bumped, cron updated), decline doesn't, stale revision rejected.

### Stage 7 — API, hooks, and UI

Skills: `yaawc-api-endpoints`, `yaawc-frontend-architecture`, `yaawc-design-system`.

- Routes §5.14, hooks + `qk` keys, `/monitors` page, sidebar entry with unread count, main-chat header bar, Edit modal with revision history, Files panel, widget components (§5.9), chat-list visibility filters (§5.12), deletion semantics (§5.13).
- Tests: e2e/api `monitors.spec.ts` — CRUD + validation (bad cron/tz 400), check now with `test-monitor-silent` (check row silent, no main-chat message, storage file created) and `test-monitor-update` (main-chat message + unread), 409 on concurrent/inactive check now, proposals accept/decline/stale, revert latest only, delete cascade (check chats, files gone), check chats absent from `/api/chats` and history search. e2e/api `monitor-files.spec.ts` — CAS 400/409, isolation from workspace files. Chromium specs: create monitor via UI → first check → update visible + unread badge; proposal widget Accept; notice Undo; check log opens read-only transcript; files panel edit.

### Stage 8 — Retention and check log polish

Skills: `yaawc-settings-persistence`, `yaawc-database`.

- §5.11 setting + cleanup pass + exclusions; check log UI states for purged transcripts.
- Tests: unit — selection of purgeable check chats/rows by cutoff, running checks never purged, main chats never selected by regular/scheduled purges. Serial e2e (global setting) — change retention days and verify persisted value (revert after).

### Stage 9 — Create from chat (`manage_monitors`)

Skills: `yaawc-automation` (pattern), `yaawc-streaming-events`.

- §5.8. Tests: unit (gating: non-interactive, private, panel); e2e/api with `test-monitor-create` — approval → monitor + main chat created, first check started; decline creates nothing.

### Stage 10 — Docs, skills, coverage, cleanup

- New `docs/capabilities/monitors.md` (behavior, prerequisites: search provider + models; limits: in-process cron, headless restrictions, retention, no external notifications; privacy: check transcripts and storage stored locally, purge cadence; failure states: errors, skipped checks, stale proposals). Register it in `docs/capabilities/README.md` and wherever `src/lib/capabilityDocsCorpus.test.ts` expects; cross-link from `automation.md`, `files-and-workspaces.md` (monitor storage), `privacy-and-data.md` (retention), `administration-and-settings.md` (setting).
- New skill `.agents/skills/yaawc-monitors/SKILL.md` (big-picture, matching sibling skill style); update `yaawc-workspace-files` (scopes), `yaawc-streaming-events` (envelope kinds, approval kind), `yaawc-automation` (relationship to monitors), `yaawc-prompt-system` (monitor section).
- `CLAUDE.md` architecture bullet for Monitors; `CONTEXT.md` glossary (§2); `e2e/COVERAGE.md` rows; `e2e/CLAUDE.md` test model table.
- Delete this plan file. Run `npm run format:write` and the full `npm run test`.

### Dependency graph

```
S1 ─────────────────────────────────────────────┐
S2 ──┐                                           │
S3 ──┼─► S4 ─► S5 ─► S6 ─► S7 ─► S8 ─► S9 ─► S10 ◄┘
```

S1 and S2 touch disjoint files and may run in parallel with S3. Schema-changing stages (S3, S4, later small additions) run strictly sequentially.

---

## 7. Orchestration guidance

- Delegate each stage to a subagent working **in this worktree** (no nested worktrees, so stages build on each other). Give it: this file's path, the stage number, the skills to read, and the gate. Require it to report: files changed, tests added, gate output, deviations from this plan, and open questions.
- After each stage: review the diff yourself against this plan (correctness, DRY, CLAUDE.md conventions: smallest change, no orphaned code, `src/components/ui/` primitives, TanStack hooks, `RunClock` for LLM-visible dates), optionally run `/code-review` at medium effort, fix, then commit.
- Never add a dependency without asking the user. None should be needed (`cron` already provides fire enumeration).
- Tests assert intended behavior per this plan, not observed output. If a test fails and it is unclear whether the code or the expectation is wrong, ask the user (see `e2e/CLAUDE.md`). Catalogue deliberately-red specs in `e2e/KNOWN_ISSUES.md`.
- If a locked decision (§1) proves infeasible, or a spike (Stage 5 message shape, Stage 3 blob layout, Stage 1 provider support) forces a user-visible deviation, stop and ask via `AskUserQuestion`.
- Keep a short progress log at the bottom of this file (stage, commit sha, deviations) so a resumed orchestrator can pick up where it left off.

## 8. Definition of done

- All stages committed; `npm run test` green; `npx tsc --noEmit` and `npm run lint` clean.
- A monitor can be created from the UI and from chat (with approval), runs on its cadence, stays silent when nothing is new, posts cited updates to its main chat with unread state, maintains its own storage, auto-applies reducing changes with an undoable notice, creates proposals for everything else, and exposes every check's full transcript in the check log until purged after the configured days (default 7).
- Capability docs, skills, `CLAUDE.md`, `CONTEXT.md`, and e2e coverage docs updated; this plan file removed.

## 9. Progress log

| Stage | Commit        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 7fb8b38       | All four built-in providers support `timeRange` (Brave LLM `freshness`, Mojeek `since` as a computed trailing date).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2     | d624abb       | `runHeadlessTurn` / `headlessAnswerMetadata` in `src/lib/runs/headlessRun.ts`; returned `chartSpecs` holds only placed charts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3     | c58b907       | No DB CHECK constraint (breaks `db:push`); two generated migrations (0034/0035, drizzle-kit rebuild bug). Chat-owned files are served at `/api/chats/[id]/files` (not `/api/monitors/[id]/files`) — Stage 7 adds that route via `fileRoutes.ts`; `filesApiBase(scope)` builds it. Tool families: `fileTools(workspaceFamily)` / `fileTools(monitorFamily(ctx => ctx.monitor?.mainChatId))`; `monitor_ls` lists shas. `HeadlessAnswer.filesChanged` feeds the check row. Builds in this worktree mis-detect the root (two lockfiles) — see Stage 3 notes for the e2e workaround.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 4     | 6dc11f8       | Service is synchronous (better-sqlite3 tx); errors `MonitorNotFoundError`/`MonitorValidationError`/`MonitorConflictError` → 404/400/409. Cron registry moved to `src/lib/scheduledTasks/cronJobs.ts`. `classifyMonitorChange` also returns `'unchanged'`. Check chats rely on the generic boot sweep for active markers — Stage 5 must set them like scheduled runs. `detachWorkspaceMonitors` (called in `workspaces/delete.ts`) returns paused monitors: Stage 5 posts their notices there. `runMonitorCheck` in `runner.ts` is a stub. `createMonitor` does not validate workspace existence (Stage 7 route does). Declining a stale proposal is allowed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 5     | 39907b0       | Spike: `MessageBox` treats an assistant row as standalone unless preceded by a user row (no Rewrite/media); `ChatWindow.runAssistantIndex` marks the run's own row running. Runner: `runMonitorCheck` (wait, cron) / `startMonitorCheck` (fire-and-forget) + `MonitorCheckUnavailableError` (→409). Shared `openHeadlessChat`/`closeHeadlessChat`/`persistHeadlessFailure` in `headlessRun.ts`. History = newest main-chat rows within 25% of the context window. Outcomes kept in memory (`outcome.ts`). Updates strip `tool_call` widgets (transcript stays in the check log). Envelopes carry `id` (`monitor_notice.id = monitorId:revision`, `monitor_proposal {id, monitorId}`); writers in `monitors/mainChat.ts`; `MonitorEnvelope.tsx` is a placeholder for Stage 7. Checks get workspace file tools + auto-run-only MCP tools; approval-gated MCP tools return unavailable headlessly. Checks use the monitor's stored models, not a workspace pin. `test-monitor-create` deferred to Stage 9. Stage 7/8 must also hide check chats from `/api/chat/runs/active` and the global unread count (the generic boot sweep sets `lastRunViewed=0` on interrupted ones). Interactive non-reducing `change_monitor` returns "not available yet" until Stage 6. |
| 6     | a96785d       | `monitor_change` toolKind is TS-only (no migration). Change applied in the tool after accept (LangGraph re-runs the tool on resume); `runHost.assertSnapshotFresh` checks `revision`. Payload `{ op: 'change', monitorId, title, reason, change: {from,to}, cadence?, createdAt }`; Stage 9 adds `op: 'create'` with null snapshot and applies in the tool. Interrupt correlation `markupKey = reason`. Check chats → 403 on new turns. Reducer `reduceDecisionPending`/`reduceDecisionAnswered` and `ChatWindow.decideApproval` shared across skill/schedule/monitor cards; `computeDiff` moved to `ui/DiffTable.tsx`. E2E seeds monitors via `e2e/utils/seed.ts` (`seedMonitor`, `bumpMonitorRevision`, `readMonitor`); Feb-29 crons never fire. Stage 7: rich `change_monitor` tool widget; card icon is Radar.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 7a    | f20440d       | Routes share `src/lib/monitors/http.ts` (error mapper, body parsing). PATCH: prompt/cron/tz/status → one revision; title/models in place (no revision). `runFirstCheck` defaults true. Proposal GET returns `{ proposal, change: {from,to}, cadence?, currentRevision }`. Chat files at `/api/chats/[id]/files` for monitor main chats only. Hooks in `useMonitors.ts`; keys `qk.monitorsRoot/monitors/monitor/monitorChecks/monitorRevisions/monitorProposal`. `notCheckChat` (`chatSearch.ts`) filters History, search, workspace list, runs/active, unread; `getMessageById` hides check-chat messages. Sidebar badge uses `monitorUnreadCount` on `/api/chat/runs/active`. Main chats are `titleLocked`. Open for 7b: open main chat must refresh when an update lands (ChatWindow loads messages with raw fetch); check-chat-owned artifacts.                                                                                                                                                                                                                                                                                                                                                                                                              |
| 7b    | 3c19623       | UI in `src/components/Monitors/`, `/monitors`, `/monitors/[id]/checks` (a page, not a drawer). Monitors nav is rail-only (mobile bottom bar overflowed). Live refresh: ChatWindow reloads when the monitor's `revision`/`lastCheckAt`/`lastUpdateAt` change while idle. Artifacts made in a check are owned by the main chat. `describeCronExpression` moved to client-safe `scheduledTasks/presets.ts` and describes hourly/single-weekday crons. `monitor_check` payload adds `monitorId`. Model fields use `ModelPicker` + `refsToSelection`/`selectionToRefs` (`models/presets.ts`). Known flake: `api/monitors.spec.ts` undo test hit `database is locked` under full-suite load.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 8     | a24b805       | Key `retentionMonitorChecksDays` (default 7, ≥1; getter `getMonitorCheckRetentionDays`). `purgeMonitorChecks` ages every check by `startedAt` (not only skipped). Regular/scheduled purges exclude `monitorId IS NOT NULL`. Monitor service read-then-write transactions use `behavior: 'immediate'` (fixes the `database is locked` flake; deferred upgrades skip the busy handler). `useFetchMonitors` invalidates `qk.activeRuns` on monitor activity. `schedules.spec` unread-history test no longer asserts the exact global count (raced with parallel specs).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 9     | (this commit) | `manage_monitors` (list/create) in `monitorTools.ts`, refused without an interactive session/emitter and in private chats; offered in main chats too (description points to `change_monitor`). `list` spans all workspaces (like schedules). Create payload `{ op: 'create', title, prompt, cronExpression, timezone, cadence, chatModel, systemModel, workspaceId, createdAt }`; the result's `Monitor chat:` line feeds the widget's `monitorHref`. Launching-chat model lookup shared in `src/lib/chat/chatModelRefs.ts`. Fixed resume widget mapping for all approval kinds (was MCP-only; `markupIds`). Hint lives in the tool description, not the prompt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
