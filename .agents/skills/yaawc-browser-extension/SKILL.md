---
name: yaawc-browser-extension
description: 'Firefox sidebar extension: the /embed/chat route, the MessagePort bridge, page captures, tab context, the read_page/screenshot_page tools and page_read approval, and the consent boundary.'
---

# Browser extension

A Firefox MV3 extension (`extension/`) frames YAAWC's chromeless `/embed/chat` in its sidebar, one iframe per tab. The embed makes every YAAWC API call through the normal client stack; the extension never calls the API. Capability doc: `docs/capabilities/browser-extension.md`. Working inside `extension/` (build, release, types, manual checklist): `extension/CLAUDE.md`.

Distribution: builds are signed on AMO's unlisted channel — by CI into the `browser-extension` GitHub release (`browser-extension-develop`, a separate add-on, from `develop`), bundled into the Docker image and updating from GitHub, or by `npm run ext:release` into `DATA_DIR/browser-extension/` (updating from YAAWC). `src/lib/browserExtension/releases.ts` looks in `DATA_DIR` before the image's folder; `GET /api/browser-extension/releases` names the newest version for Settings → Browser Extension's install link, and `/releases/[file]` serves `updates.json` and versioned `.xpi`s only.

## Trust boundary

The extension decides every page read; YAAWC never names a tab. A read always captures the tab the requesting iframe is bound to, after the shell's policy (`extension/src/policy.ts`: denylist, restricted pages, ask/allow, per-origin grants never applied in private windows) and, when it says ask, the consent bar. A capture whose site differs from the one decided on (the tab navigated meanwhile) is refused, never sent. User actions (context menu, Attach this page) are consent in themselves. Captured HTML is extracted server-side, so the extension ships no parser.

Context-menu actions (`extension/src/menus.ts`) go to the tab's sidebar chat, or a fresh one when the options say so, except the two new-tab summaries: those open a detached `/?q=Summarize <url>` tab (`&private=1` from a private window) that has no bridge, so it never gets tab context or page reads. `ChatWindow` holds auto-send `start`s and sends them one at a time whenever the chat is idle, since a steer is text-only and cannot carry a capture.

## Bridge (`src/lib/browserExtension/protocol.ts`)

Import-free and versioned (`BRIDGE_VERSION`), because the extension imports it as a plain ES module. The shell posts `hello` with a `MessagePort` to the embed's origin, retrying until `ready`; everything after flows over the port. Shell → embed: `hello{private}`, `tabContext{url,title,readable}`, `start{prompt?,capture?,focusMode?,autoSend}`, `pageRead{approvalId,result}`. Embed → shell: `ready{chatId}`, `chatChanged`, `requestPageRead{approvalId,reason}`, `runState{live}`. Both sides validate with `parse*Message`, which drop malformed, unknown, or wrong-version messages.

`EmbedBridgeProvider` (embed side) accepts only the first `hello` from `window.parent` with a `moz-extension:` origin — any origin when `YAAWC_TEST_MODE=true`, which is how e2e specs frame it from a test parent page. It uploads captures before handing `start`/`pageRead` to `ChatWindow`, which reads the bridge through `useEmbedBridge()` (null outside the embed, so the normal app is inert). `/embed/*` responses carry `frame-ancestors 'self' moz-extension:` (`next.config.mjs`).

## Sign-in

With a password set, `/embed/chat` still loads signed out: its HTML carries no data and its API calls are gated. `EmbedBridgeProvider` answers `ready` first, because the shell gives up without it and offers no second port. `SessionModal` then asks for the password in place; never reload. Until sign-in, capture uploads are held by `clientFetch` and requests queue for `ChatWindow`, which `EmbedChat` mounts once signed in and keeps mounted. The embed's cookie is `SameSite=None; Secure; Partitioned`, so it needs HTTPS and a tab's `Lax` cookie does not sign the embed in. Do not assume two cookie jars: in Firefox, signing out of a tab or the sidebar has ended both. `/api/browser-extension/releases` is public because Firefox's updater sends no cookie.

## Captures and tab context

- `POST /api/page-captures` takes a `CapturePayload` (≤ 10 MiB; html, selection, or a PNG/JPEG screenshot data URL), extracts Markdown with `extractPageMarkdown` (shared with `url_fetch`), caps it at 30,000 chars (a screenshot is stored as-is), and keeps it in a process-local store for 10 minutes (`captures.ts`). Returns an id only.
- A turn's `pageCaptureId` attaches it: the user message's metadata records it, a `page_capture` context row persists the content for history, and the document seeds the turn as an **Attached page** source. An expired id is 410; a screenshot is 400 (screenshots only answer `screenshot_page`).
- A turn's `browserTab {url,title}` (strict run-config field, sent only when the shell says the tab is readable) adds the `## Browser Tab` prompt section and, for an interactive non-panel run, the `read_page` tool — plus `screenshot_page` when the run config's `imageCapable` (the chat model accepts images) is set.

## Page reads

`read_page` and `screenshot_page` (`src/lib/tools/agents/readPageTool.ts`) share one approval kind, `page_read` (payload `{url,title,reason,mode}`, `mode` `text`/`viewport`/`fullPage`, no snapshot), so the shell applies one policy and one set of site grants to both. A screenshot reaches the model as a follow-up user-role image message for that turn only (never persisted, not a source). The reducer turns `page_read_pending` (or a seeded pending approval on reconnect) into a `requestPageRead` effect (carrying the mode) once per approval; `ChatWindow` posts it to the shell, and the embed resumes the run with `{pageCaptureId}` or `{denied}`. The shell dedupes by `approvalId`, keeps a hidden tab's iframe alive while its run is live, and answers `denied` when the tab closes. Outside the embed the card just says to answer from the sidebar.
