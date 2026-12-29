---
name: yaawc-dashboard-widgets
description: Dashboard LLM/code widgets, sources and sandboxing, builder, charts, and home/dashboard boards.
---

# Dashboard Widgets

Two widget kinds, a discriminated union in `src/lib/types/widget.ts`:

- **`LlmWidgetConfig`** (`widgetType: 'llm'`) — `prompt` + `provider`/`model` + optional `tool_names`. Output is produced per-refresh by an LLM transforming fetched sources.
- **`CodeWidgetConfig`** (`widgetType: 'code'`) — user-authored JS run **deterministically** in the Docker sandbox (gated on code execution being enabled). Replaces per-refresh LLM calls.

Both extend `WidgetConfigBase` (sources, refresh cadence, per-surface placement). `WidgetView` is the wire type (adds id, `revision`, layouts, and output: `content`, `charts`, `error`, `lastUpdated`, `expiresAt`; dates are ISO strings); the client's `Widget` adds `isLoading`. Placement is per-surface: `showOnHome` / `showOnDashboard` are independent, with independent `homeLayout` / `layout` grids. An imported widget without `showOnDashboard` counts as shown. Slot and surface helpers shared by client and server: `src/lib/dashboard/placement.ts`.

## Two surfaces, shared hook

Rendered on `/dashboard` (`src/app/dashboard/page.tsx`) and the home/new-chat page (`EmptyChat` via `HomeWidgetBoard`). Both share `useWidgetBoard` (`src/lib/hooks/`) and `WidgetGrid`; board UI in `src/components/dashboard/`. Widget content is rendered by `WidgetContent.tsx` (chart provider + sanitize); `useDashboard.ts` composes the query hooks in `src/lib/hooks/api/useWidgets.ts` with refresh, export/import, and the synced display options (`yaawc_dashboard_settings`, the only dashboard key left in settings).

- Layout, placement, delete, and theme expiry are optimistic: pending changes are laid over the fetched list and sent one at a time. They are written to the query cache only once accepted, so a refetch can't overwrite them and a failure undoes only that change.
- Create, edit, and import wait for the server. The editor sends the revision it was opened with and closes only on success, so a refusal keeps the draft.
- Each board refreshes its expired widgets once per mount. A theme change expires output only while a board is mounted.

## Storage & service

`widgets` table; all access through `src/lib/dashboard/widgetService.ts`, validation in `widgetSchema.ts`. Routes under `/api/dashboard/widgets`:

