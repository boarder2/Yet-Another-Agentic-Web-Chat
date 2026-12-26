import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { INSECURE_HOST, PASSPHRASE } from './e2e/utils/auth';

const TEST_DATA_DIR = path.resolve('./e2e/.test-data');
// Minimal, committed config so the suite never reads the developer's real
// config.toml (whose provider URLs would otherwise seed into the test DB).
const TEST_CONFIG = path.resolve('./e2e/config.test.toml');
const PORT = process.env.PORT ?? '5050';
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`;

// Second, dedicated server with NO ENCRYPTION_PASSPHRASE — the only way to
// exercise the "encryption not configured" blocking gate end-to-end. Separate
// port + DATA_DIR so it runs alongside the main server without conflict.
const UNCONFIGURED_PORT = String(Number(PORT) + 1);
const UNCONFIGURED_BASE_URL = `http://localhost:${UNCONFIGURED_PORT}`;
const UNCONFIGURED_DATA_DIR = path.resolve('./e2e/.test-data-unconfigured');

// Third server for the `auth` project: a password is instance-wide, so setting
// one on the main server would lock every other spec out.
const AUTH_PORT = String(Number(PORT) + 2);
const AUTH_BASE_URL = `http://localhost:${AUTH_PORT}`;
const AUTH_DATA_DIR = path.resolve('./e2e/.test-data-auth');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // No CI worker pin: the `serial` project's `dependencies` (below) is what
  // keeps its specs off the same clock as everything else, so the worker count
  // is free to be Playwright's core-scaled default on whatever runner this is.
  workers: undefined,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    testIdAttribute: 'data-testid',
  },
  expect: {
    timeout: 5_000,
  },
  webServer: [
    {
      command: `rm -rf ${TEST_DATA_DIR} && mkdir -p ${TEST_DATA_DIR} && npx drizzle-kit push && node e2e/seed-settings.mjs && node e2e/seed-legacy-message.mjs && node .next/standalone/server.js`,
      env: {
        DATA_DIR: TEST_DATA_DIR,
        YAAWC_TEST_MODE: 'true',
        // Configure a fixed public origin (distinct from the bind port) so the
        // opensearch origin-detection specs are deterministic regardless of the
        // local config.toml.
        BASE_URL: 'http://localhost:3000',
        // Required for credential encryption (src/lib/encryption.ts). Supplied
        // via env rather than the shared config.toml so tests never depend on —
        // or need to seed — a real passphrase.
        ENCRYPTION_PASSPHRASE: PASSPHRASE,
        // Bind all interfaces so the readiness check on localhost connects even
        // when the container's HOSTNAME resolves to a non-loopback address.
        HOSTNAME: '0.0.0.0',
        PORT,
        CONFIG_PATH: TEST_CONFIG,
      },
      url: BASE_URL,
      // Never reuse an already-running server: a dev server points at the real
      // data/db.sqlite, and the seed helpers write to whatever DB the reused
      // server uses. Always boot our own fresh, DATA_DIR-isolated test server.
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      // No settings seed — this server only needs to boot far enough for the
      // `encryption-gate` project to confirm the app blocks itself.
      command: `rm -rf ${UNCONFIGURED_DATA_DIR} && mkdir -p ${UNCONFIGURED_DATA_DIR} && npx drizzle-kit push && node .next/standalone/server.js`,
      env: {
        DATA_DIR: UNCONFIGURED_DATA_DIR,
        YAAWC_TEST_MODE: 'true',
        BASE_URL: 'http://localhost:3000',
        HOSTNAME: '0.0.0.0',
        PORT: UNCONFIGURED_PORT,
        CONFIG_PATH: TEST_CONFIG,
        // Explicit empty passphrase forces the "not configured" state, so the
        // gate is exercised regardless of any passphrase in the local config.toml.
        ENCRYPTION_PASSPHRASE: '',
      },
      url: UNCONFIGURED_BASE_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `rm -rf ${AUTH_DATA_DIR} && mkdir -p ${AUTH_DATA_DIR} && npx drizzle-kit push && node e2e/seed-settings.mjs && node .next/standalone/server.js`,
      env: {
        DATA_DIR: AUTH_DATA_DIR,
        YAAWC_TEST_MODE: 'true',
        BASE_URL: 'http://localhost:3000',
        ENCRYPTION_PASSPHRASE: PASSPHRASE,
        HOSTNAME: '0.0.0.0',
        PORT: AUTH_PORT,
        CONFIG_PATH: TEST_CONFIG,
      },
      url: AUTH_BASE_URL,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
  projects: [
    {
      name: 'smoke',
      testDir: 'e2e/smoke',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'api',
      testDir: 'e2e/api',
    },
    {
      name: 'chromium',
      testDir: 'e2e/tests',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // Specs that mutate instance-wide, DB-synced settings (composer
      // model/panel selection, dashboard widgets, memory toggles, ...) and
      // can't tolerate a concurrently-running spec observing dirty state.
      // A single worker with fullyParallel off makes that obvious from the
      // project alone, so specs don't need their own cross-worker mutex.
      // `dependencies` is what keeps that promise once the run itself is
      // parallel: a project-level worker cap does not stop *other* projects
      // from running concurrently, so without this the settings these specs
      // mutate would be read dirty by a `chromium` spec on another worker.
      name: 'serial',
      testDir: 'e2e/serial',
      fullyParallel: false,
      workers: 1,
      dependencies: ['smoke', 'api', 'chromium', 'encryption-gate'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      // Runs against the second, ENCRYPTION_PASSPHRASE-less webServer to
      // exercise the "not configured" blocking gate — the main server always
      // has a passphrase set, so this state can't be reached there.
      name: 'encryption-gate',
      testDir: 'e2e/encryption-gate',
      use: { ...devices['Desktop Chrome'], baseURL: UNCONFIGURED_BASE_URL },
    },
    {
      // Every spec sets the one password of the third webServer, so they take
      // turns. Nothing else uses that server: no other project has to wait.
      name: 'auth',
      testDir: 'e2e/auth',
      fullyParallel: false,
      workers: 1,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: AUTH_BASE_URL,
        launchOptions: {
          // A plain-HTTP host that, unlike localhost, browsers do not trust
          // with Secure cookies. It exists only in this browser.
          args: [`--host-resolver-rules=MAP ${INSECURE_HOST} 127.0.0.1`],
          env: { ...process.env, no_proxy: INSECURE_HOST },
        },
      },
    },
  ],
});
