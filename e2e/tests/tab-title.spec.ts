import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';
import { HomePage } from '../pages/HomePage';
import { seedChat, seedWorkspace } from '../utils/seed';
import { uid } from '../utils/helpers';

const HOME_TAB_TITLE = 'Chat - YAAWC';

/**
 * `DEFAULT_TAB_TITLE` (src/lib/tabTitle.ts) — what the tab shows for a route
 * with no title of its own. Inlined because the suite doesn't import app code.
 */
const APP_TAB_TITLE = 'YAAWC - Chat with the internet';

/** Drops the app-wide "(N) " attention badge, which counts unread/backgrounded
 * runs instance-wide — including chats other concurrently-running specs leave. */
const stripBadge = (title: string) => title.replace(/^\(\d+\)\s+/, '');

const tabTitle = (page: Page) =>
  expect.poll(async () => stripBadge(await page.title()));

/**
 * Record every tab-title write from before the first script runs, so a title
 * that only appears for a moment during a load or a client-side switch can't
 * slip between polls.
 */
const recordTitles = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { titles: string[] };
    w.titles = [];
    new MutationObserver(() => w.titles.push(document.title)).observe(
      document,
      {
        childList: true,
        subtree: true,
        characterData: true,
      },
    );
  });

const recordedTitles = (page: Page) =>
  page
    .evaluate(() => (window as unknown as { titles: string[] }).titles)
    // Blank entries are the parser's window before the server's <title> lands.
    .then((titles) => titles.filter(Boolean).map(stripBadge));

/** The sidebar's "New chat" link, which also serves as the way home. */
const newChatLink = (page: Page, href = '/') =>
  page.locator(`a[href="${href}"]`).first();

test.describe('browser tab title', () => {
  test('follows the chat: interim title on send, page title on a new chat', async ({
    page,
  }) => {
    const chat = new HomePage(page);
    await chat.goto();
    await tabTitle(page).toBe(HOME_TAB_TITLE);

    const marker = `tab-title-${Date.now()}`;
    await chat.sendMessage(marker);
    // A new chat swaps the URL in place (history.replaceState), so the tab
    // title comes from the chat rather than from a route's metadata.
    await page.waitForURL(/\/c\//);
    await chat.waitForStreamComplete();
    await tabTitle(page).toBe(marker);

    // Coming back to the already-mounted home page changes no route tree, so
    // nothing re-applies its metadata: the window mounted there owns the tab.
    await newChatLink(page).click();
    await tabTitle(page).toBe(HOME_TAB_TITLE);
  });

  test('returns to the page title when leaving a chat opened by URL', async ({
    page,
  }) => {
    const chat = new HomePage(page);
    await chat.goto();
    const marker = `tab-title-opened-${Date.now()}`;
    await chat.sendMessage(marker);
    await page.waitForURL(/\/c\//);
    await chat.waitForStreamComplete();

    // A real navigation back to "/" does re-apply the page's metadata; assert
    // the two paths to the same page agree.
    const chatPath = new URL(page.url()).pathname;
    await page.goto(chatPath);
    await page.waitForLoadState('networkidle');
    await tabTitle(page).toBe(marker);

    await newChatLink(page).click();
    await tabTitle(page).toBe(HOME_TAB_TITLE);
  });

  test('a workspace blank chat returns the tab to the workspace title', async ({
    page,
    request,
  }) => {
    const name = `tab-title-ws-${Date.now()}`;
    const workspaceId = await seedWorkspace(request, { name });

    const chat = new HomePage(page);
    await chat.goto(`/workspaces/${workspaceId}/c/new`);

    const marker = `tab-title-workspace-${Date.now()}`;
    await chat.sendMessage(marker);
    await page.waitForURL(/\/c\//);
    await chat.waitForStreamComplete();
    await tabTitle(page).toBe(marker);

    // Same route tree as before the send, so the workspace page — not Next —
    // has to put its own title back.
    await newChatLink(page, `/workspaces/${workspaceId}/c/new`).click();
    await tabTitle(page).toBe(`${name} - YAAWC`);
  });

  test('a workspace chat is opened without the app default crossing the tab', async ({
    page,
    request,
  }) => {
    const name = `tab-title-ws-open-${Date.now()}`;
    const workspaceId = await seedWorkspace(request, { name });
    const target = `ws-chat-${Date.now()}`;
    const targetId = await seedChat(request, { workspaceId, content: target });

    await recordTitles(page);
    await page.goto(`/workspaces/${workspaceId}`);
    const row = page.locator(`a[href$="/c/${targetId}"]:visible`).first();
    await expect(row).toBeVisible({ timeout: 15_000 });

    // Only the route param changes across this switch, so Next applies no
    // metadata and nothing but the incoming window's own fallback can hold the
    // workspace title while it loads.
    await row.click();

    await tabTitle(page).toBe(target);
    expect(await recordedTitles(page)).not.toContain(APP_TAB_TITLE);
  });

  test('a workspace chat whose title never arrives keeps the workspace title', async ({
    page,
    request,
  }) => {
    const name = `tab-title-ws-missing-${Date.now()}`;
    const workspaceId = await seedWorkspace(request, { name });

    await recordTitles(page);
    // No chat loads a title here, so the page's own is the permanent one — and
    // must never be replaced by the app default while it waits.
    await page.goto(`/workspaces/${workspaceId}/c/${uid()}`);
    await tabTitle(page).toBe(`${name} - YAAWC`);
    expect(await recordedTitles(page)).not.toContain(APP_TAB_TITLE);
  });
});
