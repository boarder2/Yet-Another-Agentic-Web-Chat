---
name: yaawc-workspace-files
description: 'Workspace and chat-owned files: scopes, content-addressed blobs, CAS conflicts, agent tool families, routes/UI, path safety, and cleanup.'
---

# Workspace Files

Durable files are metadata rows (`workspace_files`) plus bytes under `WORKSPACE_FILES_ROOT`. They are distinct from temporary chat attachments and artifact HTML. `src/lib/workspaces/files.ts` is the storage façade; `service.ts` owns workspace CRUD/archive.

## Scopes

Every façade call takes a `FileScope` (`src/lib/workspaces/types.ts`): `{ kind: 'workspace', id }` or `{ kind: 'chat', id }`. Chat-owned files are a monitor's storage, owned by its main chat (`yaawc-monitors`). A row has exactly one of `workspaceId`/`chatId`; `createFile` writes it from the scope and `rowScope()` rejects anything else (SQLite has no CHECK constraint here — drizzle-kit push cannot diff one cleanly). Names are unique per owner. Every read and write filters by scope, so no call crosses scopes.

## Storage and path invariants

Blob paths are `<root>/<workspace UUID>/<file UUID>/<sha256>` or `<root>/_chats/<chat id>/<file UUID>/<sha256>`. Workspace ids must be UUIDs, so a workspace scope can never resolve onto `_chats`; chat ids must be one `[\w-]` path component. Use `src/lib/workspaces/paths.ts` for every derived path:

- `validateFilename()` permits one safe path component and rejects empty/overlong names, `.`, `..`, separators, NUL, and traversal forms.
- Containment guards apply even to derived UUID/SHA segments.
- SHA is a version stamp/content address within one file, not global deduplication; identical bytes in different files retain separate blobs.
- `stageBlob()` hashes and writes a temporary blob before the DB mutation. The row insertion/update is the publish point.

`replaceFile()` is mandatory compare-and-swap. It updates only when scope, file ID, and current SHA match `expectedSha`; a miss throws `ConflictError(currentSha)`. `deleteFile()` takes an optional `expectedSha` with the same semantics. Remove a losing staged blob and remove the replaced blob after a successful version change. A crash may leave an unreferenced staged blob, which deleting the owner cleans up.

Every writer—human or agent—must send the SHA it actually read. Never silently overwrite or invent last-write-wins behavior.

## Reading and limits

Reads and listings are scoped and derive blob locations from the row. Text extraction is cached by SHA; NUL-free bytes are UTF-8, while PDF/DOCX use the extraction adapter. Binary sniffing checks the initial bytes.

Preserve current limits unless explicitly changing the capability contract:

- API upload/replace: 10 MiB.
- Agent create/edit: 350 changed or created lines.
- `workspace_read`: explicit range required above 500 lines.
- `workspace_grep`: 64 KiB output, 200 matches, regex work isolated behind a timeout.

## Agent tools and approvals

`src/lib/tools/workspace/` builds tool families from one implementation: `fileTools(family, { visionCapable })`. A `FileToolFamily` fixes the name prefix, how a call resolves its scope from the tool context, and whether it is `deletable`.

- `workspaceFamily`: `workspace_ls`, `workspace_grep`, `workspace_read`, `workspace_edit`, `workspace_create_file`. `composeSystemPrompt.ts` advertises this exact set for an active `workspaceId`.
- `monitorFamily(resolveChatId)`: the same five as `monitor_*` plus `monitor_delete_file` (CAS against the `sha256` that `monitor_ls` lists). Chat-scoped, so always auto-accepted: no approval and no interactive-session requirement — they run in headless checks. Same limits and CAS.

Workspace create/edit require an interactive session and emitter. Mutations pause for approval unless workspace/file policy auto-accepts. File-level policy overrides workspace defaults. Edit uses an exact match, requires uniqueness unless `replaceAll`, caps replacements, snapshots freshness around approval, and finally calls CAS. Cancellation, rejection, stale state, and conflicts return structured errors. Successful mutations emit `workspace_file_changed` carrying the scope; `runHeadlessTurn` folds the chat-scoped ones into `filesChanged`.

Reads must never cross scope boundaries. Image reads inject image content only for a vision-capable model; grep skips images.

## API and UI

Routes under `src/app/api/workspaces/` provide workspace CRUD/archive and file list/create/read/raw/replace/delete/policy updates; `src/app/api/chats/[id]/files…` serves chat-owned files, only for a monitor's main chat (any other chat is 404). File list/create/read/raw/replace/delete are the shared handlers in `src/lib/workspaces/fileRoutes.ts`, parameterized by a URL-id → scope resolver; the policy PATCH stays workspace-only. A missing `expectedSha` is a bad request; stale SHA returns 409 with `currentSha`.

`FilesTab` and `FileViewer` take a `scope`; their hooks (`src/lib/hooks/api/useFiles.ts`) and `qk.files(scope)` key off it. `FilesTab` handles upload, note creation, deletion confirmation, and (workspace scope only) per-file approval mode. Only workspace files have their own page; other scopes must pass `onOpenFile`. `FileViewer` keeps the loaded SHA/content as the draft base:

- Adopt remote content only when the local draft is disposable.
- Preserve dirty drafts and show conflict state.
- Save against the draft's base SHA.
- On 409, refetch the winner; an explicit overwrite retries against that newly observed SHA.

The UI treats detected binary files as read/download-only. Preserve that boundary; agent/API replacement paths require extra care because extraction and the current NUL sniff do not by themselves prove bytes are safely editable text. The raw route serves the stored MIME inline under the artifact sandbox CSP plus `nosniff`, so HTML/SVG opened directly runs off-origin with no network; keep that header on any new raw path. Keep UI data access in TanStack Query hooks via `apiFetch` and `qk`.

## Lifecycle

Archive changes listing visibility only. `deleteScopeFiles()` removes an owner's rows and complete tree, including crash orphans: workspace deletion uses it (related chats and their own files are detached, not deleted), and chat deletion (`deleteChatWithOrphanCleanup`, private-session cleanup) removes the chat's files.

`migrateWorkspaceBlobs()` is the idempotent boot migration from the legacy shared-blob layout (two-hex-char shard directories, so `_chats` is never mistaken for one). Copy/link placement failures retain the legacy tree for retry. Rows whose legacy source is already missing are reported as orphaned but cannot be recovered and do not currently block legacy-tree removal.

## Verification

Start with `src/lib/workspaces/paths.test.ts`, `files.test.ts`, and `src/lib/tools/workspace/fileTools.test.ts`. Add focused tests for changed CAS/cleanup, extraction, grep, approval, or stale-state behavior. Verify invalid/duplicate/oversize names, cross-scope isolation, concurrent 200-versus-409 saves, dirty-draft preservation, raw bytes, policy precedence, archive, migration, and deletion.

Related skills: `yaawc-database` for metadata/schema; `yaawc-streaming-events` for approvals and `workspace_file_changed`; `yaawc-api-endpoints` for route conventions; `yaawc-artifacts` for workspace-owned artifact lifecycle; `yaawc-design-system` and `yaawc-frontend-architecture` for workspace UI.
