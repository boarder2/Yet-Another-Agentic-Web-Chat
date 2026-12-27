'use client';

/**
 * Database-backed persistence + hydration for the migrated settings keys.
 *
 * The DB (`app_settings`) is the durable, cross-device source of truth;
 * localStorage is demoted to a synchronous local cache so existing
 * synchronous reads (hooks' `getSnapshot`, chat send-time reads) keep working
 * with no flash. We capture writes by wrapping `localStorage.setItem` /
 * `removeItem` once, rather than editing every call site, which guarantees no
 * write path is missed. Only keys in the allowlist trigger persistence.
 */

import { writeLocalStorageBatch } from '@/lib/hooks/useLocalStorage';
import {
  MIGRATED_SETTING_KEYS,
  isMigratedSettingKey,
} from '@/lib/settings/keys';
import {
  fetchSettings,
  patchSettings,
  type SettingsPatch,
} from '@/lib/hooks/api/useSettings';
import { DASHBOARD_STORAGE_KEYS } from '@/lib/types/dashboard';

let installed = false;
// The hydration in progress, if any, so callers can share it.
let hydration: Promise<void> | null = null;
let latestHydration = 0;
// While true, cache writes (from applying server values) must NOT persist back.
let hydrating = false;
// Whether hydration has reconciled with the server (or given up offline).
// Consumers that read localStorage once and write their state back (e.g.
// useDashboard) must not persist until this is true, otherwise stale
// local-on-mount values can clobber newer DB values.
let settingsHydrated = false;
const SETTINGS_HYDRATED_EVENT = 'settings-hydrated';
// Fired after the cache is updated from the DB — on initial hydration AND on
// every later focus/visibility re-sync. Consumers that snapshot localStorage on
// mount (e.g. useDashboard) listen for this to re-read freshly-synced values.
const SETTINGS_SYNCED_EVENT = 'settings-synced';

/** Whether settings hydration has completed (success or offline give-up). */
export function isSettingsHydrated(): boolean {
  return settingsHydrated;
}

/**
 * Run `cb` whenever the cache is (re-)synced from the DB. Unlike
 * `subscribeSettingsHydrated`, this fires on every later re-sync too, so an
 * already-mounted view can refresh when another device's changes arrive.
 * Returns an unsubscribe function.
 */
export function subscribeSettingsSynced(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => cb();
  window.addEventListener(SETTINGS_SYNCED_EVENT, handler);
  return () => window.removeEventListener(SETTINGS_SYNCED_EVENT, handler);
}

function emitSynced() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SETTINGS_SYNCED_EVENT));
  }
}

/**
 * Run `cb` once settings hydration completes — immediately if it already has.
 * Returns an unsubscribe function.
 */
export function subscribeSettingsHydrated(cb: () => void): () => void {
  if (settingsHydrated) {
    cb();
    return () => {};
  }
  if (typeof window === 'undefined') return () => {};
  const handler = () => cb();
  window.addEventListener(SETTINGS_HYDRATED_EVENT, handler);
  return () => window.removeEventListener(SETTINGS_HYDRATED_EVENT, handler);
}

function markHydrated() {
  if (settingsHydrated) return;
  settingsHydrated = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SETTINGS_HYDRATED_EVENT));
  }
}

// Replaced, not cleared, when the cache is wiped: a save still in flight then
// re-queues its keys into the old set, where they are forgotten.
let pending = new Set<string>();
// Keys whose normal (non-keepalive) PATCH is currently awaiting a response.
// Tracked so the pagehide keepalive flush can re-send them if the browser
// aborts the in-flight request on unload.
const inFlight = new Set<string>();
// Keys whose DB value could not be stored here (storage full). Views see them as
// missing or old, so their writes must not replace what the DB holds.
const unstored = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
// The single in-flight flush, if any. Guards against overlapping PATCHes (an
// older, slower request must never land after a newer one and resurrect a stale
// value) and lets callers await the drain — a concurrent flush() coalesces onto
// it, and it settles only after the current pending batch succeeds or fails.
let currentFlush: Promise<void> | null = null;
const FLUSH_DELAY_MS = 400;
// If the hydration fetch hangs (neither resolves nor rejects), open the gate
// anyway so hydration-gated consumers don't suppress writes forever.
const HYDRATION_WATCHDOG_MS = 10_000;

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// localStorage marker (deliberately NOT a migrated/synced key) recording that
// THIS browser has reconciled its local cache with the DB at least once. Until
// it is set, the DB is treated as possibly-incomplete — it may have been seeded
// from config.toml on the server, or written by another device, without this
// browser's localStorage-only settings — so hydration MERGES (server values win
// for the keys it has; local-only keys are backed up) instead of letting the
// server delete keys it happens not to have. Once set, the server is
// authoritative and cross-device deletions propagate.
//
// Absent, it also means the DB was never loaded into this cache (a new browser,
// or one wiped by a sign-out), so writes are not recorded: components fill an
// empty cache with defaults, which must not replace or delete stored settings.
// Once loaded, the backfill still uploads such a default if the DB lacks the key.
const SETTINGS_MIGRATED_MARKER = 'settingsDbMigrated';

