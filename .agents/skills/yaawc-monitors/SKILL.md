---
name: yaawc-monitors
description: 'Topic monitors: data model, headless check lifecycle, change rules and service, monitor tools, envelopes, approvals, visibility, retention, and deletion.'
---

# Monitors

A monitor is a natural-language prompt plus a cron cadence, with a long-lived **main chat**, chat-owned **storage**, and hidden **check chats**. Checks run headlessly on the cadence and post to the main chat only when the agent sets an `update` outcome. Domain code is in `src/lib/monitors/`; tools in `src/lib/tools/agents/monitorTools.ts`; UI in `src/components/Monitors/` and `src/app/automations/monitors/`. Terms (check, check chat, update, notice, proposal, monitor storage) are defined in `CONTEXT.md`.

## Data model

- `monitors`: settings (`prompt`, `cronExpression`, `timezone`, `status` `active|paused|completed`, `oneOffChecks`), `statusReason`, the pending one-off check (`nextCheckAt`/`nextCheckReason`, runtime state outside revisions), `title`, stored `chatModel`/`systemModel` refs, nullable `workspaceId`, `chatId` (main chat), `revision`, and `lastCheck*`/`lastUpdateAt`.
- `monitor_revisions`: a snapshot of the five settings per applied change, with `actor` (`user|agent`), `source` (`create|ui|chat_approval|check_auto|interactive_auto|proposal_accept|undo`), reason, and check id. Kept for the monitor's life.
- `monitor_checks`: one row per check — `trigger` (`cron|once|manual|create`), `status` (`running|silent|update|skipped|error`), `oneOffReason`, outcome reason, `noOutcome`, skip reason, error, model stats, `filesChanged`, and the check chat id (none when skipped).
- `monitor_proposals`: a change a check may not apply, with `baseRevision` and `status` (`pending|accepted|declined|stale`). Independent of `approval_requests`, which need a live thread.
- `chats.monitorId` + `monitorRole` (`main|check`) mark a monitor's chats. Storage is `workspace_files` rows scoped `{ kind: 'chat', id: mainChatId }` — see `yaawc-workspace-files`.

## Check lifecycle (`runner.ts`)

`runMonitorCheck` (cron, awaited) and `startMonitorCheck` (Check now, first check; fire-and-forget) share `beginCheck`, which claims synchronously: a cron fire for a missing/inactive monitor or one with a check in flight does nothing; a user-started one throws `MonitorCheckUnavailableError` (409). A per-process `running` set allows one check per monitor. If the main chat has `activeRunMessageId` (live or awaiting approval) the check is recorded `skipped` (`main chat busy`).

A check opens a hidden check chat via `openHeadlessChat` (same active-run markers as live runs), resolves the monitor's stored models at fire time, and runs `runHeadlessTurn` with `interactiveSession: false`, no memory/persona/personalization, `clockInZone(monitor.timezone)`, the workspace suffix for a workspace-owned monitor, and `monitor: { id, mainChatId, mode: 'check', checkId }` in the run config. History comes from `monitorChatHistory` (`history.ts`), which interactive main-chat turns share: the latest compaction summary plus the newest main-chat rows (widget-only rows dropped) within 25% of the Chat model's context window, then their tool evidence as far as it fits; regular chats replay everything (`loadChatHistory`, `src/lib/chat/history.ts`). Extra tools: workspace file tools for a workspace monitor (writes are interactive-only, so read-only here) and only auto-run MCP tools (`autoRunOnly`).

The outcome is held in memory (`outcome.ts`) and taken after the run; none means `silent` with `noOutcome`. `update` copies what the agent wrote after `set_check_outcome` into the main chat (`checkUpdateContent`; the whole answer if it wrote nothing after) with `tool_call` widgets stripped, its sources/charts/stats, and a trailing `monitor_check` envelope. `finishCheck` writes the check row and `monitors.lastCheck*` in one transaction. Errors persist a failure answer in the check chat and mark the check `error`; nothing posts to the main chat and nothing auto-pauses. `sweepInterruptedChecks` (boot) fails `running` rows as `interrupted by restart`.

Cron: `scheduler.ts` registers active monitors through the shared `scheduledTasks/cronJobs.ts` registry (`waitForCompletion`); `registerMonitor` unregisters any non-active monitor. `initMonitorScheduler` runs from `initScheduler`.

One-off checks: `registerOneOffCheck` keeps a second, Date-based job (`monitor-once:<id>`) in step with `nextCheckAt`; one already due at boot runs at once. A `once` fire claims through `beginCheck` like cron and clears `nextCheckAt` as it starts, copying the reason to the check row's `oneOffReason`; the boot sweep restores an interrupted one as pending unless another replaced it. On a busy monitor (check running or main chat live) it re-fires every 10 minutes without moving `nextCheckAt`, and is recorded `skipped` once an hour late. `scheduleOneOffCheck` (service) enforces opt-in, active status, 15 min–30 days lead, and at most 24 `once` checks in the 24 hours before the requested time (limits in `oneOff.ts`); with one pending at a time, the bound holds at fire time. Any applied change that leaves the monitor non-active or opted out clears the pending check.

## Change rules and the service

`changes.ts` is pure: `monitorChangeError` validates; `classifyMonitorChange` returns `unchanged`, `reducing` (only pause/complete, `oneOffChecks` off, and/or a cadence that `cadence.ts` `isCadenceReduction` accepts — strictly fewer fires and no smaller minimum gap over 30 days, same timezone), or `non_reducing` (prompt, timezone, resume, `oneOffChecks` on, any other cadence, or any mix).

