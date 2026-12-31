# Monitors

A monitor is a standing prompt plus a cron cadence. On each scheduled check the agent researches the topic in the background and posts to the monitor's own chat only when it finds something new and significant. Monitors are managed under `/automations/monitors` and from chat.

## How a monitor works

Each monitor has:

- A **prompt** saying what to watch and what is worth reporting, a cron **cadence**, and an IANA **timezone** for that cadence.
- An optional **one-off checks** setting that lets the agent add checks at specific times; see [One-off checks](#one-off-checks).
- A **main chat** where updates, notices, and proposals land. You can talk to the monitor there like any chat: ask follow-ups, request changes, or have it reorganize what it tracks.
- **Monitor storage**: the monitor's own files, which it reads and keeps current across checks and conversations, for example a summary of the current state and the items already reported.
- A **check log** with the full transcript of every check, kept separately from the main chat.
- A Chat model and an optional System model, stored with the monitor and used for its checks.

A **check** is one background execution of the monitor. It reads storage and the recent part of the main chat, researches with Web Search tools, updates storage, and decides an outcome:

- **Silent** (the default): nothing is posted to the main chat. A check that never sets an outcome is silent, and the check log says so.
- **Update**: the check's final write-up, with its sources and charts, is posted to the main chat as an **update** with a **View check transcript** link. Tool calls and the agent's working notes stay in the check transcript. With notifications enabled, an update also lands in the notification center, and opens the main chat when clicked; silent, skipped, and failed checks notify nothing. See [Notifications](./notifications.md).

The first check after creation establishes a baseline in storage and posts a concise current-state update.

## One-off checks

Some monitors wait for events at irregular times, such as a team's games. With **Agent-scheduled one-off checks** turned on, the agent can schedule a single check at a specific time in addition to the cadence. For example, it can find the schedule, keep it in storage, and after each game schedule a check for shortly after the next one ends. Pair it with a slow cadence, such as weekly, as a fallback in case no one-off check is pending.

- At most one one-off check is pending per monitor; scheduling another replaces it. The agent schedules them from a check or from a conversation in the main chat, without asking you.
- A one-off check must be at least 15 minutes and at most 30 days ahead. At most 24 one-off checks run per monitor in any 24 hours; the agent is told the earliest allowed time when it would exceed that. Each one-off check is a full model run, like any check.
- The monitor bar shows the pending one-off check, with its reason and a button that cancels it. The check log labels these checks **One-off**.
- The setting is off by default. Turn it on in **New monitor** or **Edit**; an agent creating a monitor from chat can include it in the approval. A check can turn it off without asking (with a notice); turning it on from chat needs your approval, and a check can only propose it.
- Pausing or completing the monitor, or turning the setting off, cancels the pending one-off check. Resuming does not restore it.

## Create a monitor

On the Monitors page, choose **New monitor** and set a title, prompt, cadence (preset or custom cron), timezone (defaults to your browser's), models (default to the composer's current selection), and an optional workspace. **Run the first check now** is on by default; turn it off to wait for the first scheduled check.

In an interactive chat, ask the agent to keep an eye on something. Its monitor tool can list existing monitors and propose a new one. Creating pauses the run for approval and shows the title, readable cadence, and prompt; nothing is created until you accept. A monitor created from chat inherits the launching chat's Chat and System models and workspace, uses your current timezone unless the agent names one, and starts its first check at once. The reply links to the new main chat. The tool is unavailable in private chats, subagents, Agent Panel runs, scheduled runs, and checks.

## Use the main chat

The main chat shows a monitor bar with the status, cadence and timezone, the last check's time and result, and any pending one-off check. Its actions:

- **Check now** starts a check immediately. It is disabled while a check runs or while the monitor is paused or completed.
- **Pause** / **Resume** stops or restarts scheduled checks.
- **Edit** changes the title, prompt, cadence, timezone, one-off checks setting, and models, and lists every applied change with who made it and why. A monitor's workspace cannot be changed after creation.
- **Files** opens monitor storage, where you can view, edit, upload, and delete files. Saves use the same conflict protection as workspace files: if the agent changed a file since you opened it, the save fails instead of overwriting.
- **Check log** lists the monitor's checks; see [Check log and unread state](#check-log-and-unread-state).

The main chat refreshes when a check posts to it while it is open. You can send messages while a check runs; storage writes from both are protected against overwriting each other.

## Changes the agent makes

The agent changes a monitor only through its change tool. What happens depends on the change and where the agent is:

| Change                                            | During a check         | In a main-chat conversation | You, from the monitor bar or Edit |
| ------------------------------------------------- | ---------------------- | --------------------------- | --------------------------------- |
| Slow the cadence (same timezone), pause, complete | Applies, with a notice | Applies, with a notice      | Applies                           |
| Faster or re-timed cadence, new timezone          | Proposal               | Approval in chat            | Applies                           |
| New prompt                                        | Proposal               | Approval in chat            | Applies                           |
| Resume a paused or completed monitor              | Proposal               | Approval in chat            | Applies                           |
| Turn one-off checks off                           | Applies, with a notice | Applies, with a notice      | Applies                           |
| Turn one-off checks on                            | Proposal               | Approval in chat            | Applies                           |

A cadence counts as slower only when it fires strictly fewer times over the next 30 days and never fires closer together than before. A change that mixes a slowing change with any other change is treated as a whole as needing you.

- A **notice** in the main chat records a change applied without you, with its reason, a link to the check when a check made it, and **Undo**. Undo restores the previous settings as a new change. Only the latest change can be undone; an older notice says a later change replaced it.
- A **proposal** is a change a check wanted but may not apply, because no one is present to approve it. It shows the reason and a before/after comparison with **Accept** and **Decline**. A proposal made before the monitor changed again is marked **Outdated** and can no longer be accepted.
- An **approval in chat** pauses the conversation with the same comparison; accepting applies the change, rejecting applies nothing. If the monitor changed while the approval was open, the change is rejected as stale and the agent is told to re-read the monitor.

## Check log and unread state

The check log lists every check, newest first, with its time, outcome (Running, Silent, Update, Skipped, or Error), trigger (Scheduled, One-off, Check now, or First check), tokens used, storage files changed, and the reason for its outcome, skip, or error. Selecting a check opens its transcript read-only; a transcript cannot be continued.

Every update, notice, and proposal marks the main chat unread. The Monitors page lists unread monitors first, with an unread dot, status, cadence, last check, and workspace. The Automations entry in the sidebar and the Monitors tab in the tab bar both show a count of unread monitors. Main chats appear in History with a **Monitor** tag that opens the Monitors page; their unreads count toward the Automations badge and tab, not History's.

Main chats appear in History and their workspace's chat list. Check transcripts do not appear in History, history search, agent chat-history lookups, or workspace chat lists; they are reached only through the check log.

In the main chat, ask the agent what a check did or why, for example why it stayed silent or was skipped. It can look up this monitor's check log, applied changes, and proposals, and read a finished check's final answer, tool calls, and stored tool outputs. It cannot look up another monitor's checks, and a purged check is gone for the agent too; only its posted update, changes, and proposals remain. Checks themselves cannot look up earlier checks.

## Workspace-owned monitors

A monitor created in a workspace runs its checks with that workspace's instructions, read access to its files, and its MCP scope. Monitor storage stays separate from workspace files. Checks use the monitor's own models, not the workspace's model pin. Archiving the workspace does not affect the monitor.

## Prerequisites

- A search provider that returns web results; checks research with Web Search tools.
- A Chat model, and optionally a System model, available when a check fires. Models are resolved at check time, so a removed or unavailable model makes checks fail until you pick another in **Edit**.

See [Models and providers](./models-and-providers.md).

## Limits

- Checks run on in-process cron jobs while YAAWC is running. Cadence fires missed while the server is down are not run later; a one-off check that came due while it was down runs once at startup, as does one that was running when the server stopped.
- One check per monitor runs at a time. A scheduled fire during a running check is dropped without a log entry.
- A check is skipped, and logged as Skipped with "main chat busy", while the main chat has a run in progress or waiting for approval. A one-off check is not skipped at once: while the main chat is busy or another check runs, it tries again every 10 minutes. One still blocked an hour after its time is dropped and logged as Skipped.
- Checks are headless. They cannot ask questions, execute code, or create or edit workspace files, and they get only the MCP tools set to auto-run. They do not use memory, personalization, or persona prompts. Artifacts a check creates belong to the main chat (or the workspace).
- Checks and your own messages in the main chat replay only its most recent part: the latest compaction summary, if any, plus the newest messages that fit in about a quarter of the Chat model's context window. Older messages stay in the chat but are no longer sent to the model; storage and the monitor's prompt are how it keeps longer-term state, and the agent saves lasting preferences you state there, or proposes adding them to the prompt.
- Storage files follow the workspace-file limits (10 MB per upload; bounded agent edits).
- Check transcripts and check-log entries are deleted after the configured number of days.
- Delivery is in-app, plus browser desktop notifications when notifications are enabled (see [Notifications](./notifications.md)); there is no email, mobile push, or webhook delivery.
- A monitor whose checks keep failing stays active; repeated errors trigger no automatic pause or retry.

## Privacy and storage

The main chat, check transcripts, check log, storage files, proposals, and change history are stored in the local YAAWC database and data directory. Each check sends the monitor's prompt, recent main-chat messages, storage contents it reads, and the workspace instructions (for a workspace-owned monitor) to the monitor's model providers, and its search queries to the configured search provider. When the agent looks up checks in a main-chat conversation, the log entries and transcripts it reads, including stored tool outputs such as fetched pages, go to the provider of the Chat model selected for that conversation, which may differ from the monitor's own. They are not saved as separate copies in the main chat, though the agent's reply may quote them.

**Settings → Retention** sets how many days check transcripts are kept (default 7, minimum 1). Retention cleanup runs every few minutes and deletes each finished check older than that, with its transcript, whatever its outcome. Updates already posted to the main chat are kept, and main chats are never deleted by retention. See [Privacy and data](./privacy-and-data.md).

Deleting a monitor from the Monitors page, or deleting its main chat from History, deletes the monitor with its main chat, every check transcript, its storage, and its change history. The confirmation says so.

## If a monitor does not behave as expected

- **Check failed:** the check log and the monitor bar show the error, such as an unavailable model or provider failure. Errors are not posted to the main chat. Fix the cause and use **Check now**.
- **Interrupted by restart:** a check running when the server stopped is recorded as an error.
- **Check skipped:** the main chat had a live run or a pending approval. Finish or stop it; the next scheduled check runs normally.
- **Check now unavailable:** a check is already running, or the monitor is paused or completed. Wait for the check to finish, or resume the monitor.
- **No updates:** checks may be silent because nothing new and significant was found. Open the check log to see each check's reason, and refine the prompt if it reports too little or too much.
- **Outdated proposal or stale approval:** the monitor changed after the agent asked. Nothing was applied; ask again in the main chat if the change still applies.
- **Undo unavailable:** a later change replaced the one in the notice. Use **Edit** to set the values you want.
- **Transcript purged:** an update's or notice's check is older than the retention period, so its transcript and log entry are gone. The update itself stays in the main chat.
- **Paused with "workspace deleted":** deleting a workspace detaches its monitors and pauses the active ones, with a notice. Resume to keep checking without the workspace's instructions, files, and MCP scope; monitor storage is unaffected.
- **Storage save conflict:** the agent or another editor changed the file. Reload it before saving.
