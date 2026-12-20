# Firefox extension

A sidebar that frames YAAWC's `/embed/chat` per tab and decides every page read. The `yaawc-browser-extension` skill covers the whole feature; this file covers working in `extension/`.

- `npm run ext:build` → `extension/dist/` (load `dist/manifest.json` from `about:debugging` → This Firefox → Load Temporary Add-on). No bundler: `tsc -p extension/tsconfig.json` emits ES modules, rewriting relative `.ts` imports; HTML/CSS/manifest are copied.
- Point the extension at a production server (`npm run build && npm start`), not `npm run dev`: Firefox marks the framed embed's chunk requests cross-site, and Next's dev server rejects those for `/_next/*` (403, `allowedDevOrigins` cannot allow them), so the embed never starts.
- The root `npx tsc --noEmit` type-checks this folder too. `browser.*` types are hand-declared in `src/browser.d.ts` — add only what you use; no extension type packages.
- The bridge protocol is shared with the app: import `../../src/lib/browserExtension/protocol.ts`, which must stay import-free.
- The extension never calls the YAAWC API; the embed does. The shell only frames, captures, and answers `requestPageRead`.
- Keep decisions pure and unit-tested (`policy.ts`, `tabChats.ts`, `menus.ts`, `capture.ts`'s `screenshotOptions`; vitest picks up `src/**/*.test.ts`). `capture.ts`'s injected functions must stay self-contained (they are serialized into the page).
- Playwright cannot drive Firefox sidebars. After changing the shell, run the manual checklist:
  1. Options: save the base URL, Test connection → "Connected."; a wrong URL → the failure message.
  2. Sidebar (Ctrl+Shift+Y) loads the embed; with YAAWC stopped → placeholder with "Check options".
  3. Each menu item: Summarize this link (Web Search), Summarize this page (auto-sends with the chip), Ask YAAWC about selection (chip in the composer, not sent). On `about:addons` → toast.
  4. Attach this page → chip; navigate the tab → "This page changed" hint → Attach again.
  5. Agent read (and, with a vision chat model, a screenshot — the bar says "a screenshot of"; ask for a full-page one on a long page): Ask before reading on → consent bar; without site access → Grant access first; Allow once, Always on this site (next read is silent), Deny (card shows the refusal). A denylisted site → refused without a prompt. With the consent bar up, navigate the tab to another site → the bar names the new page; to a denylisted site → the bar closes and the card shows the refusal.
  6. Private window (extension allowed there): chat is private, every read asks, no "Always on this site".
  7. Background-tab read: start a read-triggering question, switch tabs before it asks → the bar names "a page in another tab"; answering completes the run.
  8. Close the sidebar while a read is pending, reopen → the request reappears once; close the bound tab while pending → the card shows the refusal.
  9. Switch tabs: each tab keeps its own chat; New chat resets only the current tab; Open in YAAWC opens the chat in a tab.
