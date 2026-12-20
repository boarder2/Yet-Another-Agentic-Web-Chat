# Dev Container

A single-container VS Code Dev Container (image built from `Dockerfile`). SearXNG is not run locally; the container points at `https://searxng.int.bit-shift.com` unless you export `SEARXNG_API_HOST` (and optionally `SEARXNG_API_SCHEME`) on the host before opening the container — e.g. `SEARXNG_API_SCHEME=http SEARXNG_API_HOST=localhost:4000`.

## How to use

1. Install **Docker Desktop**.
2. In VS Code, run **Dev Containers: Reopen in Container** (a local clone) or **Dev Containers: Clone Repository in Container Volume** (no host clone). Both work.
3. Once the container is ready: `npm run dev` → http://localhost:5005

Without VS Code: `devcontainer up --workspace-folder .` (the `@devcontainers/cli`), then shell in with `docker exec -it -u node <container> zsh`; `devcontainer up` labels the container `devcontainer.local_folder=<repo path>`. On macOS, `localhost:5005` needs Docker Desktop's **Enable host networking** (Settings → Resources → Network), since the container runs with `--network=host`.

## Notes

- The workspace lives at `/workspaces/YAAWC` — bind-mounted from the host, or from the clone volume in volume mode.
- SQLite + uploads + deep research artifacts persist in the `yaawc-data`, `yaawc-uploads`, and `yaawc-deep-research` volumes (not written into your git workspace).
- Claude Code (`~/.claude`, `~/.claude.json`), GitHub CLI credentials/config, herdr, herdr-core (`hc`), pi (`~/.pi`), and Zsh history persist in `yaawc-user-state`.
- Zsh is the `node` user's login shell. Herdr.app drives the container through herdr-core (`hc`), which resolves its own shell (`$SHELL`, falling back to `/bin/sh`), so it is pinned to zsh in `~/.config/herdr-core/config.toml`; changing it needs `hc server restart`, which ends live terminals. `hc serve` strips `containerEnv` from its terminals, so `/etc/zsh/zshenv` re-exports it from pid 1 when `HC_TERMINAL_ID` is set.
- `~/.config/herdr-app/AGENTS.md` is written by the desktop app, so it only exists on the host. In-container agents get `hc`'s release-matched skill instead: `postStartCommand` runs `.devcontainer/install-agent-skills.sh`, which writes `~/.agents/skills/herdr-core/SKILL.md` (Pi) and `~/.claude/skills/herdr-core/SKILL.md` (Claude Code).
- `postCreateCommand` runs Plannotator's full installer, so the binary and its agent skills (in `yaawc-user-state`) are refreshed together on every container creation.
- `config.toml` is read from the workspace root (it is gitignored).
- `node_modules` lives in the `yaawc-node-modules` volume, so the container's Linux install never touches the host checkout's.
- Git over SSH uses the host's SSH agent via Docker Desktop's `/run/host-services/ssh-auth.sock`, which forwards macOS's launchd agent — not one started by a shell plugin. Load your key into it on the host: `ssh-add --apple-use-keychain ~/.ssh/id_rsa`.
- `LANGSMITH_*` and `CCALT_*` are read from the host environment when the container is created; recreate it to pick up changes.