| Route                | Behavior                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`              | List in insertion order                                                                                                         |
| `POST /`             | Create in the first free slot of `surface`                                                                                      |
| `PUT /`              | Import: replaces all in one transaction; any invalid entry is a 400 and changes nothing. Output is kept but expired             |
| `PATCH /[id]`        | Either `{ revision, config }` (full replacement; 409 if stale; bumps the revision, expires output) or placement flags, not both |
| `DELETE /[id]`       | Delete                                                                                                                          |
| `PUT /layouts`       | Positions on one surface; ignores unknown ids                                                                                   |
| `POST /[id]/refresh` | Returns fresh output as is unless `force`; a failed run is a 200 with `error` set                                               |
| `POST /expire`       | Expires all output                                                                                                              |

- `revision` moves only with `config` (and on import, for kept ids); placement and layout changes never bump it.
- Concurrent refreshes of one id + revision share a run. Output is stored only if the row is still at the revision the run started from.
- A failed run sets `lastError` and leaves the stored output and expiry alone; the UI shows the error in place of the content.
- `migrateDashboardWidgets.ts` runs at boot: it imports the old `yaawc_dashboard_widgets` settings row and renames it to `.bak`, which marks it done. An empty table does not mean "not migrated".

## Processing routes (`src/app/api/dashboard/*`)

`process-*` serve editor previews and store nothing; saved widgets run through the refresh route, on the same runners.

- `process-widget/route.ts` — LLM widgets via `llmWidgetRunner`. Theme appended to the prompt; sources fetched server-side. `{{location}}` is substituted only on refresh.
- `process-code-widget/route.ts` — code widgets via `codeWidgetRunner`.
- `widget-builder/route.ts` — SSE stream for the Phase-2 builder agent; **server-enforced 4-tool allowlist**.

Sources are always fetched server-side via `src/lib/dashboard/sources.ts` (`fetchSourceContent`, `MAX_SOURCES_PER_WIDGET`).

## Sandbox & runner

`src/lib/dashboard/codeWidgetRunner.ts` — nonce harness, fail-closed parse, semaphore (N=3), line-mapped categorized errors. Runs via `src/lib/sandbox/dockerExecutor.ts` `executeCode(code, { stdin })`. Code-widget contract: `render({ sources, now, location, theme })` — the single source of truth is `WIDGET_THEME_CONTRACT` in `src/lib/widgets/widgetTheme.ts`, reused by `codeWidgetTemplate.ts`, the modal RuntimeHelp, and the builder prompt. The global `chart(spec)` helper returns `<Chart id="cN"/>` placement text, but the parent validates only simplified chart input and normalizes it to canonical `ChartSpec` before returning the result; canonical-format source intentionally fails.

## Output sanitization

`src/lib/dashboard/sanitizeWidgetOutput.ts` (DOMPurify). Output is markdown (markdown-to-jsx) and may carry `<Chart id="c0"/>`. Policy (owner-approved-code trust model): images ALLOWED incl. remote http(s) + raster `data:`; **SVG blocked** in every form; script/iframe/object/embed/base/link/style blocked; inline `style` passes through unsanitized (trusted, incl. `url(...)`); `<Chart>` preserved.

## Charts

`src/lib/chart/chartInput.ts` is the only public code-widget chart contract: required titled `bar`/`line`/`area` input uses unique string-or-number `labels` and aligned numeric `series` values; pie input uses unique non-negative `slices` with a positive total. It enforces the 100-label, 15-series, and 20-slice limits, 500-character/color safety, applicable options, and normalizes valid input to the canonical spec.

`src/lib/chart/chartSpec.ts` remains the renderer/history schema. `CHART_MAX_PER_WIDGET` is 10. Dashboard `chart(spec)` preserves generated `<Chart id="cN"/>` placement, and stored normalized specs are keyed by those ids. Existing stored canonical specs remain readable; canonical-format source passed to a refreshed code widget is intentionally rejected with no adapter.

## Theme-aware rendering

`src/lib/widgets/widgetTheme.ts` is the hub. `resolveWidgetTheme()` resolves live CSS tokens to concrete `rgb()` (client-only, via a throwaway probe element); `DEFAULT_WIDGET_THEME` is the server/fallback; `themePromptBlock()` builds the LLM prompt section. The client sends `theme` on every refresh and preview. LLM widgets get it in the prompt; code widgets get it as the 4th `render()` arg (injected via stdin); the builder threads it through to its previews too.

## Phase-2 widget-builder agent

In-editor agent proposing incremental widget edits. Prompt: `src/lib/prompts/simplifiedAgent/widgetBuilder.ts`. Tools: `src/lib/tools/agents/widgetBuilderTools.ts` — one factory (per-turn closure) = `read_current_widget`, `sample_source`, `preview_widget_output` (≤5/turn), `propose_widget_changes` (emits `widget_proposal`). Reuses `SimplifiedAgent.searchAndAnswer(customTools, customSystemPrompt)` — no class change. UI: `WidgetChatPanel` + `WidgetProposalCard` (delta + Accept/Reject, base-revision stamp).

### Mode-dependent within-turn state (IMPORTANT)

Tools close over a per-turn `ctx.state` rebuilt from `body.widget`. `propose_widget_changes` advances `ctx.state` to the proposed code **only when `ctx.autoAccept` is ON** (auto-apply ⇒ proposal is truly applied client-side, so the agent can preview→fix→re-propose in a loop). In **manual** mode advancing is a bug (the agent previews unapproved code, thinks it's applied, and runs past the approval gate): leave `ctx.state` untouched, return a hard STOP ("not applied, end your turn"), exactly ONE proposal/turn. Client `handleAcceptProposal` must **not** bump the revision (only user manual edits bump) — bumping makes later same-turn proposals go stale in auto-accept.

## Gotchas

- **Sandbox stdin needs `hijack: true`** on dockerode `container.attach` — without it `stream.end()` never half-closes the socket and the container's `readFileSync(0)` blocks until timeout ("preview does nothing"/hangs). The post-wait drain is bounded by a 2s race + `destroy()` so a stuck drain can't hang the request or leak a semaphore slot.
- **No SSRF guard in `sources.ts` — deliberate.** Self-hosted single-user; sources are operator-authored/approved/visible; internal/LAN/localhost sources are a wanted feature. Plain fetch, any scheme/host, follows redirects. Reinstate only if the app ever goes multi-tenant (comment in-file explains the choice).

Related: `yaawc-streaming-events` (`widget_proposal`, widget-builder stream), `yaawc-database`, `yaawc-settings-persistence`, `yaawc-design-system`, `yaawc-prompt-system`.
