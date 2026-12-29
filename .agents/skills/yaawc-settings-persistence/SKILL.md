---
name: yaawc-settings-persistence
description: Settings sync, model selection, config/DB boundary, encrypted credentials, and server-side reads.
---

# Settings & Persistence

## The split (read this first)

- **`config.toml` holds ONLY genuine infra** — Docker/code-execution config, `BASE_URL`/port, and the required encryption passphrase (`SECURITY.ENCRYPTION_PASSPHRASE`, which can't live inside the thing it protects). Never auto-generated: `src/lib/encryption.ts` derives the AES key from it via scrypt; if unset, credential storage is unavailable and `GET /api/auth/session`'s `encryptionConfigured: false` drives a full-app blocking gate (`EncryptionGate`, wraps `RootLayout`) until the user sets it. Never overwrite an existing `config.toml`.
- **All credentials — MCP auth, provider/search API keys, and OpenAI-compatible header values — live encrypted in the DB**. API keys use the dedicated `credentials` table (`src/lib/credentials.ts`, AES-256-GCM via `src/lib/encryption.ts`); compatible-provider definitions use `openai_compatible_providers` with independently encrypted header values. `app_settings` is shipped verbatim to every client by `GET /api/settings`, so ciphertext must never land there. The synced `notificationsEnabled` setting is read server-side at record time: while off, the notification store (`src/lib/notifications/store.ts`, backed by its own `notifications` table) records nothing.
- **The optional password is the exception in `credentials`**: `auth.password` holds a scrypt hash, unencrypted, read only through `src/lib/auth/server.ts`. Never use `getCredential` for it: that returns `''` when decryption fails, which would read as no password.
- **Search endpoint URLs and ordinary settings are DB-backed** via the `MIGRATED_SETTING_KEYS`/localStorage-sync path below, unencrypted, like `searchProvider`. OpenAI-compatible provider definitions are not localStorage settings: manage them through the provider API and Settings → AI Models, where their canonical URLs, enabled/capability flags, and header names are redacted metadata. A provider's declared reasoning-effort levels are a column on that same row, not an `app_settings` key; the row's `updatedAt` rotates the discovery-cache signature and the provider routes invalidate the model cache, so a capability edit needs no separate invalidation path.
- Everything else is DB-backed (`app_settings` table) or **request-supplied**. Compatible-provider discovery and model requests run from the YAAWC server process/container; a provider URL using `localhost` is resolved there, not in the browser.
- Non-secret, non-device settings sync **localStorage ⇄ DB**; the **DB is the durable source of truth**. Device-local UI prefs (theme, accent, bg, chat width) are excluded.

## Adding / changing a synced setting

1. **Add the localStorage key to `MIGRATED_SETTING_KEYS`** in `src/lib/settings/keys.ts`. This single allowlist (shared by client persist + the server route, so keep it dependency-free) is what makes a key DB-backed and cross-device. Keep using `useLocalStorage*` at call sites — they're unchanged; `persist.ts` intercepts writes.
2. If a value was previously read from `config.toml`, **seed it once** in `src/lib/settings/seed.ts` (first-boot migration of legacy config values into `app_settings`).
3. To read it **server-side**, add/extend a helper in `src/lib/settings/server.ts` (`getSettings([keys])` on hot paths; `getAllSettings()` otherwise; typed getters like `getSearchProviderSelection`). Booleans are stored as `'true'`/`'false'`.

**Do NOT migrate:** device-local UI prefs (`appTheme`, `userBg`, `userAccent`, `chatWidthWide`, `codeExecutionWarningAccepted`), or server-owned data such as dashboard widgets (`widgets` table; only `yaawc_dashboard_settings` syncs). Secrets never go through `MIGRATED_SETTING_KEYS`/`app_settings` at all — see `credentials.ts` above, or the `yaawc-mcp-integration` skill for MCP auth.

## Sync layer — `src/lib/settings/persist.ts` (subtle; tread carefully)

- Patches **`Storage.prototype.setItem`/`removeItem` once** (NOT the `localStorage` instance — assigning to the exotic instance is silently dropped). Guards `this === window.localStorage` so `sessionStorage` writes never sync. Only allowlisted keys trigger a debounced PATCH (`FLUSH_DELAY_MS`). Debounced persistence remains best-effort and retryable; explicit `flushSettings()` callers receive write failures.
- **Per-browser `settingsDbMigrated` marker** (itself NOT a migrated key): absent means the DB was never loaded into this cache, so nothing is saved; `loaded` allows saves. Until it is `true`, the DB may be incomplete (seeded from config / written by another device but missing this browser's local-only keys), so hydration **MERGES** (server wins for keys it has; local-only keys backed up, never deleted). Once `true`, the server is authoritative and cross-device deletions propagate (`removeAbsent`).
- `hydrateSettingsFromDb()` runs once on startup (watchdog opens the gate if the fetch hangs). `resyncSettingsFromDb()` re-pulls on focus/visibility (throttled, single-flight), and retries a first load that failed. Pending/in-flight keys are always protected so a sync never clobbers a just-made local change. `pagehide` flushes with `keepalive`.
- **Full storage**: a DB value that cannot be stored locally blocks saves of that key until a later sync stores it, so a view's empty state never replaces it.
- **Sign-out** wipes the cache with `localStorage.clear()`, never `removeItem`, which would delete the instance's settings. That also removes the marker, so nothing reaches the DB, from here or other tabs, until settings load again.
- **Hydration-gated consumers**: views that snapshot localStorage on mount and write state back (e.g. `ChatWindow`) must wait for `isSettingsHydrated()` / `subscribeSettingsHydrated()` before persisting (stale-on-mount values would otherwise clobber newer DB values). Views that must also follow later re-syncs (e.g. `SettingsPanel`) listen to `subscribeSettingsSynced()`.

## Settings UI

One controlled `SettingsPanel` (`src/app/settings/SettingsPanel.tsx`) rendered on **two surfaces**:

- The `/settings` page — URL-driven `SectionKey` state, deep-link fallback.
- A **global modal** — `SettingsModalProvider` (mounted in `layout.tsx`) exposes `useSettingsModal().openSettings(section?)`. Entry points (sidebar/mobile gears, personalization/preset/persona pickers) **open the modal**, they do not navigate.

Sections live in `src/app/settings/sections/*`; section components in `src/app/settings/components/*`.

## Model selection

`ModelPicker` (`src/components/models/`) drives Chat/System model choice; the embedding and memory models use `Select`/`ModelField` in their settings sections. Note:

- **Per-request composer choices** (chat/system model, each role's optional reasoning effort, selected prompts, vision) are NOT read server-side from `app_settings` — they remain **request parameters** so a live change takes effect immediately without a debounce-staleness race.
- **Ambient settings** (memory flags, personalization, `autoTitleEnabled`) are read server-side, not sent in request bodies. `autoTitleEnabled` (instance-wide, **default `true`**) gates auto-generated chat titles; the chat route reads it via `getBooleanSetting(..., true)`.
- `citationPassagesEnabled` (instance-wide, **default `true`**) only hides citation passages in the client (`CitationLink`); they are always computed and saved, because the original page is cached for hours only.
- The **memory-processing model** and the **embedding model** have their OWN keys (`memoryModel*`, `embeddingModel*`), independent of the chat picker's `systemModel`.
- Reasoning effort is native-model capability metadata, not part of model identity. `chatReasoningEffort` and `systemReasoningEffort` are DB-synced optional keys; omission is Provider default and selecting it removes the key. Unsupported or stale values are resolved by the server when a model reference is resolved, without rewriting durable definitions.

Related: `yaawc-api-endpoints` (the `/api/settings` and compatible-provider routes), `yaawc-agent-panel` (`panelPresets`/`panelSelection` keys), `yaawc-dashboard-widgets` (`yaawc_dashboard_settings` key), `yaawc-database` (the `app_settings` and provider schemas).
