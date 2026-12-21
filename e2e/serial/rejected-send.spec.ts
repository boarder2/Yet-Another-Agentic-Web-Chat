import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { ChatPage } from '../pages/ChatPage';
import { seedChat } from '../utils/seed';

const ANSWER = 'This is a deterministic test answer.';
const MISSING_MODEL = 'test-missing';

async function setTabHidden(page: Page, hidden: boolean) {
  await page.evaluate(
    (state) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => state,
      });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    hidden ? 'hidden' : 'visible',
  );
}

/** Leaving and returning to the tab must not reload a chat that never existed. */
async function expectNoReloadOnReturn(page: Page) {
  const reloads: string[] = [];
  page.on('request', (req) => {
    if (/\/api\/chats\/[^/?]+$/.test(req.url())) reloads.push(req.url());
  });
  await setTabHidden(page, true);
  await setTabHidden(page, false);
  // A reload would fire straight from the visibility handler.
  await page.waitForTimeout(500);
  expect(reloads).toEqual([]);
  await expect(page.getByText('This page could not be found')).toHaveCount(0);
}

test.describe('a send the server rejects', () => {
  // Breaks the saved model selections, which are instance-wide DB settings.
  test.afterEach(async ({ page, request }) => {
    // Flushes the page's debounced settings writes, so none outlives the reset.
    await page.goto('about:blank');
    await request.patch('/api/settings', {
      data: {
        chatModelProvider: 'test',
        chatModel: 'test-direct',
        searchChatModelProvider: null,
        searchChatModel: null,
        yaawc_dashboard_widgets: null,
        yaawc_dashboard_settings: null,
      },
    });
  });

  test('returns a first message to the composer and leaves no chat', async ({
    page,
    request,
  }) => {
    await request.patch('/api/settings', {
      data: { chatModel: MISSING_MODEL },
    });
    const chat = new ChatPage(page);
    const query = `rejected-${Date.now()}`;

    await chat.goto('/');
    await chat.sendMessage(query);

    await expect(page.getByText('Invalid chat model')).toBeVisible();
    await expect(chat.input).toHaveValue(query);
    await expect(page).toHaveURL(/\/$/);
    await expectNoReloadOnReturn(page);
    await expect(chat.input).toHaveValue(query);

    // Picking a working model sends the returned text.
    await chat.selectChatModel('Test (direct)');
    await chat.submit.click();
    await expect(page).toHaveURL(/\/c\//);
    await expect(chat.message(ANSWER)).toBeVisible({ timeout: 10_000 });
  });

  test('puts the chat model back after a ?q= search with a stale Default Search model', async ({
    page,
    request,
  }) => {
    await request.patch('/api/settings', {
      data: {
        searchChatModelProvider: 'test',
        searchChatModel: MISSING_MODEL,
      },
    });
    const chat = new ChatPage(page);
    const query = `rejected-q-${Date.now()}`;

    await page.goto(`/?q=${query}`);

    await expect(
      page.getByText(
        'Invalid chat model. Check the Default Search model in Settings.',
      ),
    ).toBeVisible();
    await expect(chat.input).toHaveValue(query);
    await expect(page).toHaveURL(/\/$/);
    await expectNoReloadOnReturn(page);
    expect(await page.evaluate(() => localStorage.getItem('chatModel'))).toBe(
      'test-direct',
    );

    await chat.submit.click();
    await expect(page).toHaveURL(/\/c\//);
    await expect(chat.message(ANSWER)).toBeVisible({ timeout: 10_000 });
  });

  test('keeps the thread after a rejected edit and returns the edited text', async ({
    page,
    request,
  }) => {
    const original = `original-${Date.now()}`;
    const chatId = await seedChat(request, { content: original });
    await request.patch('/api/settings', {
      data: { chatModel: MISSING_MODEL },
    });
    const chat = new ChatPage(page);

    await chat.goto(`/c/${chatId}`);
    await page.getByRole('button', { name: 'Edit message' }).click();
    // The edit composer sits above the chat's own.
    const editor = chat.input.first();
    await editor.fill('edited text');
    await editor.press('Enter');

    await expect(page.getByText('Invalid chat model')).toBeVisible();
    await expect(chat.input).toHaveValue('edited text');
    await expect(chat.message(original)).toBeVisible();
    await expect(chat.message(ANSWER)).toBeVisible();
  });

  test('keeps the returned text when peeking home widgets load', async ({
    page,
    request,
  }) => {
    // Peek mode moves the composer once the board loads, which remounts it.
    await request.patch('/api/settings', {
      data: {
        chatModel: MISSING_MODEL,
        yaawc_dashboard_settings: JSON.stringify({ homeWidgetsPeek: true }),
        yaawc_dashboard_widgets: JSON.stringify([
          {
            id: 'rejected-send',
            title: 'Peeking',
            widgetType: 'code',
            code: 'render(1)',
            showOnHome: true,
            refreshFrequency: 60,
            refreshUnit: 'minutes',
          },
        ]),
      },
    });
    const chat = new ChatPage(page);
    const query = `peek-${Date.now()}`;

    const board = page.getByRole('button', { name: 'Customize home widgets' });

    await chat.goto('/');
    await expect(board).toBeVisible();
    await chat.sendMessage(query);

    await expect(page.getByText('Invalid chat model')).toBeVisible();
    await expect(board).toBeVisible();
    await expect(chat.input).toHaveValue(query);
  });

  test('gives the message back when the server cannot be reached', async ({
    page,
  }) => {
    await page.route('**/api/chat', (route) => route.abort());
    const chat = new ChatPage(page);
    const query = `offline-${Date.now()}`;

    await chat.goto('/');
    await chat.sendMessage(query);

    await expect(page.getByText('Failed to send the message.')).toBeVisible();
    await expect(chat.input).toHaveValue(query);
    await expect(page).toHaveURL(/\/$/);
    await expect(chat.submit).toBeVisible();
  });

  test('opens the chat when the server saved it before failing', async ({
    page,
  }) => {
    await page.route('**/api/chat', async (route) => {
      await (await route.fetch()).body();
      await route.fulfill({ status: 500, json: { message: 'Broke late' } });
    });
    const chat = new ChatPage(page);
    const query = `saved-${Date.now()}`;

    await chat.goto('/');
    await chat.sendMessage(query);

    await expect(page.getByText('Broke late')).toBeVisible();
    await expect(page).toHaveURL(/\/c\//);
    await expect(chat.message(ANSWER)).toBeVisible({ timeout: 10_000 });
    await expect(chat.input).toHaveValue('');
  });

  test('loses nothing when the tab is hidden before the server answers', async ({
    page,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/chat', async (route) => {
      await held;
      await route.continue();
    });
    const chat = new ChatPage(page);
    const query = `hidden-${Date.now()}`;

    await chat.goto('/');
    await chat.sendMessage(query);
    await expect(chat.message(query)).toBeVisible();
    await setTabHidden(page, true);
    await expect(page).toHaveURL(/\/$/);
    release();

    await expect(page).toHaveURL(/\/c\//);
    // Only a disconnected chat reloads itself on return.
    const reload = page.waitForRequest(/\/api\/chats\/[^/?]+$/);
    await setTabHidden(page, false);
    await reload;
    await expect(chat.message(ANSWER)).toBeVisible({ timeout: 10_000 });
  });
});