function isMigrationComplete(): boolean {
  return readRaw(SETTINGS_MIGRATED_MARKER) === 'true';
}

/** Whether the DB has been loaded into this cache since it was last empty. */
function isCacheLoaded(): boolean {
  return readRaw(SETTINGS_MIGRATED_MARKER) !== null;
}

function markCache(state: 'loaded' | 'true') {
  // Goes through the patched setItem, but record() ignores non-migrated keys,
  // so this never syncs to the DB (keeping the marker per-browser).
  try {
    localStorage.setItem(SETTINGS_MIGRATED_MARKER, state);
  } catch {
    // Best-effort; if storage is unavailable the next load simply re-merges.
  }
}

function buildPatch(keys: Iterable<string>): SettingsPatch {
  const patch: SettingsPatch = {};
  for (const key of keys) patch[key] = readRaw(key);
  return patch;
}

function scheduleFlush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    // Background persistence must never create an unhandled rejection. The
    // failed keys stay pending so a later write or pagehide can retry them.
    void flush().catch(() => {});
  }, FLUSH_DELAY_MS);
}

function flush(): Promise<void> {
  // Coalesce: if a flush is already running, return it — its loop drains
  // `pending` (including keys added after it started), so a concurrent caller
  // both avoids a racing PATCH and can await the same completion. Errors are
  // deliberately propagated so explicit callers can report persistence
  // failures; background callers attach a rejection handler above.
  if (currentFlush) return currentFlush;
  if (pending.size === 0) return Promise.resolve();
  currentFlush = (async () => {
    try {
      while (pending.size > 0) {
        // Wiped since they were recorded: every value would be sent as null.
        if (!isCacheLoaded()) return forgetUnsaved();
        const queue = pending;
        const keys = [...queue];
        queue.clear();
        for (const key of keys) inFlight.add(key);
        try {
          await patchSettings(buildPatch(keys));
        } catch (error) {
          // Re-queue on failure and stop; a later write (or pagehide) retries.
          for (const key of keys) queue.add(key);
          throw error;
        } finally {
          for (const key of keys) inFlight.delete(key);
        }
      }
    } finally {
      currentFlush = null;
    }
  })();
  return currentFlush;
}

/**
 * Force any pending settings writes to the DB now and await completion.
 * Callers that must read a just-written setting back server-side (e.g.
 * refreshing the model list right after editing a provider URL) await this so
 * the 400ms-debounced flush can't leave the DB holding the pre-edit value.
 */
export async function flushSettings(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  await flush();
}

function forgetUnsaved() {
  pending = new Set();
  inFlight.clear();
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
}

function record(key: string) {
  if (hydrating || !isMigratedSettingKey(key) || !isCacheLoaded()) return;
  if (unstored.has(key)) return;
  pending.add(key);
  scheduleFlush();
}

/**
 * Wrap localStorage mutators once so every write to a migrated key — whether
 * through the reactive hooks or a direct `localStorage.setItem` call — is
 * persisted to the DB. Non-migrated keys pass through untouched.
 *
 * We patch `Storage.prototype`, NOT the `localStorage` instance. `localStorage`
 * is an exotic Storage object: assigning `localStorage.setItem = fn` does not
 * shadow the prototype method (it's silently dropped), so the instance method
 * keeps resolving to the native implementation and no write is ever intercepted.
 * Patching the prototype is what `localStorage.setItem(...)` actually invokes.
 *
 * `localStorage` and `sessionStorage` share `Storage.prototype`, so the wrappers
 * also fire for `sessionStorage` writes. We guard on `this === localStorage` so
 * a (current or future) `sessionStorage` write of a migrated-key name can never
 * be persisted to the DB — only the real localStorage cache syncs.
 */
