# Automation

Automations turn a reusable prompt into a manual workflow or a cron-based scheduled task. They are managed under `/automations` and from chat. To watch a topic over time and hear only about what changes, use a monitor instead: see [Monitors](./monitors.md).

## Build a workflow

A workflow stores a name, description, icon, prompt, focus mode, Chat model, optional System model, each role's optional native reasoning effort, persona prompts, and one optional research methodology. Its prompt can declare inputs in a frontmatter block and reference them in the body.

Example:

```text
---
topic:
tone: select | options=Formal, Casual | default=Formal
notes: longtext | optional
---
Research {{topic}} in a {{tone}} voice. Include {{notes}} when provided.
```

Fields are required unless marked `optional`. Supported input types are text, longtext, select, and multi. Select and multi fields declare options. Prompts can also use `{{@today}}`, `{{@now}}`, date offsets such as `{{@today-7d}}`, and `{{@today:long}}`, resolved in your browser's timezone for a manual run and in the schedule's timezone for a scheduled run; escape braces when literal `{{` or `}}` are needed. The builder validates the syntax and previews the fill form before saving.

A workflow's stored models and instructions are the configuration for its runs. It does not silently inherit the current chat's model, workspace, MCP servers, memory, panel selection, or personalization.

## Run a workflow manually

Choose **Run** on a workflow, fill its required fields, and submit. YAAWC creates a normal chat containing the substituted prompt, starts the run, and routes you to that chat. While it runs you can stop or steer it like any chat run; it can continue in the background and can be continued like another conversation after it finishes.

Manual workflow runs use the workflow's selected focus mode, model references (including configured Chat/System effort), persona prompts, and methodology. They do not attach workspace files or workspace tools, use MCP tools, retrieve or extract memory, or run Agent Panel fan-out.

## Schedule a workflow

Create one or more schedules for a workflow. A schedule stores a label, the saved input values, a cron expression, an optional IANA timezone, enabled state, and an optional retention override. A new schedule's timezone defaults to your browser's. The timezone sets when the cron fires and the date the run's prompt and `{{@today}}`/`{{@now}}` tokens see; left empty, both use the server's timezone. **Run now** behaves like a scheduled firing and uses the schedule's timezone. An unknown timezone name is rejected on save. The scheduler runs enabled schedules in-process while the application is running.

The Scheduled Tasks page shows the cron description, enabled/disabled state, active run, last status, last error, and a link to the latest run chat. You can run a schedule immediately, edit it, toggle it, or delete it. Deleting a workflow or schedule does not delete past run chats. With notifications enabled, a scheduled run that finishes or fails also lands in the notification center, and opens its run chat when clicked; see [Notifications](./notifications.md).

If a workflow edit makes a saved schedule fill set invalid, the schedule is disabled with a reason. Update its inputs or edit the workflow before enabling it again.

## Manage from chat

The agent can manage scheduled tasks from an interactive chat. Its scheduled-task tool lists existing tasks (read-only) and proposes creating, updating, deleting, or immediately running one; the tool is fully unavailable outside interactive chats, so subagents, Agent Panel runs, and scheduled runs cannot read or change the task list. Every proposal pauses the run for user approval, showing the task name, full prompt, a human-readable schedule summary, timezone, model, and enabled state; nothing applies until you approve, and you can reject with a comment. An immediate run starts in the background: the reply links to the new run chat instead of waiting for the result, and a disabled task must be enabled before it can run. A task that changed since the proposal was made is rejected and the agent must re-read it. Deleting a task removes its workflow only when no other schedule references it, and past run chats are kept either way.

A task created through the tool is a dedicated workflow that inherits the launching chat's Chat and System models, runs with Web Search focus, has no persona, methodology, or icon, and inherits global retention. Its timezone defaults to your current timezone. Created tasks use a plain prompt: custom input fields are not supported through the tool (built-ins such as `{{@today}}` remain valid), and the tool cannot change a task's model or focus mode — edit those under `/automations`. The tool is available in all top-level focus modes but not in subagents, Agent Panel runs, or scheduled runs.

## Headless behavior

Scheduled runs are headless. They persist a chat and answer without waiting for a person, so code execution, ask-user questions, workspace edits, and other approval-gated actions cannot complete as they do in an interactive chat. Scheduled runs do not perform automatic memory extraction. Charts are an exception to the headless limits: a scheduled run can register and show charts, and they are stored in the persisted answer. Deep research can be requested through a saved focus configuration, but its nested live activity is not represented in the scheduled result in the same way as an interactive stream.

A manual workflow run is continuable, but it still uses the workflow's stored non-workspace configuration rather than the page from which it was launched. New manual and scheduled runs resolve a saved effort against the current model capability; a stale valid level uses the nearest supported level without rewriting the workflow or schedule. A paused run keeps its effective model references for resume, and completed run metadata retains the effective Chat/System effort for historical Model Info.

Provider default means the effort field is omitted and no effort control is sent. Unsupported or budget-only models use Provider default. Provider failures remain run errors; the runner does not retry without the saved effort.

## Retention and availability

Scheduled-run retention can use the global policy in **Settings → Retention** or a per-schedule override:

- **Keep for N days** removes runs older than the configured number of days.
- **Keep N most recent** keeps the newest N runs for that schedule.
- **Disabled** keeps scheduled runs until they are deleted manually or by another data action.

Pinned chats are not removed by regular chat or scheduled-run retention. Private-session expiry is separate; scheduled runs are not private sessions.

A workflow needs a valid Chat model and, where selected, a valid System and embedding model. A schedule also needs valid required input values and an enabled workflow. Provider outages, invalid models, disabled schedules, and prompt validation errors are recorded as run or schedule errors rather than producing a misleading success.

## Privacy and storage

Workflow definitions, schedules, input values, run status, and generated run chats are stored in the local YAAWC database. The substituted prompt and answer are sent to the providers selected by the workflow. Configure the workflow with the minimum data and retention period it needs. See [Privacy and data](./privacy-and-data.md) and [Models and providers](./models-and-providers.md).
