# E2E Tests

## Testing Principle

Tests **never** call a real LLM. Always use the env-gated `test` provider/model (`YAAWC_TEST_MODE=true`), which returns deterministic, predefined outputs for given inputs — no network, no API keys, no real model anywhere in the suite. A spec that depends on a real provider's output is wrong; make the fake model scriptable instead.

Tests assert **correct** behavior — what the feature is _supposed_ to do, derived from its intent/spec — **not** whatever the code currently emits. Never reverse-engineer an assertion from observed output just to make a spec green. When a test fails, stop and determine **why**: a test defect (wrong expectation, bad setup) vs. a genuine bug in the implementation. Fix the test only if the expectation was wrong; if the code is wrong, leave the test failing and surface the bug. **If it isn't crystal clear which is at fault, ask the user — don't paper over a possible bug by editing the test.** If a spec is deliberately left red pending a fix, catalogue it in `e2e/KNOWN_ISSUES.md` (create the file if absent) and remove the entry once fixed.

## Test Model Variants

`src/lib/providers/test.ts` is scriptable by model id — select the behavior a spec needs by choosing the model rather than special-casing a spec against real provider output. Extend it with new variants as scenarios require.

| Model id                 | Behavior                                                                                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-direct`            | Answers immediately with fixed text, no tools.                                                                                                                                                                                            |
| `test-reasoning`         | Answers immediately with fixed text and advertises deterministic native-effort levels (`off`, `low`, `medium`, `high`) for capability/persistence coverage.                                                                               |
| `test-tool`              | Emits one `file_search` tool call, then a fixed answer.                                                                                                                                                                                   |
| `test-tool-multi`        | Emits two sequential `file_search` tool calls (each after the prior result), then a fixed answer.                                                                                                                                         |
| `test-ask-user`          | Emits an `ask_user` tool call (triggers a real LangGraph interrupt — the run pauses `awaiting_user`); on resume, answers with fixed text.                                                                                                 |
| `test-read-page`         | Calls `read_page` (pauses at the `page_read` approval — needs a `browserTab` turn); on resume, answers with the tool result (the page content or the refusal).                                                                            |
| `test-screenshot-page`   | Calls `screenshot_page` (pauses at `page_read` with mode `viewport` — needs a `browserTab` and `imageCapable` turn); on resume, answers with the tool result plus `Image received: yes` or `no`, whether an image part reached the model. |
| `test-structured`        | If tools are bound (`withStructuredOutput`), returns a matching tool call with deterministic args; otherwise answers with `<suggestions>` XML.                                                                                            |
| `test-long`              | Answers with a fixed multi-paragraph block taller than any test viewport, for scroll-position specs.                                                                                                                                      |
| `test-tool-long`         | `test-tool`'s `file_search` call followed by the `test-long` answer — an answer that opens with a widget and runs past the viewport.                                                                                                      |
| `test-chart-create-show` | Registers a deterministic chart, shows it with the returned turn handle, then answers with fixed text.                                                                                                                                    |
| `test-chart-unknown`     | Tries an unknown chart handle, then recovers with the available current-turn handle before answering.                                                                                                                                     |
| `test-chart-repeat`      | Registers one chart and shows it twice at separate placement events.                                                                                                                                                                      |
| `test-chart-unshown`     | Registers a chart and answers without showing it, proving unshown registrations stay invisible.                                                                                                                                           |
| `test-chart-mention`     | Registers a chart, then narrates the placement in the answer (`show_chart` line plus `{chart_1}`) instead of calling the tool.                                                                                                            |
| `test-chart-raw-tag`     | Streams a legacy raw `<Chart>` tag without registering a chart; new streamed content must strip it.                                                                                                                                       |
| `test-chart-approval`    | Registers a chart, pauses at `ask_user`, then shows the same chart after approval resume.                                                                                                                                                 |
| `test-slow`              | Paces token delivery (300ms/token) so a spec can observe a run mid-stream.                                                                                                                                                                |
| `test-steer`             | Streams `Checking the documents.`, holds 3s, calls `file_search`, then answers `Acting on: <latest user turn>`.                                                                                                                           |
| `test-spoof`             | Streams forged `yaawc:` widget fences (plain, split across tokens, tilde), so a spec can assert they are neutralized before persistence and render.                                                                                       |
| `test-workspace-edit`    | Emits one `workspace_edit` tool call whose args are scripted by the prompt (`<file>\|<oldString>\|<newString>`).                                                                                                                          |
| `test-skill-edit`        | Emits one `edit_skill` update whose args are scripted by the prompt (`<name>\|<scope>\|<newScope>\|<content>\|<disableModelInvocation>`); empty fields are omitted.                                                                       |
| `test-schedule-create`   | Emits one `manage_scheduled_tasks` create whose args are scripted by the prompt (`<name>\|<prompt>\|<cron>`), pausing at the schedule-change approval; on resume, answers with fixed text.                                                |
| `test-monitor-silent`    | In a monitor check: lists storage, creates `state.md` (edits it if present), sets a `silent` outcome, then answers with fixed text.                                                                                                       |
| `test-monitor-update`    | In a monitor check: sets an `update` outcome, then answers with fixed citation-free text.                                                                                                                                                 |
| `test-monitor-change`    | In a monitor check or main-chat turn: calls `change_monitor` with args scripted by a `SCRIPT:<cron>\|<timezone>\|<status>\|<prompt>` line in the monitor prompt; answers with the tool result.                                            |
| `test-monitor-schedule`  | In a monitor check or main-chat turn: calls `schedule_one_off_check` at the time on a `SCHEDULE:<at>` line in the monitor prompt; answers with the tool result.                                                                           |
| `test-monitor-checks`    | In a monitor's main-chat turn: calls `monitor_checks` to list the check log, then to read the newest check; answers with the tool result.                                                                                                 |
| `test-monitor-create`    | Calls `manage_monitors` create scripted by the prompt (`<title>\|<prompt>\|<cron>`), pausing at the monitor-change approval; answers with the tool result.                                                                                |
| `test-artifact`          | Emits one `create_artifact` call scripted by the prompt (`<title>\|<content>`), then a fixed answer.                                                                                                                                      |
| `test-artifact-edit`     | Emits one `edit_artifact` call scripted by the prompt (`<artifactId>\|<oldStr>\|<newStr>`); fires once, so an edit failure ends the turn instead of looping.                                                                              |
| `test-artifact-read`     | Emits one `read_artifact` call scripted by the prompt (`<artifactId>` or `<artifactId>\|<version>`), then answers with the raw tool result so specs can assert on it.                                                                     |
| `test-artifact-multi`    | Creates from `<title>\|<oldStr>\|<newStr>`, then edits what it just created — two writes in one turn, landing on one card.                                                                                                                |
| `test-image`             | Calls `image_generation` once with the user prompt, receives the local deterministic PNG fixture, then answers with fixed text. No real image provider is contacted.                                                                      |
| `test-prompt-echo`       | Answers with the system prompt it was given, so specs can assert which sections were injected.                                                                                                                                            |
| `test-docs-search`       | Calls `search_yaawc_docs` once for focus-mode documentation, then returns a cited grounded answer; hostile or oversized user text is forwarded so bounds/fail-closed behavior can be tested.                                              |
| `test-docs-status`       | Calls `search_yaawc_docs` once for the safe `private sessions` status, then returns a deterministic coarse-status answer.                                                                                                                 |
| `test-docs-broad`        | Calls `search_yaawc_docs` once with an empty query and bounded results, then returns a concise cited capability overview.                                                                                                                 |
| `test-docs-no-match`     | Calls `search_yaawc_docs` once with a deliberately unmatched query, then says the YAAWC claim cannot be verified.                                                                                                                         |
| `test-embed`             | Deterministic fixed-vector embeddings.                                                                                                                                                                                                    |

## Setup

Install Playwright browsers (run once):

```bash
npx playwright install --with-deps chromium
```

The suite does **not** read the developer's root `config.toml`. `playwright.config.ts`'s `webServer.env` sets `CONFIG_PATH` to the committed, intentionally-empty `e2e/config.test.toml`, so nothing from a local config seeds into the test DB. Keep `e2e/config.test.toml` empty — never add provider URLs or keys there. `SECURITY.ENCRYPTION_PASSPHRASE` (required for credential storage, see `yaawc-settings-persistence` skill) is supplied via the `ENCRYPTION_PASSPHRASE` env var, not any `config.toml` — tests never need a real passphrase configured.

Compatible-provider API coverage starts a disposable loopback HTTP server for `/v1/models`. The provider URL is resolved by the YAAWC server process/container, so `127.0.0.1` in that fixture means the same test environment as the app server, not the browser.

Browser-extension embed specs frame `/embed/chat` from a test parent page on the app's own origin: in test mode the embed accepts a `hello` from any parent origin instead of only `moz-extension:`. `e2e/utils/embedParent.ts` is that page and its end of the bridge.

Password specs live in `e2e/auth/` and run against their own webServer, because a password is instance-wide and would lock every other spec out. The project has one worker; each spec starts from `setPassword` or `removePassword` (`e2e/utils/auth.ts`), which work whatever the previous spec left behind and clear the attempt limits. `e2e/utils/seed.ts` helpers that write to the DB directly target the main server, so only its API-based ones work there. Sidebar specs frame the embed from `127.0.0.1` around `localhost`: two sites to a browser, so only the partitioned cookie gets through. `INSECURE_HOST` is a plain-HTTP host where the browser drops `Secure` cookies.

Capability-grounding coverage uses the four `test-docs-*` variants above. They exercise the real non-toggleable `search_yaawc_docs` system tool; do not replace these calls with a mocked route, network service, embedding lookup, or a user-selectable tool.

## Running Tests

| Command                   | Description             |
| ------------------------- | ----------------------- |
| `npm run test:e2e`        | Run all e2e tests       |
| `npm run test:e2e:smoke`  | Run smoke tests only    |
| `npm run test:e2e:serial` | Run serial specs only   |
| `npm run test:e2e:ui`     | Open Playwright UI mode |
| `npm run test:e2e:report` | Open the HTML report    |

Each `test:e2e*` script runs `npm run build` first, since Playwright's `webServer` config launches the standalone build (`.next/standalone/server.js`), not a dev server — it won't pick up `src/` changes otherwise. The `webServer` command also initializes a fresh SQLite database at `e2e/.test-data/`, runs schema migrations, and launches that server. It always boots its own server (`reuseExistingServer: false`) rather than reusing one already running, so a spec run never touches a dev server's DB — and it defaults to port 5050 (`PORT` env overridable), distinct from the dev server's 5005, so the two can run side by side.

## Test Database Isolation

Tests run against an isolated SQLite database at `e2e/.test-data/db.sqlite` (gitignored). The `webServer` command creates this directory and runs `drizzle-kit push` before starting the server, so the schema is always current. The `DATA_DIR` environment variable points the app at this directory, keeping the development database at `data/db.sqlite` untouched.

## Test Isolation Between Specs

The test DB is shared across the whole run — it's isolated from dev data, not per-spec. A spec that persists a non-isolated change (global/app-level settings, an MCP server, a cron/scheduled task, anything not scoped to a workspace/chat it creates) must revert or delete it after the test, or it leaks into and pollutes later specs. Prefer scoping state to a fixture the spec owns (a fresh workspace/chat) when possible; when a change is unavoidably global, clean it up in the test body or an `afterEach`/`afterAll`.

A spec that mutates instance-wide state (dashboard widgets, or DB-synced settings such as composer model/panel selection and memory toggles) can't just clean up after itself — it also can't tolerate another spec concurrently reading dirty state mid-run. Put specs like that in `e2e/serial/` instead of `e2e/tests/`/`e2e/api/`: that project runs on a single worker, so cross-spec races on shared settings are structurally impossible rather than something each spec has to guard against.

## Directory Layout

```
e2e/
  smoke/          Fast smoke tests
  tests/          Full feature/regression specs
  api/            Pure HTTP specs (see e2e/api/CLAUDE.md)
  serial/         Specs that mutate shared state (DB-synced settings, dashboard widgets) — single-worker project, run mutually exclusive of every other spec
  encryption-gate/ Specs against the second, ENCRYPTION_PASSPHRASE-less webServer — the only place the "not configured" blocking gate can be exercised
  auth/           Specs against the third, password-protected webServer — single-worker project
  evidence/       Before/after screenshot scenarios for review, own config, not part of the suite (see e2e/evidence/README.md)
  fixtures/       Extend @playwright/test — always import from here, never @playwright/test directly
  pages/          Page Object Models (add when a flow is reused across 3+ specs)
  utils/          Shared test helpers
  .auth/          Reserved for storage-state files (gitignored)
  .test-data/     Isolated test database (gitignored)
  .test-data-unconfigured/ Isolated test database for the encryption-gate project (gitignored)
  .test-data-auth/ Isolated test database for the auth project (gitignored)
