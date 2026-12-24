import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

// Before/after screenshots for review, not a test gate. See e2e/evidence/README.md.
const RUN = process.env.EVIDENCE_RUN ?? '';
if (!/^[\w-]+$/.test(RUN)) {
  throw new Error(
    'Name the run: EVIDENCE_RUN=before npm run evidence -- <scenario>',
  );
}

const ROOT = path.join(os.tmpdir(), 'yaawc-visual-evidence');
const OUT = path.join(ROOT, RUN);
const DATA_DIR = path.join(ROOT, '.data');
const PORT = '5070';
const BASE_URL = `http://localhost:${PORT}`;

// Read in the test process by capture.ts and the e2e seed helpers.
Object.assign(process.env, {
  EVIDENCE_OUT: OUT,
  E2E_DATA_DIR: DATA_DIR,
  PLAYWRIGHT_BASE_URL: BASE_URL,
});

export default defineConfig({
  testDir: './e2e/evidence',
  outputDir: path.join(ROOT, '.results'),
  // One at a time: a run in one scenario shows up in another's sidebar.
  workers: 1,
  timeout: 90_000,
  // First hit on a route waits for the dev server to compile it.
  expect: { timeout: 20_000 },
  reporter: 'list',
  use: { baseURL: BASE_URL, viewport: { width: 1440, height: 900 } },
  // The project name is the theme.
  projects: [{ name: 'light' }, { name: 'dark' }],
  webServer: {
    // Clearing OUT keeps a failed run from passing off older screenshots.
    command: `rm -rf "${DATA_DIR}" "${OUT}" && mkdir -p "${DATA_DIR}" && npx drizzle-kit push && node e2e/seed-settings.mjs && npx next dev --turbopack -p ${PORT}`,
    env: {
      DATA_DIR,
      YAAWC_TEST_MODE: 'true',
      BASE_URL,
      ENCRYPTION_PASSPHRASE: 'e2e-test-passphrase-not-a-secret',
      CONFIG_PATH: path.resolve('./e2e/config.test.toml'),
    },
    url: `${BASE_URL}/api/config`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
