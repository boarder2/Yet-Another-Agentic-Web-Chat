import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { ChatPage } from '../pages/ChatPage';
import { setTabHidden } from '../utils/helpers';
import {
  badgeOf,
  getInbox,
  openBell,
  pollNow,
  restoreNotificationDefaults,
} from '../utils/notifications';
import {
  cancelAwaitingRun,
  seedAwaitingApproval,
  seedChat,
  seedNotifications,
  setAnswerContent,
  type AwaitingApproval,
} from '../utils/seed';

/**
 * How open pages react to the inbox: a bell that is right without waiting for
 * the 30s poll, a chat that catches up on a result it missed, and which
 * notifications become desktop popups. Serial because the inbox and the
 * `notificationsEnabled` setting are instance-wide. Polls are forced through
 * `pollNow`, never waited for.
 */

test.afterEach(({ request }) => restoreNotificationDefaults(request));

const seedApprovalRow = (paused: AwaitingApproval) =>
  seedNotifications([
    {
      kind: 'approval_needed',
      title: 'Approval needed: a question',
      body: 'A run is waiting for your answer.',
      chatId: paused.chatId,
      refId: paused.approvalId,
    },
  ]);

test('answering an approval removes its row and badge at once', async ({
  page,
  request,
}) => {
  const paused = await seedAwaitingApproval({ content: 'Pick a colour' });
  try {
    seedApprovalRow(paused);
    await page.goto('/history');
    await expect(badgeOf(page)).toHaveText('1');
    const row = page.getByRole('button', {
      name: /Approval needed: a question/,
    });
    await openBell(page, row);
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/c/${paused.chatId}$`));
    await page.getByRole('button', { name: 'Red', exact: true }).click();

    // The answer itself makes this page ask for the inbox again.
    const refreshed = page.waitForResponse(
      async (r) =>
        r.url().endsWith('/api/notifications') &&
        r.request().method() === 'GET' &&
        (await r.json()).notifications.length === 0,
      { timeout: 10_000 },
    );
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    await refreshed;

    // Client-side navigation keeps the same bell, now without the open-chat
    // filter hiding anything.
    // The rail's icon links have no accessible name.
    await page.locator('a[href="/history"]').first().click();
    await expect(page).toHaveURL(/\/history$/);
    await openBell(page, page.getByText('No notifications'));
    await expect(badgeOf(page)).toHaveCount(0);
  } finally {
    // Harmless once answered; frees the run if an assertion failed before.
    if ((await getPending(request, paused.chatId)) > 0)
      await cancelAwaitingRun(request, paused);
  }
});

async function getPending(
  request: APIRequestContext,
  chatId: string,
): Promise<number> {
  const res = await request.get(`/api/approvals/pending?chatId=${chatId}`);
  return (await res.json()).pending.length;
}

test.describe('a result arriving for the open, idle chat', () => {
  const LATE_ANSWER = 'The scheduled run wrote this while you were looking.';

  /** Open a chat and return the list its later reloads are recorded in. */
  async function openIdleChat(page: Page, chatId: string): Promise<string[]> {
    const loads: string[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === `/api/chats/${chatId}`)
        loads.push(r.url());
    });
    const opened = page.waitForResponse((r) =>
      r.url().endsWith(`/api/chats/${chatId}/seen`),
    );
    await page.goto(`/c/${chatId}`);
    await opened;
    await expect(page.getByText('Idle chat question').first()).toBeVisible();
    await pollNow(page, (inbox) => inbox.notifications.length === 0);
    loads.length = 0;
    return loads;
  }

  /** Give the chat an answer and a row its open page knows nothing of. */
  function finishElsewhere(chatId: string) {
    setAnswerContent(chatId, LATE_ANSWER);
    seedNotifications([
      {
        id: 'live-late',
        kind: 'run_finished',
        title: 'Daily digest',
        body: 'Scheduled run finished',
        chatId,
      },
    ]);
  }
  const hasLateRow = (inbox: { notifications: { id: string }[] }) =>
    inbox.notifications.some((n) => n.id === 'live-late');

  test('shows the new content and clears the row', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Idle chat question' });
    const loads = await openIdleChat(page, chatId);
    finishElsewhere(chatId);
    await expect(page.getByText(LATE_ANSWER)).toHaveCount(0);

    await pollNow(page, hasLateRow);
    await expect(page.getByText(LATE_ANSWER)).toBeVisible();
    await expect
      .poll(async () => (await getInbox(request)).notifications)
      .toEqual([]);
    expect(loads).toHaveLength(1);
  });

  test('reloads only once when the row cannot be cleared', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Idle chat question' });
    const loads = await openIdleChat(page, chatId);
    finishElsewhere(chatId);
    await page.route(`**/api/chats/${chatId}/seen`, (route) =>
      route.fulfill({ status: 500, json: { error: 'down' } }),
    );

    const refused = page.waitForResponse((r) =>
      r.url().endsWith(`/api/chats/${chatId}/seen`),
    );
    await pollNow(page, hasLateRow);
    await refused;
    await expect(page.getByText(LATE_ANSWER)).toBeVisible();

    await pollNow(page, hasLateRow);
    await pollNow(page, hasLateRow);
    expect(loads).toHaveLength(1);
  });

  test('retries at the next poll when the reload fails', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Idle chat question' });
    await openIdleChat(page, chatId);
    let down = true;
    await page.route(`**/api/chats/${chatId}`, (route) =>
      down
        ? route.fulfill({ status: 500, json: { error: 'down' } })
        : route.continue(),
    );
    finishElsewhere(chatId);

    const failed = page.waitForResponse(
      (r) => r.url().endsWith(`/api/chats/${chatId}`) && r.status() === 500,
    );
    await pollNow(page, hasLateRow);
    await failed;
    // Still unread: the page has not shown it.
    expect(hasLateRow(await getInbox(request))).toBe(true);

    down = false;
    await pollNow(page, hasLateRow);
    await expect(page.getByText(LATE_ANSWER)).toBeVisible();
    await expect
      .poll(async () => hasLateRow(await getInbox(request)))
      .toBe(false);
  });

  test('does not overwrite a turn sent and answered during the reload', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Idle chat question' });
    await openIdleChat(page, chatId);

    // The first reload reads the chat now but is delivered only on release.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    await page.route(`**/api/chats/${chatId}`, async (route) => {
      if (held) return route.continue();
      held = true;
      const stale = await route.fetch();
      await released;
      await route.fulfill({ response: stale });
    });
    finishElsewhere(chatId);
    await pollNow(page, hasLateRow);
    await expect.poll(() => held).toBe(true);

    const turnEnded = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/chat',
    );
    await new ChatPage(page).sendMessage('Sent during the reload');
    await (await turnEnded).finished();
    // The lost reload is made up for after the turn, replacing the first
    // answer, so the only one left with this text belongs to the new turn.
    await expect(page.getByText(LATE_ANSWER)).toBeVisible();
    const answer = page.getByText('This is a deterministic test answer.');
    await expect(answer).toBeVisible();

    const delivered = page.waitForEvent(
      'requestfinished',
      (r) => new URL(r.url()).pathname === `/api/chats/${chatId}`,
    );
    release();
    await delivered;
    // Long enough for a page that wrongly applies it to have done so.
    await page.waitForTimeout(500);
    await expect(
      page.getByText('Sent during the reload').first(),
    ).toBeVisible();
    await expect(answer).toBeVisible();
  });

  test('keeps the draft, attached file, and focus mode', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Idle chat question' });
    await openIdleChat(page, chatId);

    const chat = new ChatPage(page);
    await chat.attachFile('late.txt', 'Attached while the chat was idle.');
    const focusButton = page.getByRole('button', { name: 'Focus mode' });
    const localResearch = page.getByRole('button', { name: /^Local Research/ });
    await focusButton.click();
    await localResearch.click();
    await expect(localResearch).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    const composer = page.getByRole('textbox').last();
    await composer.fill('Half a question');

    finishElsewhere(chatId);
    await pollNow(page, hasLateRow);
    await expect(page.getByText(LATE_ANSWER)).toBeVisible();

    await expect(composer).toHaveValue('Half a question');
    await expect(page.getByText('late.txt', { exact: true })).toBeVisible();
    await focusButton.click();
    await expect(localResearch).toHaveAttribute('aria-pressed', 'true');
  });

  test('draws the chart of an answer it missed', async ({ page, request }) => {
    const chatId = await seedChat(request, { content: 'Idle chat question' });
    await openIdleChat(page, chatId);

    await seedChat(request, {
      chatId,
      content: 'Chart the findings',
      chatModel: 'test-chart-create-show',
    });
    seedNotifications([
      {
        id: 'live-late',
        kind: 'run_finished',
        title: 'Daily digest',
        body: 'Scheduled run finished',
        chatId,
      },
    ]);
    await pollNow(page, hasLateRow);
    await expect(page.locator('[data-answer] .recharts-wrapper')).toHaveCount(
      1,
    );
  });

  test('shows an approval raised by a turn sent from elsewhere', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Idle chat question' });
    await openIdleChat(page, chatId);

    const paused = await seedAwaitingApproval({
      chatId,
      content: 'Asked from the phone',
    });
    try {
      const [rowId] = seedApprovalRow(paused);
      await pollNow(page, (inbox) =>
        inbox.notifications.some((n) => n.id === rowId),
      );
      await expect(page.getByText('Agent has a question')).toBeVisible();
      // Named by the tool card too; the prompt is the last.
      await expect(page.getByText(paused.question).last()).toBeVisible();
    } finally {
      await cancelAwaitingRun(request, paused);
    }
  });
});

test.describe('a chat whose run is live', () => {
  /** Paused at a question, a run stays live for as long as a test needs. */
  const seedUpdate = (chatId: string) =>
    seedNotifications([
      {
        kind: 'monitor_update',
        title: 'Weather posted an update',
        body: 'Open the monitor chat to read it.',
        chatId,
      },
    ]);
  const expectUpdateCleared = (request: APIRequestContext) =>
    expect
      .poll(async () =>
        (await getInbox(request)).notifications.filter(
          (n) => n.kind === 'monitor_update',
        ),
      )
      .toEqual([]);

  test('clears its rows when opened and when returned to', async ({
    page,
    request,
  }) => {
    const paused = await seedAwaitingApproval({ content: 'Pick a colour' });
    try {
      seedUpdate(paused.chatId);
      // Through the app, so the row is already known when the chat opens.
      await page.goto('/history');
      const row = page.getByRole('button', {
        name: /Weather posted an update/,
      });
      await openBell(page, row);
      await page.keyboard.press('Escape');
      await page.locator(`a[href="/c/${paused.chatId}"]`).first().click();
      await expect(page.getByText('Agent has a question')).toBeVisible();
      await expectUpdateCleared(request);

      // One that arrives while the tab is hidden clears on returning to it.
      await setTabHidden(page, true);
      seedUpdate(paused.chatId);
      await setTabHidden(page, false);
      await expectUpdateCleared(request);
      await expect(page.getByText('Agent has a question')).toBeVisible();
    } finally {
      await cancelAwaitingRun(request, paused);
    }
  });

  test('drops a prompt answered elsewhere while the tab was hidden', async ({
    page,
    request,
  }) => {
    await request.patch('/api/settings', {
      data: { notificationsEnabled: 'true' },
    });
    const paused = await seedAwaitingApproval({ content: 'Pick a colour' });
    const prompt = page.getByText('Agent has a question');
    await page.goto(`/c/${paused.chatId}`);
    await expect(prompt).toBeVisible();

    // Still waiting: hiding and showing the tab keeps it.
    await setTabHidden(page, true);
    const restored = page.waitForResponse((r) =>
      r.url().includes('/api/approvals/pending'),
    );
    await setTabHidden(page, false);
    await restored;
    await expect(prompt).toBeVisible();

    await setTabHidden(page, true);
    // The server takes a moment to notice the stream closed; until then the tab
    // still counts as watching.
    await page.waitForTimeout(1_000);
    const resumed = await request.post('/api/chat/runs/resume', {
      data: {
        approvalId: paused.approvalId,
        response: { selectedOptions: ['Red'] },
      },
    });
    expect(resumed.status()).toBe(200);
    // Recorded because the hidden tab was not watching.
    await expect
      .poll(
        async () =>
          (await getInbox(request)).notifications.map((n) => [
            n.kind,
            n.chatId,
          ]),
        { timeout: 15_000 },
      )
      .toEqual([['run_finished', paused.chatId]]);

    const loads: string[] = [];
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === `/api/chats/${paused.chatId}`)
        loads.push(r.url());
    });
    await setTabHidden(page, false);
    await expect(page.getByText(/^Thanks for your answer/)).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await pollNow(page, (inbox) => inbox.notifications.length === 0);
    expect(loads).toHaveLength(1);
  });

  test('is not being watched by a tab that opened hidden', async ({
    page,
    request,
  }) => {
    await request.patch('/api/settings', {
      data: { notificationsEnabled: 'true' },
    });
    const paused = await seedAwaitingApproval({ content: 'Pick a colour' });
    const finished = async () =>
      (await getInbox(request)).notifications.filter(
        (n) => n.chatId === paused.chatId && n.kind === 'run_finished',
      ).length;
    await page.addInitScript(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
    });
    await page.goto(`/c/${paused.chatId}`);
    await expect(page.getByText('Pick a colour').first()).toBeVisible();
    // Long enough for a page that wrongly attaches to have done so.
    await page.waitForTimeout(1_000);

    const resumed = await request.post('/api/chat/runs/resume', {
      data: {
        approvalId: paused.approvalId,
        response: { selectedOptions: ['Red'] },
      },
    });
    expect(resumed.status()).toBe(200);
    await expect.poll(finished, { timeout: 15_000 }).toBe(1);

    // Looking at it at last shows the answer and clears the row.
    await setTabHidden(page, false);
    await expect(page.getByText(/^Thanks for your answer/)).toBeVisible();
    await expect.poll(finished).toBe(0);
  });
});

interface Popup {
  title: string;
  tag?: string;
  closed: boolean;
}

declare global {
  interface Window {
    /** Popups this page has fired, in order. */
    __popups: (Popup & { onclick: (() => void) | null })[];
    /** What `document.hasFocus()` reports; headless pages are all focused. */
    __focused: boolean;
  }
}

test.describe('desktop popups', () => {
  /** Longer than the bridge's wait for other pages to report themselves. */
  const PRESENCE_SETTLE_MS = 1_000;

  const popups = (page: Page) =>
    page.evaluate(() =>
      window.__popups.map(({ title, tag, closed }) => ({ title, tag, closed })),
    );
  const titles = async (page: Page) => (await popups(page)).map((p) => p.title);
  const setFocused = (page: Page, focused: boolean) =>
    page.evaluate((value) => {
      window.__focused = value;
    }, focused);

  /** Load an unfocused page and wait until it has adopted the inbox. */
  async function openWatcher(page: Page, path: string, unread: number) {
    await page.goto(path);
    await expect(badgeOf(page)).toHaveText(String(unread));
    await page.waitForFunction(
      () =>
        localStorage.getItem('notificationsEnabled') === 'true' &&
        localStorage.getItem('notificationsNotifiedUpTo') !== null,
    );
  }

  /** Seed a row, let `page` poll it, and wait out the presence query. */
  async function arrive(
    page: Page,
    ...rows: { title: string; chatId?: string; read?: boolean }[]
  ) {
    const ids = seedNotifications(
      rows.map((row) => ({
        kind: 'run_finished',
        body: 'Run finished',
        ...row,
      })),
    );
    await pollNow(page, (inbox) =>
      ids.every((id) => inbox.notifications.some((n) => n.id === id)),
    );
    await page.waitForTimeout(PRESENCE_SETTLE_MS);
    return ids;
  }

  test.beforeEach(async ({ context, request }) => {
    await restoreNotificationDefaults(request);
    await request.patch('/api/settings', {
      data: { notificationsEnabled: 'true' },
    });
    await context.addInitScript(() => {
      window.__popups = [];
      window.__focused = false;
      document.hasFocus = () => window.__focused;
      class FakeNotification {
        static permission = 'granted';
        static requestPermission = async () => 'granted';
        tag?: string;
        closed = false;
        onclick: (() => void) | null = null;
        constructor(
          public title: string,
          options?: NotificationOptions,
        ) {
          this.tag = options?.tag;
          window.__popups.push(this);
        }
        close() {
          this.closed = true;
        }
      }
      window.Notification = FakeNotification as unknown as typeof Notification;
    });
  });

  test('fire only while no page is focused or showing the chat', async ({
    page,
    context,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Popup chat' });
    seedNotifications([
      { kind: 'run_finished', title: 'Already there', body: 'Run finished' },
    ]);
    await openWatcher(page, '/history', 1);

    // Unfocused: it fires, and the row the page loaded with never did.
    await arrive(page, { title: 'Nobody looking' });
    expect(await titles(page)).toEqual(['Nobody looking']);

    // Another page of this browser is focused.
    const other = await context.newPage();
    await openWatcher(other, '/history', 2);
    await setFocused(other, true);
    await arrive(page, { title: 'Other page focused' });
    expect(await titles(page)).toEqual(['Nobody looking']);

    // No page is focused, but a visible one shows this chat. A row of another
    // chat arriving with it still fires, so the page did decide on both.
    await setFocused(other, false);
    // Marking the chat seen makes that page poll too, and whichever page polls
    // first fires. Its inbox stays empty so only `page` decides.
    await other.route('**/api/notifications', (route) =>
      route.fulfill({ json: { notifications: [], unreadCount: 0 } }),
    );
    const seen = other.waitForResponse((r) =>
      r.url().endsWith(`/api/chats/${chatId}/seen`),
    );
    await other.goto(`/c/${chatId}`);
    await seen;
    await arrive(
      page,
      { title: 'On screen', chatId },
      { title: 'Not on screen' },
    );
    expect(await titles(page)).toEqual(['Nobody looking', 'Not on screen']);
    // The held-back ones are not made up for once nothing holds them back.
    await other.close();
    await arrive(page, { title: 'Alone again' });
    expect(await titles(page)).toEqual([
      'Nobody looking',
      'Not on screen',
      'Alone again',
    ]);
  });

  test('skip read rows and older rows sliding into the inbox window', async ({
    page,
    request,
  }) => {
    const fullChatId = await seedChat(request, { content: 'Fills the inbox' });
    // 51 rows: the unread oldest is beyond the 50 the server lists. The two
    // newest belong to one chat, so opening it lets the oldest slide in.
    seedNotifications([
      ...[1, 2].map((i) => ({
        kind: 'run_finished' as const,
        title: `Newest ${i}`,
        body: 'Run finished',
        chatId: fullChatId,
      })),
      ...Array.from({ length: 48 }, (_, i) => ({
        kind: 'run_finished' as const,
        title: `Filler ${i}`,
        body: 'Run finished',
      })),
      {
        id: 'live-slid',
        kind: 'run_finished',
        title: 'Slid in',
        body: 'Run finished',
      },
    ]);
    await openWatcher(page, '/history', 50);
    expect(
      (await getInbox(request)).notifications.some((n) => n.id === 'live-slid'),
    ).toBe(false);

    await request.post(`/api/chats/${fullChatId}/seen`);
    await pollNow(page, (inbox) =>
      inbox.notifications.some((n) => n.id === 'live-slid'),
    );
    await page.waitForTimeout(PRESENCE_SETTLE_MS);
    expect(await titles(page)).toEqual([]);

    // Something new alongside the read row proves the page was still deciding.
    await arrive(
      page,
      { title: 'New but read', read: true },
      { title: 'New and unread' },
    );
    expect(await titles(page)).toEqual(['New and unread']);
  });

  test("a chat's newest fires last under one tag, closes when read, and opens the chat on click", async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, { content: 'Popup chat' });
    seedNotifications([
      { kind: 'run_finished', title: 'Already there', body: 'Run finished' },
    ]);
    await openWatcher(page, '/history', 1);

    // Seeded newest first, as the inbox lists them.
    const [newerId] = await arrive(
      page,
      { title: 'Newer', chatId },
      { title: 'Older', chatId },
    );
    expect(await popups(page)).toEqual([
      { title: 'Older', tag: chatId, closed: false },
      { title: 'Newer', tag: chatId, closed: false },
    ]);

    // Read elsewhere: the popup left showing closes on the next poll.
    await request.post('/api/notifications', { data: { ids: [newerId] } });
    await pollNow(page, (inbox) =>
      inbox.notifications.some((n) => n.id === newerId && n.read),
    );
    await expect
      .poll(async () => (await popups(page)).at(-1))
      .toMatchObject({ title: 'Newer', closed: true });

    await arrive(page, { title: 'Clicked', chatId });
    await page.evaluate(() => window.__popups.at(-1)?.onclick?.());
    await expect(page).toHaveURL(new RegExp(`/c/${chatId}$`));
    await expect
      .poll(async () =>
        (await getInbox(request)).notifications.filter(
          (n) => n.chatId === chatId,
        ),
      )
      .toEqual([]);
  });
});