Every write goes through `service.ts` (synchronous better-sqlite3 transactions; read-then-write ones use `behavior: 'immediate'`): `createMonitor`, `applyMonitorChange` (validate, optional `expectedRevision`, bump `revision`, insert revision, re-register cron), `editMonitor` (UI: settings → one `ui` revision; title/models in place), `revertRevision` (latest only; restores the predecessor as an `undo` revision), `resolveProposal` (accept at a moved revision commits `stale` then throws), `deleteMonitor`, `detachWorkspaceMonitors`. Typed errors `MonitorNotFoundError`/`MonitorValidationError`/`MonitorConflictError` map to 404/400/409 in `http.ts`.

## Tools and prompt

- `monitorTools(mode)` — appended by `SimplifiedAgent` when the run config has `monitor`: the `monitor_*` storage family (always auto-accepted, CAS), `change_monitor`, `schedule_one_off_check` (schedule/cancel; refused unless opted in; `at` without an offset reads in the monitor's timezone), in checks `set_check_outcome` (once per check), and in main-chat turns `monitor_checks`.
- `monitor_checks` (read-only, interactive mode only): `list` pages the check log with applied changes and proposals (which outlive retention); `read` pages one check's details, answer, tool calls, and evidence rows (`transcript.ts`), resolving ids only within `context.monitor.id`. It never calls `runtime.persist`: evidence in the main chat would outlive check retention.
- `change_monitor`: `reducing` applies as `check_auto`/`interactive_auto` and posts a notice; `non_reducing` in a check creates a proposal; in an interactive main-chat turn it interrupts with `monitor_change` (`op: 'change'`, snapshot `{ revision }`) and applies as `chat_approval` after accept. Validation problems are tool results.
- `manage_monitors` (`ALWAYS_ON_TOOLS`): `list` and `create`, refused without an interactive session/emitter and in private chats. Create interrupts with `monitor_change` `op: 'create'` (no snapshot), inherits the launching chat's models (`src/lib/chat/chatModelRefs.ts`) and workspace, and starts the first check.
- `buildMonitorSection` (`src/lib/prompts/simplifiedAgent/monitor.ts`) renders the prompt, cadence, times, one-off check state, storage index, and mode guidance (one-off guidance only when opted in) — see `yaawc-prompt-system`. The check's user message only names the monitor (and, for a one-off check, its time and reason), so prompt edits apply without rewriting history.

## Main-chat envelopes

`mainChat.ts` writes standalone assistant rows (no preceding user row) and marks the chat unread: updates, `monitor_notice` (`id: monitorId:revision`, change `{from,to}`, reason, `checkId?`), and `monitor_proposal` (`{ id, monitorId }`). `monitor_check` carries `{ id, monitorId, checkChatId }`. `MonitorEnvelope.tsx` renders them with live state from query hooks: transcript link or "Transcript purged", Undo (enabled only for the latest revision), Accept/Decline with an Outdated state. Envelope rules: `yaawc-streaming-events`.

## Visibility and UI

Check chats are filtered by `notCheckChat` (`src/lib/db/chatSearch.ts`) from `/api/chats`, search, workspace lists, runs/active, and unread counts; `getMessageById` hides their messages; `startChatTurn` refuses a turn in one (403) and sets `mode: 'interactive'` for a main chat. Main chats are `titleLocked` and listed normally with a Monitor chip. `/api/chat/runs/active` returns `monitorUnreadCount`, shown on the Automations sidebar entry and the Monitors tab badge. `MonitorChatBar` sits above a main chat; `ChatWindow` reloads it when `monitorActivityKey` moves while idle. `/automations/monitors/[id]/checks` is the check log; a check chat shows `CheckTranscriptBanner` instead of the composer.

## Retention and deletion

`retentionMonitorChecksDays` (default 7, ≥1; `getMonitorCheckRetentionDays`) drives the `purgeMonitorChecks` pass in `src/lib/retention/cleanup.ts`: every non-running check older than the cutoff (by `startedAt`) loses its row and check chat. Regular and scheduled purges exclude `monitorId IS NOT NULL`. `deleteMonitor` (Monitors page, or deleting the main chat via `/api/chats/[id]`) unregisters cron and deletes every owned chat (with its storage) plus checks, proposals, and revisions. Workspace deletion calls `detachWorkspaceMonitors` (null `workspaceId`, pause active ones as `workspace deleted`) and posts their notices.

## API

`/api/monitors` (list/create with `runFirstCheck`, default timezone from the request clock), `[id]` (GET/PATCH/DELETE), `[id]/check`, `[id]/checks`, `[id]/revisions`, `[id]/revisions/[rev]/revert`, `[id]/proposals/[pid]`, `[id]/next-check` (DELETE cancels the pending one-off check). Storage is served at `/api/chats/[id]/files…` for main chats only. Hooks in `src/lib/hooks/api/useMonitors.ts`; keys `qk.monitor*`.

## Verification

Unit: `cadence.test.ts`, `changes.test.ts`, `service.test.ts`, `runner.test.ts`, `display.test.ts`, `view.test.ts`, `src/lib/prompts/simplifiedAgent/monitor.test.ts`, `src/lib/retention/cleanup.test.ts`. E2E with the `test-monitor-*` models (`e2e/CLAUDE.md`): `api/monitors.spec.ts`, `api/monitor-approvals.spec.ts`, `api/monitor-files.spec.ts`, `tests/monitors.spec.ts`, `tests/monitor-change-approval.spec.ts`, `serial/monitor-retention.spec.ts`; seed helpers in `e2e/utils/seed.ts`.

Update `docs/capabilities/monitors.md` whenever behavior, prerequisites, limits, privacy, or failure states change.

Related skills: `yaawc-automation` (shared cron registry, headless runs, chat-managed tool pattern); `yaawc-workspace-files`; `yaawc-streaming-events`; `yaawc-agent-runtime`; `yaawc-prompt-system`; `yaawc-database`; `yaawc-testing`.