export function installSettingsPersistence() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  try {
    const proto = Object.getPrototypeOf(window.localStorage) as Storage;
    const origSetItem = proto.setItem;
    const origRemoveItem = proto.removeItem;

    proto.setItem = function (key: string, value: string) {
      if (this !== window.localStorage) {
        origSetItem.call(this, key, value);
        return;
      }
      try {
        origSetItem.call(this, key, value);
      } catch {
        // Storage is full: give up the rendered widgets, which can be rebuilt.
        origRemoveItem.call(this, DASHBOARD_STORAGE_KEYS.CACHE);
        pending.delete(DASHBOARD_STORAGE_KEYS.CACHE);
        if (key === DASHBOARD_STORAGE_KEYS.CACHE) return;
        origSetItem.call(this, key, value);
      }
      record(key);
    };
    proto.removeItem = function (key: string) {
      origRemoveItem.call(this, key);
      if (this === window.localStorage) record(key);
    };
  } catch {
    // If the environment forbids patching Storage, persistence is best-effort.
    installed = false;
    return;
  }

  // Best-effort flush of anything still pending when the page is hidden/unloaded.
  window.addEventListener('pagehide', flushOnExit);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnExit();
    else void resyncSettingsFromDb();
  });
  // Re-pull from the DB when the tab regains focus so changes made on another
  // device land here (the once-per-load hydration can't do this on its own).
  window.addEventListener('focus', () => void resyncSettingsFromDb());
  // A null key means another tab signed out and cleared the cache. The fetch
  // below is held until this tab is signed in again.
  window.addEventListener('storage', (event) => {
    if (event.key === null) void rehydrateSettings();
  });
}

function flushOnExit() {
  if (!isCacheLoaded()) return;
  // Union pending with keys whose normal (non-keepalive) PATCH may still be in
  // flight — the browser can abort that request on unload, so re-send with
  // keepalive. The upsert is idempotent, so a duplicate send is harmless.
  const queue = pending;
  const keys = [...new Set([...queue, ...inFlight])];
  if (keys.length === 0) return;
  queue.clear();
  const requeue = () => {
    for (const key of keys) queue.add(key);
  };
  try {
    void fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPatch(keys)),
      keepalive: true,
    }).then((res) => {
      if (!res.ok) requeue();
    }, requeue);
  } catch {
    requeue();
  }
}

/**
 * Apply a DB settings map onto the localStorage cache, making the cache match
 * the (authoritative) server for migrated keys. `hydrating` is held true across
 * the batch so the wrapped mutators don't echo these writes back to the server.
 *
 * - Keys present in `server` are upserted.
 * - With `removeAbsent`, migrated keys NOT in `server` are deleted locally, so a
 *   value cleared on another device (its DB row deleted, hence absent here)
 *   propagates instead of lingering. The server map is the full settings table,
 *   so absence is authoritative — except on a fresh DB (no migrated rows), where
 *   the caller backfills local→server instead of calling this.
 * - Keys with an unflushed local write (pending/in-flight) are always left
 *   alone so a sync can't clobber or delete a change just made on this device.
 *
 * Returns whether anything changed.
 */
function applyServerValues(
  server: Record<string, string>,
  {
    skipPending = false,
    removeAbsent = false,
  }: { skipPending?: boolean; removeAbsent?: boolean } = {},
): boolean {
  const isProtected = (key: string) =>
    skipPending && (pending.has(key) || inFlight.has(key));

  const entries: [string, string | null][] = [];
  for (const key of Object.keys(server)) {
    if (isMigratedSettingKey(key) && !isProtected(key)) {
      entries.push([key, server[key]]);
    }
  }
  if (removeAbsent) {
    for (const key of MIGRATED_SETTING_KEYS) {
      if (key in server || isProtected(key)) continue;
      if (readRaw(key) !== null) entries.push([key, null]);
    }
  }

  unstored.clear();
  if (entries.length === 0) return false;
  hydrating = true;
  try {
    writeLocalStorageBatch(entries);
  } finally {
    hydrating = false;
  }
  for (const [key, value] of entries) {
    if (readRaw(key) !== value) unstored.add(key);
  }
  return true;
}

/**
 * Load settings from the DB into the localStorage cache on startup. On a fresh
 * database (no rows) this instead backfills the current local values up to the
 * server — the one-time client→server migration. After hydration the server is
 * authoritative and overwrites local values for the keys it returns.
 */
