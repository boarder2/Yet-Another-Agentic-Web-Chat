import { test, expect } from '../fixtures';
import { ChatPage } from '../pages/ChatPage';
import { SettingsPage } from '../pages/SettingsPage';

test.describe('capability documentation chat treatment', () => {
  test.afterEach(async ({ request }) => {
    const response = await request.patch('/api/settings', {
      data: {
        chatModelProvider: 'test',
        chatModel: 'test-direct',
        citationPassagesEnabled: null,
      },
    });
    expect(response.ok()).toBe(true);
  });

  test('shows the docs tool, internal source treatment, and an openable section citation', async ({
    page,
  }) => {
    const chat = new ChatPage(page);
    await chat.goto('/');
    await chat.selectChatModel('Test (YAAWC docs search)');
    await chat.sendMessage('What focus modes does YAAWC provide?');

    const tool = page
      .locator('[data-execution]')
      .filter({ hasText: 'Searching YAAWC documentation' });
    await expect(tool).toBeVisible({ timeout: 15_000 });
    await expect(tool.locator('svg.lucide-book-open')).toBeVisible();
    await chat.waitForStreamComplete();
    await expect(
      page
        .locator('[data-answer]')
        .getByText(
          'YAAWC capability claims are grounded in the bundled documentation',
        ),
    ).toBeVisible();
    await expect(tool.locator('svg.text-success')).toBeVisible();

    await chat.openSources();
    const source = page
      .getByRole('region', { name: 'Cited', exact: true })
      .locator(
        'a[href="/docs/capabilities/chat-and-research#choose-a-focus-mode"]',
      )
      .filter({ has: page.locator('h3') })
      .first();
    await expect(source).toHaveAttribute(
      'href',
      '/docs/capabilities/chat-and-research#choose-a-focus-mode',
    );
    await expect(
      source.getByRole('heading', {
        name: 'Chat and research — Choose a focus mode',
        exact: true,
      }),
    ).toBeVisible();
    await expect(source.locator('svg.lucide-book-open')).toBeVisible();

    const citation = page
      .locator(
        '[data-answer] a[href="/docs/capabilities/chat-and-research#choose-a-focus-mode"]',
      )
      .first();
    await expect(citation).toHaveAttribute(
      'href',
      '/docs/capabilities/chat-and-research#choose-a-focus-mode',
    );
    await expect(citation).toHaveText('YAAWC docs');

    // The second citation closes a claim the section states almost verbatim.
    const evidence = page.locator('blockquote', {
      hasText: 'The composer has three focus modes.',
    });
    await expect(evidence).toBeHidden();
    await page
      .locator(
        '[data-answer] a[href="/docs/capabilities/chat-and-research#choose-a-focus-mode"]',
      )
      .nth(1)
      .hover();
    await expect(evidence).toBeVisible();

    const popupPromise = page.waitForEvent('popup');
    await citation.click();
    const docsPage = await popupPromise;
    await expect(docsPage).toHaveURL(
      /\/docs\/capabilities\/chat-and-research#choose-a-focus-mode$/,
    );
    await expect(docsPage.locator('h2#choose-a-focus-mode')).toBeVisible();
    await docsPage.close();
  });

  test('source quotes hide with the setting and return for the same answer', async ({
    page,
  }) => {
    const settings = new SettingsPage(page);
    const setQuotes = async (on: boolean) => {
      await settings.goto();
      await settings.openSection('Automation');
      const saved = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/settings') &&
          response.request().method() === 'PATCH' &&
          'citationPassagesEnabled' in
            (response.request().postDataJSON() ?? {}),
      );
      const quotes = page.getByRole('switch', {
        name: 'Quote sources on citations',
        exact: true,
      });
      await quotes.click();
      await expect(quotes).toHaveAttribute('aria-checked', String(on));
      expect((await saved).ok()).toBe(true);
    };
    const citation = page
      .locator(
        '[data-answer] a[href="/docs/capabilities/chat-and-research#choose-a-focus-mode"]',
      )
      .nth(1);
    const passage = page.getByText('Closest passage');
    const marked = /matching passage available$/;

    await setQuotes(false);
    const chat = new ChatPage(page);
    await chat.goto('/');
    await chat.selectChatModel('Test (YAAWC docs search)');
    await chat.sendMessage('What focus modes does YAAWC provide?');
    await chat.waitForStreamComplete();
    await citation.hover();
    await expect(
      page.getByRole('heading', {
        name: 'Chat and research — Choose a focus mode',
        exact: true,
      }),
    ).toBeVisible();
    await expect(passage).toHaveCount(0);
    await expect(citation).not.toHaveAccessibleName(marked);
    const chatUrl = page.url();

    await setQuotes(true);
    await page.goto(chatUrl);
    await citation.hover();
    await expect(passage).toBeVisible();
    await expect(citation).toHaveAccessibleName(marked);
  });
});
