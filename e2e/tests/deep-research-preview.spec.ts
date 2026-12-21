import { test, expect } from '../fixtures';
import { appendWidget } from '@/lib/widgets/envelope';
import { seedChat, setAnswerContent } from '../utils/seed';

test('collapsed deep research cards preview what each session is doing', async ({
  page,
  request,
}) => {
  const chatId = await seedChat(request, { content: 'Compare two cities' });
  const task = "I'm helping someone choose a vacation destination.";
  let content = appendWidget('', 'subagent', {
    id: 'running',
    name: 'Deep Research',
    title: 'Albuquerque museums',
    task,
    status: 'running',
    toolCalls: [
      { id: 'a', type: 'web_search', status: 'success', query: 'museums' },
      {
        id: 'b',
        type: 'url_fetch',
        status: 'running',
        count: 3,
        query: 'opening hours',
      },
    ],
  });
  content = appendWidget(content, 'subagent', {
    id: 'untitled',
    name: 'Deep Research',
    task,
    status: 'running',
    toolCalls: [],
  });
  content = appendWidget(content, 'subagent', {
    id: 'failed',
    name: 'Deep Research',
    title: 'Salt Lake City food',
    task,
    status: 'error',
    error: 'Rate limited',
    toolCalls: [],
  });
  setAnswerContent(chatId, content);

  await page.goto(`/c/${chatId}`);
  const cards = page.locator('[data-answer] [data-execution]');
  await expect(cards).toHaveCount(3);

  await expect(cards.nth(1)).toContainText(task);
  await expect(cards.nth(1)).toContainText('Starting…');
  await expect(cards.nth(2)).toContainText('Rate limited');

  const running = cards.nth(0);
  await expect(running).toContainText('Deep Research: Albuquerque museums');
  await expect(running).toContainText('1 search · 3 pages');
  const preview = running.locator('[data-subagent-preview]');
  await expect(preview).toHaveText('Reading 3 pages: opening hours');
  await expect(running).not.toContainText(task);

  await running.getByRole('button').first().click();
  await expect(preview).toHaveCount(0);
  await expect(running).toContainText(task);
});
