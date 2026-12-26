# Browser extension

The YAAWC Firefox extension opens a chat in Firefox's sidebar beside the page you are reading. Each tab keeps its own chat. You can attach the page, summarize a link or the page from the context menu (in the sidebar or a new YAAWC tab), ask about a selection, and let the agent read the live page after you approve it. The sidebar shows YAAWC itself, so chats use your normal models, settings, and history.

## Install the extension

The extension is not listed on addons.mozilla.org. Release Firefox installs only add-ons Mozilla has signed, so builds are signed through Mozilla's unlisted channel, which is automated and never lists them.

Open **Settings → Browser Extension** in Firefox 128 or later and choose **Install for Firefox**. The button appears when this YAAWC server has a signed build; otherwise the section says there is none. Firefox may first ask you to allow the site to install add-ons. Firefox 140 and later list browsing activity and website content in the install prompt as data the add-on sends; it sends them only to the YAAWC server you set in its options.

Installed copies update themselves. Firefox checks about once a day; **Check for Updates** in the gear menu of `about:addons` checks now. A copy installed from the official Docker image updates from the project's `browser-extension` GitHub release, so Firefox contacts GitHub for updates.

The `develop` image offers **YAAWC (develop)** instead: a separate add-on that updates from the `browser-extension-develop` release. It installs beside the main one. Firefox gives **Ctrl+Shift+Y** to only one of them; change the other's in `about:addons` → gear → **Manage Extension Shortcuts**.

### Sign your own copy

Sign your own when your image has no build, or to have your copies update from your own YAAWC instead of GitHub. You need:

- YAAWC reachable over HTTPS from each Firefox. Firefox checks for updates only over HTTPS.
- A free addons.mozilla.org account and its API key and secret, from **Manage API Keys** in the Add-on Developer Hub.

To release:

1. In a YAAWC source checkout, run `npm install` and raise `version` in `extension/manifest.json` above any version already released. Each release needs a higher version.
2. Run `DATA_DIR=<YAAWC's data directory> YAAWC_URL=https://<your YAAWC address> WEB_EXT_API_KEY=<key> WEB_EXT_API_SECRET=<secret> npm run ext:release`. This builds the extension, has Mozilla sign it, and writes it with `updates.json` to the `browser-extension` folder in `DATA_DIR`. With Docker, give a local `DATA_DIR`, then copy the folder into the container with `docker compose cp <DATA_DIR>/browser-extension app:/home/yaawc/data/`.
3. Install it from **Settings → Browser Extension**. A build in `DATA_DIR` is offered over the image's when its version is higher.

An add-on ID belongs to the addons.mozilla.org account that first signs it, and the official build's ID is taken. Set `YAAWC_EXTENSION_ID` to one of your own, such as `yaawc@example.com`, and keep it the same across releases; Firefox treats a new ID as a different add-on.

For development, run `npm run ext:build` and load `extension/dist/manifest.json` from `about:debugging` → **This Firefox** → **Load Temporary Add-on**. Firefox removes it when it restarts, and it does not update itself.

## Set it up

Open the extension's options (the gear in the sidebar, or **Settings** for YAAWC in `about:addons`):

- **YAAWC address**: the base URL you use to open YAAWC, such as `http://192.168.1.10:3000`. Firefox must be able to reach it directly. **Test connection** loads YAAWC the way the sidebar does and reports whether it answered.
- **Context-menu actions in the sidebar use**: **This tab's chat** (the default) or **A new chat**, which starts a fresh chat for the tab first. It applies to every context-menu action except the new-tab summaries.
- **Site access**: reading a page for the agent and the sidebar's **Attach this page** need access to websites, which Firefox asks you to grant. Context-menu actions work without it.
- **Ask before the agent reads a page** (on by default), **Forget "Always on this site" choices**, and the **denylist**: sites the extension never reads or names to YAAWC. The list starts with common webmail, bank, and payment sites; add one host per line, and subdomains are included.

Open the sidebar with **Ctrl+Shift+Y** or Firefox's sidebar menu. Its toolbar has **Attach this page**, **New chat** (starts a new chat for the current tab), and **Open in YAAWC** (opens the tab's chat in a full YAAWC tab).

## Sign in

When YAAWC has a [password](./administration-and-settings.md), the sidebar asks for it in place. A page or prompt you send from the context menu before signing in is held and delivered afterward.

- The sidebar can stay signed in only when the YAAWC address uses HTTPS. Over plain HTTP, Firefox drops the sidebar's session cookie.
- Signing in to a regular tab does not sign in the sidebar, so sign in to it separately. Signing out of either can sign out both, because Firefox may store the two sign-ins as one cookie.
- **Test connection** and extension updates work without signing in.

## Chat about a page

