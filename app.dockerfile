# CI overrides this stage with the signed browser extension
# (`--build-context extension=<dir>`); other builds ship without one.
FROM scratch AS extension

FROM node:24-slim AS builder

WORKDIR /home/yaawc

RUN apt-get update && \
    apt-get install -y python3 make g++ && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package.json package-lock.json ./
RUN npm ci --fetch-timeout=600000
ENV NEXT_TELEMETRY_DISABLED=1

COPY tsconfig.json next.config.mjs postcss.config.js drizzle.config.ts tailwind.config.ts eslint.config.mjs ./
COPY drizzle ./drizzle
COPY docs/capabilities ./docs/capabilities
COPY src ./src
COPY public ./public

RUN mkdir -p /home/yaawc/data
# Fail the build on lint or type errors so the image build is the single CI gate.
RUN npm run lint && npx tsc --noEmit
# The runtime stage needs nothing: NEXT_PUBLIC_* is inlined by `next build`.
# Declared last so a changing SHA does not also bust `npm ci`, lint, and tsc.
ARG NEXT_PUBLIC_BUILD_SHA
ENV NEXT_PUBLIC_BUILD_SHA=$NEXT_PUBLIC_BUILD_SHA
# Build against a throwaway database so the image's data/ ships without one.
ENV DATA_DIR=/tmp/build-data
RUN npm run build

RUN npx --yes @vercel/ncc build ./src/lib/db/migrate.ts -o migrator

FROM node:24-slim

ENV NEXT_TELEMETRY_DISABLED=1

WORKDIR /home/yaawc

COPY --from=builder /home/yaawc/public ./public
COPY --from=builder /home/yaawc/.next/static ./public/_next/static

COPY --from=builder /home/yaawc/.next/standalone ./
# Next.js standalone tracing copies playwright-core's JS but misses data files
# like browsers.json (loaded via a runtime path read, not require()), which
# crashes startup. Overlay the complete packages from the builder.
COPY --from=builder /home/yaawc/node_modules/playwright ./node_modules/playwright
COPY --from=builder /home/yaawc/node_modules/playwright-core ./node_modules/playwright-core
COPY --from=builder /home/yaawc/data ./data
COPY drizzle ./drizzle
COPY --from=builder /home/yaawc/migrator/prebuilds ./prebuilds
COPY --from=builder /home/yaawc/migrator/index.js ./migrate.js

COPY --from=extension / ./browser-extension/
COPY entrypoint.sh ./entrypoint.sh

# Plain-JS TTS worker (src/lib/tts/ttsWorker.js). It is forked at runtime via a
# path string, so Next's standalone tracing doesn't see it — copy it explicitly,
# preserving the cwd-relative path the parent resolves (src/lib/tts/ttsWorker.js).
COPY src/lib/tts/ttsWorker.js ./src/lib/tts/ttsWorker.js

# Both transformers copies cache models inside their own package, and kokoro-js
# does not expose the setting. Point them at one directory a volume can cover.
RUN mkdir model-cache && \
    for pkg in node_modules/@huggingface/transformers node_modules/kokoro-js/node_modules/@huggingface/transformers; do \
      ln -s /home/yaawc/model-cache "$pkg/.cache" || exit 1; \
    done && \
    chown -R node:node /home/yaawc && \
    chmod +x /home/yaawc/entrypoint.sh && \
    node node_modules/playwright/cli.js install-deps chromium && \
    apt-get update && \
    apt-get install -y procps util-linux && \
    apt-get clean && rm -rf /var/lib/apt/lists/* && \
    rm -rf ~/.npm

# Configure the container to run in an unprivileged mode
USER node

ENV PORT=5005
EXPOSE 5005

# Next.js standalone tracing copies onnxruntime-node's *_binding.node but not the
# libonnxruntime.so.1 it dlopens at runtime (loaded via path, not require()), so we
# overlay the full bin/ dir to co-locate the shared lib. A package.json "overrides"
# pin forces a single onnxruntime-node version across both embeddings and kokoro-js's
# transformers, so there is exactly one bin/ (and one libonnxruntime.so.1 SONAME) —
# this avoids the same-SONAME collision that broke in-process TTS synthesis.
COPY --from=builder /home/yaawc/node_modules/onnxruntime-node/bin /home/yaawc/node_modules/onnxruntime-node/bin
# kokoro-js reads its voice packs from voices/*.bin via fs.readFile(path.resolve(
# __dirname, '../voices/...')) — a runtime path read, not a require() — so nft skips
# the voices/ data dir. Overlay it (the .bin files ship in the package, they are not
# downloaded server-side; only the ONNX model is fetched at runtime).
COPY --from=builder /home/yaawc/node_modules/kokoro-js/voices /home/yaawc/node_modules/kokoro-js/voices

# Install the browser via the app's BUNDLED Playwright (node_modules/playwright)
# rather than a global or `npx -y` copy. npx/global may resolve to a newer
# Playwright that downloads a different chromium revision than the bundled
# playwright-core resolves at runtime, leaving the expected revision missing
# (e.g. runtime looks for chromium_headless_shell-1223 but a newer rev is on disk).
# Driving the install from the same package guarantees the revisions match.
RUN node node_modules/playwright/cli.js install chromium --only-shell && \
    rm -rf ~/.npm

CMD ["./entrypoint.sh"]
