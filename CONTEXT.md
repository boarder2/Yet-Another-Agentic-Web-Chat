# YAAWC

An agentic web chat app: user queries flow through a LangGraph agent that uses tools (web search, file search, MCP tools) to research and answer with cited sources.

## Language

**Unscoped chat**:
A chat with no `workspaceId` — not tied to any workspace.
_Avoid_: General chat, default chat, non-workspace chat

**Workspace-scoped chat**:
A chat with a `workspaceId`, running inside a specific workspace's context (instructions, files, memories).
_Avoid_: Workspace chat (ambiguous with the workspace entity itself)

**MCP server scope**:
The set of workspaces an MCP server's tools are available in. An empty scope means the server is available in every chat, unscoped and workspace-scoped alike. A non-empty scope restricts the server to only the listed workspaces' chats.
_Avoid_: Workspace restriction, server visibility

**visibleInGeneralChat**:
A per-server flag, meaningful only when its scope is non-empty, that additionally exposes the server's tools to unscoped chats without granting access to any workspace outside its configured scope.
_Avoid_: includeUnscoped, global visibility

**Stream event**:
A single typed item crossing the agent→UI seam (`src/lib/streaming/events.ts`). `AgentEmitEvent` is what producers emit on the run emitter; `StreamEvent` is the wire form (NDJSON) the client folds through the reducer.
_Avoid_: SSE message, chunk, packet

**Run-host synthesis**:
The `runHost` step that turns raw `AgentEmitEvent`s into wire `StreamEvent`s — stamping the assistant `messageId`, accumulating markup, and adding events with no producer (`messageEnd`, `replay_complete`, `gone`, `*_pending`/`*_answered`).
_Avoid_: event forwarding, proxying

**Stream effect**:
A `StreamEffect` value the reducer returns alongside new state to request a side effect (toast, scroll, cache invalidation, suggestion fetch); `ChatWindow` performs them. The reducer itself stays pure.
_Avoid_: side-effect callback, action

**Tool context**:
The typed, run-scoped data every tool receives via LangChain's `ToolRuntime.context` (IDs, the emitter, and other invocation-time config assembled once per run). Distinct from LangChain's own generic "context" mechanism — this is YAAWC's specific schema for it.
_Avoid_: configurable, config.configurable

**Steer**:
A user message sent to a running agent. It is queued on the run and delivered as a user turn before the agent's next model call, once in-flight tool calls finish; steers still queued when the agent has no model call left start the follow-up turn.
_Avoid_: interrupt, injection, mid-run message

**Monitor**:
A standing natural-language prompt plus a cron cadence, with its own main chat, monitor storage, and check log.
_Avoid_: watcher, alert, tracker

**Main chat**:
A monitor's user-facing chat (`monitorRole='main'`). It receives updates, notices, and proposals, and hosts interactive turns with the monitor.
_Avoid_: monitor feed, inbox chat

**Check**:
One headless execution of a monitor — scheduled, one-off, "Check now", or the first check after creation. Its outcome is `silent`, `update`, `skipped`, or `error`.
_Avoid_: poll, run (ambiguous with agent runs)

**One-off check**:
A single check the agent schedules at a specific time, beyond the monitor's cadence, when the monitor allows it. At most one is pending per monitor.
_Avoid_: wake-up, follow-up check, scheduled check (that means a cadence check)

**Check chat**:
The hidden chat (`monitorRole='check'`) holding one check's full transcript; read-only and purged by monitor-check retention.
_Avoid_: check run, background chat

**Check log**:
A monitor's list of checks with their outcomes, linking to their check chats.
_Avoid_: audit log

**Update**:
A check's answer copied into the main chat because the check set its outcome to `update`.
_Avoid_: alert, notification

**Notice**:
A writer-authored main-chat entry recording a change applied without the user (an agent's slow/pause/complete, or a workspace deletion pausing the monitor), with Undo.
_Avoid_: alert, change log entry

**Proposal**:
A pending change a check wanted but may not apply headlessly; the user accepts or declines it in the main chat. Distinct from an approval, which pauses a live interactive run.
_Avoid_: suggestion

**Monitor storage**:
A monitor's chat-owned files (scoped to its main chat), which checks and main-chat turns read and write without approval.
_Avoid_: monitor memory, workspace files (those belong to a workspace)

**Browser extension**:
The Firefox extension in `extension/`: a sidebar that frames the embed, one per tab.
_Avoid_: plugin, add-on

**Embed**:
The chromeless `/embed/chat` route rendered inside the sidebar's iframe.

**Bridge**:
The `MessagePort` channel between the embed and the sidebar shell.

**Bound tab**:
The browser tab a sidebar chat belongs to.

**Tab context**:
The bound tab's URL and title, sent with each turn when the extension may name the tab.

**Page capture**:
A one-shot snapshot of the bound tab (rendered HTML or selection, URL, title), extracted to Markdown on the server.
_Avoid_: scrape, snapshot (ambiguous with artifact versions)

**Page read**:
An agent-initiated page capture through `read_page` (text) or `screenshot_page` (image), approved in the sidebar.
