// Signs extension/dist on addons.mozilla.org's unlisted channel and writes the
// .xpi and the update manifest Firefox polls into DATA_DIR/browser-extension.
// They are served from YAAWC_URL, or from EXTENSION_RELEASES_URL where CI
// publishes them. Run through `npm run ext:release`, which builds dist first.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const {
  DATA_DIR,
  YAAWC_URL,
  YAAWC_EXTENSION_ID,
  YAAWC_EXTENSION_NAME,
  EXTENSION_RELEASES_URL = YAAWC_URL &&
    `${YAAWC_URL.replace(/\/+$/, '')}/api/browser-extension/releases`,
} = process.env;

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (
  !DATA_DIR ||
  !EXTENSION_RELEASES_URL ||
  !process.env.WEB_EXT_API_KEY ||
  !process.env.WEB_EXT_API_SECRET
) {
  fail(
    'Set DATA_DIR, YAAWC_URL, WEB_EXT_API_KEY and WEB_EXT_API_SECRET (see extension/CLAUDE.md).',
  );
}
if (new URL(EXTENSION_RELEASES_URL).protocol !== 'https:') {
  fail('YAAWC_URL must be https: Firefox only checks for updates over HTTPS.');
}

const releasesUrl = EXTENSION_RELEASES_URL.replace(/\/+$/, '');
const releasesDir = path.join(DATA_DIR, 'browser-extension');
const manifestPath = 'extension/dist/manifest.json';

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const { version } = manifest;
const gecko = manifest.browser_specific_settings.gecko;
// An add-on ID belongs to the AMO account that first signs it; a distinct ID
// and name let a second channel install beside the first.
gecko.id = YAAWC_EXTENSION_ID || gecko.id;
manifest.name = YAAWC_EXTENSION_NAME || manifest.name;
gecko.update_url = `${releasesUrl}/updates.json`;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

const xpiName = `yaawc-${version}.xpi`;
const xpiPath = path.join(releasesDir, xpiName);
if (fs.existsSync(xpiPath)) {
  fail(
    `${xpiName} is already published; bump version in extension/manifest.json.`,
  );
}

const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yaawc-ext-'));
execFileSync(
  'npx',
  [
    '--no-install',
    'web-ext',
    'sign',
    '--channel=unlisted',
    '--source-dir=extension/dist',
    `--artifacts-dir=${artifactsDir}`,
  ],
  { stdio: 'inherit' },
);
const signed = fs.readdirSync(artifactsDir).find((f) => f.endsWith('.xpi'));
if (!signed) fail('web-ext sign produced no .xpi.');

fs.mkdirSync(releasesDir, { recursive: true });
fs.copyFileSync(path.join(artifactsDir, signed), xpiPath);
const hash = createHash('sha256')
  .update(fs.readFileSync(xpiPath))
  .digest('hex');
const updates = {
  addons: {
    [gecko.id]: {
      updates: [
        {
          version,
          update_link: `${releasesUrl}/${xpiName}`,
          update_hash: `sha256:${hash}`,
        },
      ],
    },
  },
};
fs.writeFileSync(
  path.join(releasesDir, 'updates.json'),
  `${JSON.stringify(updates, null, 2)}\n`,
);
fs.rmSync(artifactsDir, { recursive: true });

console.log(
  `Published ${xpiName}. Install it by opening ${releasesUrl}/${xpiName} in Firefox.`,
);
