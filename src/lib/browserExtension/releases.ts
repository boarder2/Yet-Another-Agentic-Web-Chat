import fs from 'fs';
import path from 'path';
import { EXTENSION_RELEASES_DIR } from '@/lib/dataDir';

// A release signed into DATA_DIR (`npm run ext:release`) wins over the
// CI-signed one the Docker image bundles.
const RELEASE_DIRS = [
  EXTENSION_RELEASES_DIR,
  path.join(process.cwd(), 'browser-extension'),
];

const XPI_NAME = /^yaawc-(\d+(?:\.\d+){0,3})\.xpi$/;

export const isReleaseXpi = (name: string) => XPI_NAME.test(name);

const compareVersions = (a: string, b: string) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
};

export function newestReleaseVersion(names: string[]): string | null {
  const versions = names.flatMap((name) => XPI_NAME.exec(name)?.[1] ?? []);
  return versions.sort(compareVersions).at(-1) ?? null;
}

export async function latestReleaseVersion(): Promise<string | null> {
  const listings = await Promise.all(
    RELEASE_DIRS.map((dir) => fs.promises.readdir(dir).catch(() => [])),
  );
  return newestReleaseVersion(listings.flat());
}

export async function readReleaseFile(name: string) {
  for (const dir of RELEASE_DIRS) {
    const body = await fs.promises
      .readFile(path.join(dir, name))
      .catch(() => null);
    if (body) return body;
  }
  return null;
}