- **Tab context**: with each message, the sidebar tells YAAWC the current tab's URL and title so "this page" has a meaning. It sends nothing about pages on the denylist or pages it cannot read.
- **Attach this page**: captures the page and attaches it to your next message, shown as a chip with the title and host. If the tab navigates afterward, the sidebar offers **Attach again**.
- **Summarize this page** (page context menu): captures the page and sends "Summarize this page" with it.
- **Summarize this link** (link context menu): asks YAAWC to summarize the linked URL in Web Search, which fetches it from the YAAWC server.
- **Ask YAAWC about selection** (selection context menu): attaches the selected text and focuses the composer for your question.
- **Summarize this page in a new YAAWC tab** / **Summarize this link in a new YAAWC tab** (http and https pages and links only): open a new chat in a regular YAAWC tab beside the page, which asks YAAWC to summarize the URL in Web Search. The YAAWC server fetches the URL, so it sees what a signed-out visitor sees, not the page as captured. The tab has no link to the extension: it gets no tab context, and its agent cannot read the browser page. Summaries started this way use your default search model when one is set (**Settings → Default Search**), and from a private window they start a private chat.

When Firefox shows more than one YAAWC item in a menu, it groups them under a **YAAWC** submenu.

If the tab's chat is still answering when you choose a summary, a notice says so and the summary sends as soon as the answer finishes. Choosing several queues them in order.

An attached page is converted to Markdown on the YAAWC server, shown as an **Attached page** source, and kept with your message in the chat. Editing or rewriting that message sends it without the page.

## Let the agent read the page

When you chat from the sidebar, the agent has a `read_page` tool that reads the tab the chat belongs to as you see it, including signed-in content. Each read pauses the run and shows the agent's reason in a consent bar in the sidebar, naming the page's title and host:

- **Allow once** reads the page this time. **Always on this site** reads it now and stops asking for that site. **Deny** tells the agent you declined.
- With **Ask before the agent reads a page** turned off, reads happen without the bar.
- Pages on the denylist are refused without asking.
- If the tab moves to another site while the bar is up, the bar names the new page; a denylisted site is refused and an always-allowed one is read without it.

Every read appears in the chat as a tool card: **Read the browser page** with the title, or the refusal. Page tools are offered only in interactive chats from the sidebar, not in Agent Panel runs, scheduled runs, or monitor checks. A read can come from a tab you are not looking at; its chat stays loaded, and the bar says the page is in another tab.

## Let the agent see the page

When the chat model is marked as accepting images, the agent also has a `screenshot_page` tool for layout, charts, images, or anything else text cannot convey. It captures the visible part of the tab, or the whole page when the agent asks for it; a full-page screenshot stops 8,000 pixels down a long page, and the agent is told it was cut short. Screenshots are at most 1,280 pixels wide.

A screenshot follows the same rules as a read: the same consent bar (it says "a screenshot of" or "a full-page screenshot of"), denylist, site access, and private-window behavior, and **Always on this site** covers both. The card shows **Took a screenshot of the browser page** with the title. The model sees the image only during the turn that took it; YAAWC does not store it, and a later turn takes a new one if it needs to.

## Page content is untrusted

A page's text can contain instructions aimed at the agent. The agent is told to treat page content as data, but a page could still prompt it to ask for a read; check the title and host in the consent bar before allowing.

## Private windows

Allow the extension in private windows from its Firefox add-on settings to use it there. Chats started from a private window are YAAWC private sessions, every read asks for consent, and **Always on this site** is not offered. See [Privacy and data](./privacy-and-data.md).

## Limits

- Firefox only (128 or later).
- A capture can be at most 10 MiB of page HTML. Its Markdown is cut at 30,000 characters, and the chip says **truncated**.
- An attachment must be sent within 10 minutes of capturing it.
- Firefox does not let extensions read `about:` and other internal pages, `view-source:`, its built-in PDF viewer, or addons.mozilla.org and other Mozilla-protected sites.

## Failure states

| Situation                                                         | What you see                                                                                                                |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `npm run ext:release` with an `http:` `YAAWC_URL`                 | It stops: installed copies could never update                                                                               |
| `npm run ext:release` with a version already released             | It stops and asks you to raise `version`                                                                                    |
| YAAWC unreachable, or it refused to load in Firefox               | The sidebar says it can't reach YAAWC, with **Check options**                                                               |
| No YAAWC address set                                              | The sidebar asks you to set one in the options; a new-tab summary opens the options instead                                 |
| Password set and the sidebar is not signed in                     | The sidebar asks for the password                                                                                           |
| Password set and the YAAWC address uses `http:`                   | After the right password: "The password is right, but the browser dropped the sign-in. The sidebar needs YAAWC over HTTPS." |
| Page cannot be captured                                           | A message in the sidebar; the action does nothing                                                                           |
| Page too large                                                    | "This page is too large to attach (10 MiB limit)."                                                                          |
| Attachment expired before sending                                 | "The attached page expired. Attach it again."                                                                               |
| Site access not granted when the agent asks to read or screenshot | The consent bar offers **Grant access** before you can allow                                                                |
| Tab closed while a read is waiting                                | The agent is told the tab was closed                                                                                        |
| Tab moved to another site before the read was taken               | Nothing is read; the agent is told the page changed                                                                         |
| Sidebar closed while a read is waiting                            | The run stays waiting; reopening the sidebar shows the consent bar again, or stop it in YAAWC                               |
