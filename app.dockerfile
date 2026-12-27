# CI overrides this stage with the signed browser extension
# (`--build-context extension=<dir>`); other builds ship without one.
FROM scratch AS extension

# Same Debian release as the runtime stage: the node binary and native modules
# built here run against its glibc.
FROM node:24-bookworm-slim AS deps

WORKDIR /home/yaawc

RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 make g++ && \
    rm -rf /var/lib/apt/lists/*

ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# onnxruntime-node ships every OS and architecture; keep only this image's.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --fetch-timeout=600000 && \
    cd node_modules/onnxruntime-node/bin/napi-v* && \
    find . -mindepth 2 -maxdepth 2 ! -path "./linux/$(node -p process.arch)" -exec rm -rf {} +

FROM deps AS migrator

COPY tsconfig.json ./
COPY src/lib/dataDir.ts ./src/lib/dataDir.ts
COPY src/lib/db ./src/lib/db
# Types are checked by the builder stage, and most of them are not copied here.
RUN --mount=type=cache,target=/root/.npm \
    npx --yes @vercel/ncc build ./src/lib/db/migrate.ts -o migrator --transpile-only

FROM deps AS builder

COPY tsconfig.json next.config.mjs postcss.config.js drizzle.config.ts tailwind.config.ts eslint.config.mjs ./
COPY src ./src
# Fail the build on lint or type errors so the image build is the single CI gate.
RUN npm run lint && npx tsc --noEmit

COPY drizzle ./drizzle
COPY docs/capabilities ./docs/capabilities
COPY public ./public
# The runtime stage needs nothing: NEXT_PUBLIC_* is inlined by `next build`.
# Declared last so a changing SHA does not also bust `npm ci`, lint, and tsc.
ARG NEXT_PUBLIC_BUILD_SHA
ENV NEXT_PUBLIC_BUILD_SHA=$NEXT_PUBLIC_BUILD_SHA
# Build against a throwaway database so the image's data/ ships without one.
ENV DATA_DIR=/tmp/build-data
# Split the standalone output so node_modules is its own layer, reused while
# dependencies are unchanged. Dropped from it: packages the runtime stage copies
# whole, and sources that tracing sweeps in but nothing reads.
RUN npm run build && \
    mv .next/standalone /app && \
    mv /app/node_modules /app_modules && \
    rm -rf /app_modules/playwright /app_modules/playwright-core \
      /app_modules/onnxruntime-node/bin /app_modules/kokoro-js/voices && \
    find /app/src -name '*.ts' -delete -o -name '*.tsx' -delete && \
    rm -f /app/tsconfig.tsbuildinfo /app/package-lock.json

# Plain Debian plus the node binary: the node image's npm, yarn, and headers are
# unused at runtime. Layers run from least to most frequently changed.
FROM debian:bookworm-slim

ENV NEXT_TELEMETRY_DISABLED=1 PORT=5005

WORKDIR /home/yaawc

# The libraries chrome-headless-shell links against, not `playwright
# install-deps`: that adds xvfb (and with it Mesa and LLVM) and CJK/emoji fonts,
# while the app only reads page text. The launch check below catches a Playwright
# upgrade that needs more. libstdc++6 is for node, procps for `ps`.
RUN groupadd --gid 1000 node && \
    useradd --uid 1000 --gid node --shell /bin/bash --create-home node && \
    mkdir data model-cache && chown -R node:node /home/yaawc && \
    apt-get update && \
    apt-get install -y --no-install-recommends \
      fonts-liberation libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 \
      libdbus-1-3 libexpat1 libfontconfig1 libgbm1 libglib2.0-0 libnspr4 libnss3 \
      libstdc++6 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
      libxkbcommon0 libxrandr2 procps util-linux && \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin /var/log/apt /var/log/dpkg.log

COPY --from=deps /usr/local/bin/node /usr/local/bin/node

# Configure the container to run in an unprivileged mode
USER node

# Next.js standalone tracing copies playwright-core's JS but misses data files
# like browsers.json (loaded via a runtime path read, not require()), which
# crashes startup. Copy the complete packages.
COPY --chown=node:node --from=deps /home/yaawc/node_modules/playwright ./node_modules/playwright
COPY --chown=node:node --from=deps /home/yaawc/node_modules/playwright-core ./node_modules/playwright-core

# Install the browser via the app's BUNDLED Playwright (node_modules/playwright)
# rather than a global or `npx -y` copy, which may resolve to a newer Playwright
# that downloads a different chromium revision than the bundled playwright-core
# resolves at runtime. ffmpeg (video recording) and the UI locales are unused.
RUN node node_modules/playwright/cli.js install chromium --only-shell && \
    rm -rf ~/.cache/ms-playwright/ffmpeg-* && \
    find ~/.cache/ms-playwright -path '*/locales/*' ! -name 'en-US.pak*' -delete && \
    node -e "require('playwright').chromium.launch().then((b) => b.close())"

# Next.js standalone tracing copies onnxruntime-node's *_binding.node but not the
# libonnxruntime.so.1 it dlopens at runtime (loaded via path, not require()), so we
# copy the full bin/ dir to co-locate the shared lib. A package.json "overrides"
# pin forces a single onnxruntime-node version across both embeddings and kokoro-js's
# transformers, so there is exactly one bin/ (and one libonnxruntime.so.1 SONAME) —
# this avoids the same-SONAME collision that broke in-process TTS synthesis.
COPY --chown=node:node --from=deps /home/yaawc/node_modules/onnxruntime-node/bin ./node_modules/onnxruntime-node/bin
# kokoro-js reads its voice packs from voices/*.bin via fs.readFile(path.resolve(
# __dirname, '../voices/...')) — a runtime path read, not a require() — so nft skips
# the voices/ data dir. Copy it (the .bin files ship in the package, they are not
# downloaded server-side; only the ONNX model is fetched at runtime).
COPY --chown=node:node --from=deps /home/yaawc/node_modules/kokoro-js/voices ./node_modules/kokoro-js/voices

COPY --chown=node:node --from=builder /app_modules ./node_modules
# Both transformers copies cache models inside their own package, and kokoro-js
# does not expose the setting. Point them at one directory a volume can cover.
RUN for pkg in node_modules/@huggingface/transformers node_modules/kokoro-js/node_modules/@huggingface/transformers; do \
      ln -s /home/yaawc/model-cache "$pkg/.cache" || exit 1; \
    done
COPY --chown=node:node --from=migrator /home/yaawc/migrator/prebuilds ./prebuilds
COPY --chown=node:node --from=migrator /home/yaawc/migrator/index.js ./migrate.js
COPY --chown=node:node drizzle ./drizzle
COPY --chown=node:node --chmod=755 entrypoint.sh ./entrypoint.sh
COPY --chown=node:node --from=extension / ./browser-extension/
COPY --chown=node:node public ./public
# Plain-JS TTS worker (src/lib/tts/ttsWorker.js). It is forked at runtime via a
# path string, so Next's standalone tracing doesn't see it — copy it explicitly,
# preserving the cwd-relative path the parent resolves (src/lib/tts/ttsWorker.js).
COPY --chown=node:node src/lib/tts/ttsWorker.js ./src/lib/tts/ttsWorker.js
COPY --chown=node:node --from=builder /app ./

EXPOSE 5005

CMD ["./entrypoint.sh"]
