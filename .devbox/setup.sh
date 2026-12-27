#!/usr/bin/env bash
# Runs once inside a new devbox sandbox.
set -euo pipefail

# Persisted so later installs in the sandbox skip the CUDA download too.
echo 'export ONNXRUNTIME_NODE_INSTALL_CUDA=skip' >> /etc/sandbox-persistent.sh
. /etc/sandbox-persistent.sh
npm ci --fetch-timeout=600000 --no-fund --no-audit
npx playwright install chromium

# Keep the app's settings and data on the volume that outlives the sandbox. The
# passphrase is the sandbox's own; the real config.toml is never copied.
keep=~/.persist/yaawc
mkdir -p "$keep"/{uploads,workspace-files}
[ -f "$keep/config.toml" ] ||
  sed "s/^ENCRYPTION_PASSPHRASE = .*/ENCRYPTION_PASSPHRASE = \"$(openssl rand -hex 32)\"/" sample.config.toml > "$keep/config.toml"
touch "$keep/db.sqlite"
[ -e config.toml ] || ln -s "$keep/config.toml" config.toml
for f in db.sqlite uploads workspace-files; do
  [ -e "data/$f" ] || ln -s "$keep/$f" "data/$f"
done
npm run db:push
