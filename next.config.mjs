import { execSync } from 'node:child_process';

const allowedDevOrigins = process.env.YAAWC_ALLOWED_DEV_ORIGINS?.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

// CI passes the SHA; a local build falls back to its git HEAD. Image builds have
// neither a copied git tree nor a git binary, so the chain must never throw.
function buildSha() {
  if (process.env.NEXT_PUBLIC_BUILD_SHA)
    return process.env.NEXT_PUBLIC_BUILD_SHA;
  try {
    return execSync('git rev-parse --short HEAD', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // A worktree nested in another checkout has two lockfiles above it; without
  // these, Next picks the outer one as the root and misplaces standalone output.
  turbopack: { root: import.meta.dirname },
  outputFileTracingRoot: import.meta.dirname,
  images: {
    remotePatterns: [
      {
        hostname: 's2.googleusercontent.com',
      },
    ],
  },
  // kokoro-js reads its voice .bin files relative to its own __dirname; it must
  // stay an external (unbundled) module so that path resolves correctly at runtime.
  // langsmith imports its optional peer `ws`, which bundling fails to resolve.
  serverExternalPackages: [
    'pdf-parse',
    'playwright',
    'dockerode',
    'kokoro-js',
    'langsmith',
  ],
  // Standalone tracing copies playwright's JS but misses data files it reads via a
  // runtime path (e.g. playwright-core/browsers.json), which crashes boot once the
  // scheduler pulls playwright in. Docker overlays the full packages; force the
  // build to include them so a raw `.next/standalone` run (local/CI e2e) works too.
  outputFileTracingIncludes: {
    '**': [
      './node_modules/playwright-core/**/*',
      './node_modules/playwright/**/*',
      './docs/capabilities/**/*.md',
      // pdf-parse → pdfjs-dist loads both by runtime path; PDF text extraction
      // crashes without them.
      './node_modules/pdfjs-dist/node_modules/@napi-rs/canvas*/**/*',
      './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    ],
  },
  // Inlined into the server and client bundles at build time, so the running
  // image needs no env to report its identity in the Settings header.
  env: {
    NEXT_PUBLIC_BUILD_SHA: buildSha(),
    NEXT_PUBLIC_BUILD_DATE: new Date().toISOString().slice(0, 10),
  },
  allowedDevOrigins,
  experimental: {
    // src/proxy.ts makes Next buffer API request bodies and silently truncate
    // them at this size. Finite because refused requests are buffered too.
    proxyClientMaxBodySize: '1gb',
  },
  // Only the browser extension's sidebar (and the app itself) may frame the
  // embed; every other route keeps the browser's default framing behavior.
  async headers() {
    return [
      {
        source: '/embed/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'self' moz-extension:",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
