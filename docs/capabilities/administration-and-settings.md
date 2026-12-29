# Administration and settings

Settings are opened from the desktop sidebar or the mobile chat settings control, and are grouped by the area they change. Most non-secret settings are synchronized through the local database so another browser can receive them; appearance and a few device controls remain device-local. The Settings header shows the running build's commit and build date.

## General settings

- **Appearance:** choose from built-in light and dark themes, or copy a built-in theme into the single editable Custom theme. Custom themes expose seven seed colors and a syntax style/variant for chat code blocks, workspace files, and editors. Theme selection is device-local; use Copy/Paste to move a theme between devices. See [Built-in themes](https://github.com/boarder2/Yet-Another-Agentic-Web-Chat/blob/main/docs/THEMES.md).
- **Automation:** enable automatic related suggestions, automatic first-turn chat titles, and source quotes on citations.
- **MCP Servers:** add and manage remote Model Context Protocol servers.
- **Memory:** enable retrieval and automatic detection, choose the memory-processing model, and manage stored memories. See [Personalization and memory](./personalization-and-memory.md).
- **Notifications:** turn notifications on or off. While on, finished runs, scheduled runs, monitor updates, and pending approvals are collected in the notification center and shown as desktop notifications; while off, YAAWC records nothing. See [Notifications](./notifications.md).
- **Persona Prompts:** create, edit, and delete reusable instructions for tone, formatting, and citation style. Built-in Web, Local, Chat, and Scholarly templates can be copied as a starting point.
- **Personalization:** save location and About Me context and control whether each is sent for a message.
- **Research Methodologies:** create one-at-a-time research playbooks for Web Search and Local Research. Built-in Comparative Analysis, Deep Dive/Literature Review, and Fact-Check/Verification templates can be copied.
- **Retention:** configure regular-chat, scheduled-run, monitor check transcript, and private-session deletion controls. See [Privacy and data](./privacy-and-data.md) and [Monitors](./monitors.md).
- **Security:** set, change, or turn off the password, and sign out. See [Password protection](#password-protection).
- **Skills:** create global or workspace-scoped instruction sets, enable or disable them, and mark them slash-only so the model cannot invoke them automatically.
- **Voice:** choose local Neural Kokoro speech or the device's System voice, a voice, playback speed, Read or Narrate mode, and an optional narration model. Auto-read is controlled from the composer.

## Password protection

YAAWC has one optional password, shared by everyone who uses the instance; there are no user accounts or API tokens. It is off by default, and the home page shows a notice until you set one or dismiss the notice, which dismisses it on every device.

- **Set:** enter the encryption passphrase, from `config.toml` or `ENCRYPTION_PASSPHRASE`, and a password of 8 to 1,024 characters.
- **Change** or **turn off:** enter the current password. Changing it signs out every other browser.
- **Reset:** choose **Forgot password?** when signing in and enter the encryption passphrase. This signs out every other browser.

With a password set, pages redirect to the sign-in page and API requests without a session get a `401`, including requests from scripts. Schedules and monitors keep running. A few things stay public; see [Privacy and data](./privacy-and-data.md).

A sign-in lasts 90 days. If it ends while you are using YAAWC, a sign-in dialog opens over the page; your draft is kept, and refused requests are sent again after you sign in.

**Sign out** ends the session in this browser and clears its YAAWC storage except the theme; the instance's settings are kept. The [browser extension](./browser-extension.md) sidebar asks for its own sign-in, but signing out of it or of a regular tab can sign out both. An HTTP and an HTTPS address of the same server have separate sessions; signing out over HTTPS ends both, signing out over HTTP only its own.

After five wrong attempts, YAAWC accepts one attempt every 30 seconds until one succeeds or 15 minutes pass without one. The limit covers the whole server, not each visitor, so someone who keeps guessing can hold up new sign-ins, but existing sessions keep working. Passphrase attempts are counted separately, so a reset still works.

The server writes one line to its console (`docker logs` for the container) each time someone signs in or out, sets, resets, changes, or turns off the password, enters a wrong password or passphrase, or is refused for lack of a session. When the attempt limit starts, it writes one line, not one per refused attempt. For example:

```text
[auth] 2026-12-26T19:21:40.107Z sign-in failed reason=wrong-password ip="203.0.113.9"
```

The address comes from the `X-Forwarded-For` header, or from the connection when there is none. A client can send any value in that header, so trust the address only behind a reverse proxy that overwrites it.

## Model settings

- **Default Search:** choose the Chat model used for browser `?q=` searches when no override is needed.
- **Model Settings:** configure the embedding model and OpenRouter routing options when available.
- **OpenAI-Compatible Providers:** add, edit, enable, disable, test, and delete named OpenAI-compatible endpoints.
- **Model Presets:** save, apply, edit, duplicate, reorder, and delete named Chat/System/vision/context combinations. The active selection is shown when it matches a preset.
- **Agent Panel Presets:** save two-to-four executor models for the Agent Panel and apply them from Settings or the composer. A preset can become unavailable if a provider model disappears.
- **Model Visibility:** hide individual models or every model from a provider so they do not appear in selection controls. Hidden models remain configuration data and can make a saved preset unavailable.
- **Image Generation:** enable the OpenRouter image tool, refresh image-capable model choices, and set default aspect ratio and resolution. See [Models and providers](./models-and-providers.md).

Chat and System models are selected from the chat composer. The memory-processing model and embedding model are separate selections; changing the embedding model requires memory re-indexing and may require re-uploading incompatible file indexes.

### OpenAI-compatible providers

Each provider has a unique display name, a canonical HTTP(S) `/v1` base URL, an Enabled switch, an optional Supports Embeddings switch, and an optional Reasoning effort declaration (the named effort levels that endpoint accepts, chosen from the seven canonical levels). YAAWC discovers model IDs from `GET /v1/models`; enabled providers appear in model selectors using their configured display names. The Chat adapter always uses streaming `/v1/chat/completions`. A provider can be tested even while disabled, including an endpoint that returns zero models. Discovery cannot report reasoning support, so a provider that declares no levels offers no effort selector; see [Models and providers](./models-and-providers.md).

Optional request headers are entered as repeatable write-only fields. Header names are visible for editing, while values are encrypted individually and never returned. A blank existing value means unchanged; removing a row deletes that header. Redirects, invalid model responses, and slow or unreachable endpoints produce sanitized test errors without affecting other providers.

Provider discovery and model requests run from the YAAWC server process. For a container deployment, a provider URL using `localhost` points to the YAAWC container, not the browser or the host machine. Use an address reachable from the application container for local services on another host.

## Search provider controls

**Settings → Search Providers** selects the regular primary provider, an optional private-chat primary, a fallback provider, search language, search region, and the SearXNG endpoint. The page shows whether web, image, video, and autocomplete capability comes from the primary, fallback, or neither. Search API keys are saved as encrypted credentials.

See [Models and providers](./models-and-providers.md) for the provider capability matrix and failure behavior.

## MCP server administration

Add a server name and URL, choose Auto, Streamable HTTP, or SSE transport, and configure no auth, bearer/API-key-style auth, OAuth client credentials, or interactive OAuth as supported by the server. Enter the server's final URL: a redirect to a different host or port is refused. Additional request headers can be stored for servers that need them. Secret values are write-only in the UI and encrypted at rest.

For each server you can enable or disable it, test the connection, authorize OAuth, refresh discovered tools, and set workspace scope. A server with no workspace scope is available to all chats; a scoped server can be made visible in unscoped chats with **visible in general chat**. Each discovered tool has its own enabled switch and either **Ask** or **Auto-run** approval policy.

MCP availability is based on the saved server state and the connection/discovery result. A disabled, unauthorised, errored, or out-of-scope server contributes no tools to a run. An MCP tool normally pauses for approval in an interactive chat; auto-run removes that pause, so use it only for trusted tools.

## Credential and configuration storage

`config.toml` is intentionally small at runtime. It contains the required encryption passphrase, optional base URL, and infrastructure settings such as Docker-backed code execution. Model/search credentials, named OpenAI-compatible provider definitions, model visibility, retention, image-generation settings, and model choices are managed in Settings and stored in the database or encrypted credential/provider tables.

The passphrase must be supplied before credentials can be saved. Keep it stable across restarts and back up it separately from the encrypted database. Detailed deployment options are in the [Configuration](./configuration.md) guide; backup and update procedures are in [Updating YAAWC](./updating.md).

## Voice availability

The System voice uses the browser's built-in speech engine and does not require a server model. Neural voice uses a local Kokoro model and may take longer on first use while its model is loaded or downloaded. Read mode speaks the response after removing UI-only markup. Narrate mode makes one additional call to the selected narration model, caches the rewritten narration per message/model, and falls back to Read when narration is unavailable.

The audio route accepts bounded message content. If neural synthesis or playback fails, the composer falls back to the browser voice. Browser voice availability and voice names depend on the device.

## Approvals, runs, and recovery

Interactive runs can pause for user questions, code, workspace edits, skill edits, scheduled-task or monitor changes, or MCP calls. History and the sidebar show running, awaiting-input, unread, errored, cancelled, and interrupted states. Reopening a chat restores pending approvals when the run is still resumable. A server restart can leave a run marked interrupted; submit a new turn after reviewing the message.

With notifications enabled, a pending approval also appears in the notification center until you answer it, stop the run, or the server restarts; see [Notifications](./notifications.md).

A workspace file or skill may change while an approval is open. YAAWC rejects the stale proposal and asks the agent or user to read the current content again. This protects newer edits but can require a second attempt.

## If a setting does not take effect

Refresh provider models after changing credentials or endpoints. For an OpenAI-compatible provider, use its Test action and verify that the URL is reachable from the YAAWC server process or container. Check whether a workspace model pin, hidden model, private-session rule, focus mode, or non-interactive run is overriding the expected option. A setting that is device-local, such as the active theme or chat width, does not propagate through the database settings sync. If the browser's storage is full and a saved setting does not fit, that browser cannot change it until space is freed; the saved copy is kept. An unavailable optional service should show an explicit empty, disabled, or error state rather than making unrelated chats fail.
