---
name: yaawc-dev-smoke
description: Start, build, or manually smoke-test YAAWC; use playwright-cli for browser commands and yaawc-testing for regressions.
---

YAAWC is a Next.js App Router app: start `npm run dev`, then drive Chromium with `playwright-cli`. The harness `.agents/skills/yaawc-dev-smoke/smoke.sh` wraps the whole loop. Paths are relative to repo root.

**Observe with `snapshot` (DOM/a11y tree as text — diffable, greppable), not screenshots.** Screenshots are opt-in (`SHOT=1`), only worth it for visual bugs (layout, image-heavy widgets).

This skill drives a live dev server for manual/exploratory checks — LLM-backed features need a real provider key. Use the lowest practical test level for automated regression coverage: when coverage needs browser, full-application, or mocked-provider wiring (including chat/agent behavior), use the Playwright e2e suite (`npm run test:e2e`, see `e2e/CLAUDE.md`); otherwise prefer fast unit tests per `AGENTS.md`.

**Port is not fixed:** `next dev` binds 5005 (`npm run dev` passes `-p 5005`) but auto-bumps to 5006+ when taken (common in the Linux devcontainer). The harness parses the bound port from the dev log and validates each candidate is really YAAWC (`/api/config` body contains `chatModelProviders`, not just any 200); override candidates with `PORTS="5005 5006 8080"`.

## Prerequisites

For a fresh clone: Node ≥ 24, npm, `playwright-cli` on PATH (else `npx playwright-cli`), `config.toml` at repo root (if absent, `cp sample.config.toml config.toml`—never overwrite an existing one), and `npm install`. `config.toml` holds infrastructure plus the required encryption passphrase; models, endpoints, and encrypted provider credentials are DB-backed. Use one explicit `DATA_DIR` across build/dev/runtime commands. macOS has no GNU `timeout`; the harness polls with a `seq`/`sleep` loop.

## Run (agent path) — the harness

```bash
bash .agents/skills/yaawc-dev-smoke/smoke.sh          # snapshot-only (default)
SHOT=1 bash .agents/skills/yaawc-dev-smoke/smoke.sh   # also save PNGs
```

It: reuses or starts `npm run dev` (logs → `/tmp/yaawc-dev.log`, up to 90s for first compile); captures home → `/tmp/yaawc-smoke/home.yaml` and `/settings` → `settings.yaml` (`.png` too with `SHOT=1`); fills the chat input and reads it back to prove React's controlled input took the keystrokes; prints console errors.

**Verify by grepping the YAML, not the exit code.** Home has a textbox `"What would you like to learn today?"`; settings has `heading "Settings"`. Use `SHOT=1` + `Read` the PNG only when the bug is visual.

### Driving it yourself

`playwright-cli` keeps a stateful named session; one command per call. Swap `:5005` for the actual port.

**Headed for large changes:** when testing a large/substantial change, open in headed mode (`--headed`) so the user can watch the run. Simple tests (including smoke) can stay headless.

```bash
playwright-cli -s=yaawc open --headed http://localhost:5005   # --headed for large changes; omit for simple/smoke
playwright-cli -s=yaawc open http://localhost:5005
playwright-cli -s=yaawc snapshot                 # DOM/a11y tree + element refs (e96, …) — your main view
playwright-cli -s=yaawc fill e96 "your query"    # use fill/type, NOT eval — React onChange
playwright-cli -s=yaawc goto http://localhost:5005/dashboard
playwright-cli -s=yaawc console error
playwright-cli -s=yaawc screenshot --filename=/tmp/shot.png   # visual bugs only
playwright-cli -s=yaawc close
```

Refs (`e96`) change on reload — re-snapshot before acting. Full command set: `playwright-cli` skill.

## Visual evidence — before/after screenshots

A diff that changes what someone _sees_ needs rendered evidence, not a YAML tree.
Write a short scenario for the change, run it before editing and again after, and
look at the pairs:

```bash
EVIDENCE_RUN=before npm run evidence -- <change>   # …then EVIDENCE_RUN=after
```

It runs its own dev server on :5070 with the mocked LLM and a scratch database.
Authoring guide: `e2e/evidence/README.md`.

## API smoke (no browser)

```bash
curl -s -m 10 http://localhost:5005/api/config | head -c 200   # model providers JSON
curl -s http://localhost:5005/api/models                        # available model ids
```

LLM endpoints need Chat/System models plus an encrypted provider credential configured in Settings. The `yaawc-api-endpoints` skill has the `/api/chat` payload; `yaawc-settings-persistence` owns credential storage. For automated coverage without a real provider, use `yaawc-testing` and its env-gated test provider.

## Run (human path)

```bash
npm run dev    # → localhost:5005, hot reload, Ctrl-C to stop (fastest for just viewing)
DATA_DIR=/explicit/path npm run build  # db:push then next build
npm start      # serve the production build
```

## Gotchas

- **Port:** `config.toml` `PORT` is ignored; `next dev` picks 5005 (`-p 5005`) or next free — read it from the log, never assume.
- **No two dev servers from one dir:** the second bumps to 5006, prints "Ready", then exits _"Another next dev server is already running."_ So 5006 means one server pushed off 5005 by a non-Next process, not two YAAWCs.
- **A 200 ≠ YAAWC:** another app on the port also answers curl — grep `/api/config` for `chatModelProviders` before trusting it.
- **Password set:** `/api/config` answers 401, so the harness does not recognize the server. Use a `DATA_DIR` without a password.
- **One benign console error per page:** `RangeError: invalid language tag: "undefined"` from `ReactQueryDevtools` (dev only) — ignore; a _second_ error is real.
- **React inputs:** `eval el.value=…` won't fire onChange — use `fill`/`type`; you can still `eval` to _read_ the value.
- **First `goto` is slow** (turbopack compiles routes on demand); the harness reuses the session so later navs are fast.
- **Widgets/LLM need settings:** dashboard renders widgets from the active `$DATA_DIR/db.sqlite`; chat needs models and an encrypted provider credential. A bare boot still renders the shell.

## Troubleshooting

- **`command not found: timeout`** — macOS lacks GNU `timeout`; poll with `seq`/`sleep` (harness does) or install coreutils for `gtimeout`.
- **Landed on an unexpected port** — 5005 was taken; normal. Read the port from `/tmp/yaawc-dev.log`; never kill a server you did not start.
- **Server never comes up** — `tail -20 /tmp/yaawc-dev.log`; usually missing `config.toml` or a drizzle/`db.sqlite` error.
- **`playwright-cli` not found** — use `npx playwright-cli`.