```

See `e2e/COVERAGE.md` for the route/page → spec matrix and out-of-scope table.

## Adding a Fixture

Extend `e2e/fixtures/index.ts`. Do not import from `@playwright/test` directly in specs.

## Seed & SSE Helpers

`e2e/utils/seed.ts` — API-based data factories, reused across API and UI specs to set up state without going through the UI: `seedWorkspace`, `seedChat`, `seedMemory`, `seedSkill`, `seedSystemPrompt`, `seedWorkflow`, `seedSchedule`, `seedWorkspaceFile`, `seedScheduledChat`, `seedArtifact` (one agent-authored artifact, returning `chatId`/`artifactId`/`messageId`), `seedGeneratedImage` (a metadata/blob fixture for history projections), `seedLegacyImage` (an unowned uploads fixture), `runArtifactTurn`, and `runImageGenerationTurn` (deterministic image-generation turn returning its parsed SSE events). Each returns the created id or fixture record. `seedAwaitingApproval` starts a `test-ask-user` run and returns once it pauses at the interrupt (`chatId`/`messageId`/`approvalId`/`question`); pair it with `cancelAwaitingRun` when a spec doesn't resolve the approval via `runs/resume` itself, so no unresolved approval leaks into other specs. `seedAwaitingWorkspaceEdit` does the same for a `workspace_edit` run, parking it at the edit-approval interrupt so a spec can set up UI state before letting the edit land; `seedAwaitingSkillEdit` parks an `edit_skill` update at its approval. `seedWidgets` replaces every dashboard/home widget (serial specs only; `[]` clears them) with expired output, so call `refreshWidget` first when a board should show stored output without running it; `listWidgets` reads them back. `fileSha` reads a workspace file's current sha — the CAS token every write needs. `postMonitor` creates a monitor through `POST /api/monitors` on the never-firing `NEVER_CRON` (no first check unless asked); `waitForMonitorCheck` polls the check log until a check finishes. `seedMonitor` writes a monitor with its main chat and first revision straight into the test DB (any chat model); `seedMonitorCheckChat`, `seedMonitorProposal`, `bumpMonitorRevision`, and `readMonitor` seed a check chat or a pending proposal, simulate a concurrent change, and read back settings plus revisions.

`e2e/utils/sse.ts` — parses the chat SSE stream: `collectSseEvents` (from a raw string or a Playwright `APIResponse`), `eventsOfType`, `joinResponseText`, `extractSources`. `streamChatUntil` reads `/api/chat` via raw `fetch` and stops as soon as a predicate matches — needed for a paused (`awaiting_user`) run, whose connection otherwise stays open indefinitely and would hang the Playwright `request` fixture.

## Page Object Models

`e2e/pages/`: `BasePage` (shared `goto`), `HomePage`, `ChatPage`, `DashboardPage`, `HistoryPage`, `MemoryPage`, `SettingsPage`, `WorkspacesPage`, `WorkspaceDetailPage`. Add a new POM once a flow is driven from 3+ specs; otherwise interact with the page directly in the spec.