export function hydrateSettingsFromDb(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (hydration) return hydration;
  // Settles after the watchdog at the latest: if the fetch hangs (server
  // reachable but unresponsive), hydration-gated consumers would otherwise wait
  // forever. The load still applies if it arrives later.
  const run = new Promise<void>((resolve) => {
    const watchdog = setTimeout(resolve, HYDRATION_WATCHDOG_MS);
    void hydrate().finally(() => {
      clearTimeout(watchdog);
      resolve();
    });
  }).then(() => {
    if (hydration === run) hydration = null;
    // On every exit path (including offline), so hydration-gated consumers
    // unblock and never permanently withhold writes.
    markHydrated();
  });
  hydration = run;
  return run;
}

/** Fill the cache again after it was wiped. */
export function rehydrateSettings(): Promise<void> {
  forgetUnsaved();
  hydration = null;
  return hydrateSettingsFromDb();
}

async function hydrate() {
  const run = ++latestHydration;
  let server: Record<string, string>;
  try {
    server = await fetchSettings();
  } catch {
    // Offline / server error: keep using the local cache as-is. The migration
    // marker is untouched, so the next load or re-sync retries.
    return;
  }
  // A slow load must not put old values over those of a later one.
  if (run !== latestHydration) return;

  if (isMigrationComplete()) {
    // Steady state: this browser has already reconciled with the DB, so the
    // server is authoritative and deletions made elsewhere propagate.
    if (applyServerValues(server, { skipPending: true, removeAbsent: true })) {
      emitSynced();
    }
    return;
  }

  // First reconciliation for THIS browser. The DB may already hold settings —
  // seeded from config.toml on the server, or written by another device — but
  // it does NOT necessarily reflect this browser's localStorage-only values
  // (chat model, presets, personalization, TTS, dashboard, …). Merge instead
  // of letting the server win outright: apply the server's values WITHOUT
  // removeAbsent (so nothing local is deleted), then back up any migrated key
  // the server is missing. Server values win for keys it has, matching the
  // pre-migration runtime behavior where config.toml was authoritative.
  const applied = applyServerValues(server, {
    skipPending: true,
    removeAbsent: false,
  });

  // Saves are allowed from here on, so views holding older values must re-read
  // now rather than after the upload below.
  markCache('loaded');
  if (applied) emitSynced();

  // Only send non-null values — backfill must NEVER delete. A null for a
  // locally-unset key could otherwise wipe a row another device wrote during
  // the migration window.
  const patch: SettingsPatch = {};
  for (const key of MIGRATED_SETTING_KEYS) {
    if (key in server) continue; // already applied from the server above
    const value = readRaw(key);
    if (value !== null) patch[key] = value; // local-only → preserve it
  }

  if (Object.keys(patch).length > 0) {
    try {
      await patchSettings(patch);
    } catch {
      // Couldn't upload this browser's local-only values. The marker stays at
      // 'loaded', so the next load or resync retries BEFORE the server is ever
      // allowed to delete keys it doesn't have.
      return;
    }
  }

  // Wiped during the upload: this cache is empty again.
  if (run !== latestHydration || !isCacheLoaded()) return;

  // Reconciliation succeeded: the DB now reflects this browser's settings, so
  // future loads/resyncs may treat the server as authoritative.
  markCache('true');
}

// Re-sync state: a throttle so a burst of focus/visibility events does at most
// one fetch, and a single-flight guard.
let lastResync = 0;
let resyncInFlight = false;
const RESYNC_MIN_INTERVAL_MS = 2_000;

/**
 * Re-pull the DB settings into the local cache after initial hydration, so a
 * long-lived tab picks up changes another device made. Throttled and
 * single-flight; a no-op until the first hydration has completed. Skips keys
 * with an unflushed local write so it never clobbers a pending local change.
 */
export async function resyncSettingsFromDb() {
  if (typeof window === 'undefined' || !settingsHydrated || resyncInFlight) {
    return;
  }
  const now = Date.now();
  if (now - lastResync < RESYNC_MIN_INTERVAL_MS) return;
  // Until this browser has reconciled its local-only settings up to the DB, a
  // removeAbsent resync could delete keys the server doesn't have yet. Retry the
  // reconciliation instead.
  if (!isMigrationComplete()) {
    lastResync = now;
    return hydrateSettingsFromDb();
  }
  resyncInFlight = true;
  const latest = latestHydration;
  try {
    let server: Record<string, string>;
    try {
      server = await fetchSettings();
    } catch {
      return; // Offline / transient error: keep the local cache as-is.
    }
    // Wiped, and perhaps loaded again, since the request went out.
    if (!isMigrationComplete() || latest !== latestHydration) return;
    lastResync = Date.now();
    if (applyServerValues(server, { skipPending: true, removeAbsent: true })) {
      emitSynced();
    }
  } finally {
    resyncInFlight = false;
  }
}
