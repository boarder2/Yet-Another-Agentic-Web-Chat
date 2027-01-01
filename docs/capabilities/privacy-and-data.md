# Privacy and data

YAAWC is self-hosted: the operator controls the application process, database, data directory, and configured services. Self-hosting does not prevent data from leaving the deployment when a feature uses a remote model, search provider, source URL, image service, or MCP server.

## What stays in the deployment

The local YAAWC database and data directory hold conversation messages and run state, settings, encrypted credentials, memories, workflow and schedule definitions, monitors with their check transcripts and storage files, workspace metadata and files, artifacts, dashboard widgets with their latest output, generated images, and relevant caches. Uploaded chat files and generated images are stored as local data files referenced by database records.

Non-secret settings are synchronized through the database-backed settings store. Provider and search API keys, along with OpenAI-compatible provider header values and MCP authentication values, are kept encrypted at rest using AES-256-GCM. Compatible-provider names, canonical URLs, capability flags, and header names are metadata; header values are encrypted individually and never returned by the API. The encryption key is derived from the operator-supplied passphrase in `config.toml` or `ENCRYPTION_PASSPHRASE`; the passphrase itself is not stored in the database or returned to the client.

## Password and sessions

The optional [password](./administration-and-settings.md) is stored in the database only as a salted scrypt hash, which the API never returns. A session is a signed cookie that page scripts cannot read. It lasts 90 days, and the server keeps no list of sessions:

- Signing out removes the cookie from that browser but does not revoke a copy of it. A copied cookie works until it expires or the password or encryption passphrase changes.
- Changing or resetting the password ends every existing session, copied cookies included.
- Over plain HTTP, anyone on the network path can read the password and the cookie. Use HTTPS outside a trusted network.

The server console, and so the container's logs, records [sign-in activity](./administration-and-settings.md): client addresses, and the method and path of requests refused for lack of a session. Those lines never contain passwords, passphrases, cookies, or a URL's query, which can hold search text.

These stay reachable without signing in, and none contains chats, files, or settings: the sign-in page, the empty page the extension's sidebar loads, static app files and icons, the OpenSearch descriptor, the extension's update files, and the sign-in endpoint, which reports whether a password and a passphrase are configured.

## What can be sent to external services

Depending on the selected feature and provider, YAAWC can send:

- User prompts, conversation context, selected persona instructions, and requested outputs to the configured Chat or System model endpoint, including an enabled OpenAI-compatible endpoint when selected. Prompts include the current date and the browser's (or a schedule's) IANA timezone name.
- Attached content and embedding inputs to the selected embedding endpoint, including an OpenAI-compatible provider marked Supports Embeddings.
- Configured compatible-provider request headers are sent with discovery and model requests; their values are never returned by YAAWC's API.
- Web queries to the selected search provider and page, PDF, image, or YouTube URLs to retrieve their content. Reading YouTube comments sends YouTube the video ID. Transcript and comment results embed the YouTube player, so your browser also contacts YouTube when the chat is shown.
- Attached or workspace file content to the model or embedding provider needed for indexing, search, analysis, or answering.
- Image data to a vision-capable model for analysis, or image prompts to the configured image-generation provider.
- Dashboard source URLs to the server-side fetcher and resulting source content to the selected AI widget model or local code widget sandbox. A widget that uses your location also sends it the browser's coordinates, if you grant permission.
- MCP tool arguments and credentials to the configured MCP server when its tools are used.

The [browser extension](./browser-extension.md) sends YAAWC the current tab's URL and title with each sidebar message, and page content or a screenshot only when you attach the page or allow an agent read. Screenshots go to the Chat model for that turn and are not stored. YAAWC stores that content with the chat and sends it to the Chat model like any attachment. Firefox checks for extension updates about once a day: a copy from the official Docker image asks GitHub, a copy you signed yourself asks your YAAWC. Signing your own uploads the built add-on, including your YAAWC address, to Mozilla; none of your chats or pages are sent.

Personalization context is instructed to remain out of retrieval tool calls, web requests, and citations, but it can be included in the selected model's internal context when its send controls are enabled. Review provider policies and endpoint ownership before enabling a feature.

## Private sessions

Start a private session from the empty-chat private toggle or with `?private=1`. Private sessions:

- Do not use saved personalization or memory and do not create automatic memories.
- Exclude private chats from agent chat-history search and message lookup.
- Withhold durable artifact tools.
- Can use a separate primary search provider selected in Settings.
- Are deleted automatically after the configured duration. The default is 24 hours; presets range from 5 minutes to 7 days, and a custom duration is allowed.

Private data is still stored locally while the session exists so the active conversation can run. Retention cleanup skips an active private run and removes the chat and its chat-scoped generated data after expiry.

## Retention and deletion

**Settings → Retention** controls regular chats and scheduled-run chats independently. Each policy can keep data for a number of days, keep a number of most-recent chats, or be disabled. Pinned chats are excluded from regular retention deletion. Scheduled tasks can override the global scheduled-run policy.

Monitor check transcripts have their own setting: a check and its transcript are deleted once it is older than the configured number of days (default 7, minimum 1), whatever its outcome; a check still running is kept. A monitor's own chat, including the updates posted to it, is never deleted by retention. See [Monitors](./monitors.md).

Deleting a single message truncates the conversation from that message onward — the same truncation an edit performs — removing it and every later turn along with their persisted run events, cached narration, approval requests and responses, and chat-scoped artifacts and generated images. Only your own messages are deletable, not a conversation's opening message, and not while a run is live or paused. The confirmation dialog previews what the delete will remove before it runs.

Deleting a chat removes its messages and chat-scoped artifacts and generated images. Workspace-owned artifacts and generated images survive deletion of their originating chat because the workspace owns them. Deleting a workspace removes its files and workspace-owned artifacts/images, but detaches its chats, memories, and monitors into the unscoped area instead of deleting those records. Deleting a monitor, or its main chat, removes its check transcripts and storage files too.

Retention cleanup also removes expired private sessions, eligible scheduled or regular chats, and expired monitor check transcripts. Keep backups of the deployment data directory if you need recovery; YAAWC does not provide a separate cloud backup.

## Sandboxed output

Agent-authored artifacts are served with an opaque, no-network sandbox policy. Code execution and code widgets run in Docker without network access or host filesystem access. These controls limit what the generated document or code can do; they do not stop the model or the server-side source fetcher from contacting configured external services before the sandbox step.

Dashboard and widget source URLs are authored by the operator and fetched by the server. Review imported widget JSON, source URLs, and assistant-proposed code before accepting them.

## Availability and failure states

A missing encryption passphrase blocks credential-backed use and non-empty compatible-provider header writes. If the passphrase changes, existing encrypted credentials or compatible-provider headers cannot be decrypted and must be entered again. Compatible-provider discovery rejects redirects, times out after 20 seconds, and sanitizes upstream failures; a bad endpoint affects only its own catalog or request. A provider or source outage can prevent a feature from completing while leaving local chats and settings available. Memory, embeddings, code execution, image generation, MCP, and search each have independent prerequisites; a failure in one does not imply that all YAAWC data or features are unavailable.

For configuration controls, see [Administration and settings](./administration-and-settings.md). For provider-specific requirements, see [Models and providers](./models-and-providers.md).
