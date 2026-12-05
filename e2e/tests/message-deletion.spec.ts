import { test, expect } from '../fixtures';
import { seedChat } from '../utils/seed';

test.describe('deleting a message', () => {
  test('a confirmed delete truncates the message and everything after it', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, {
      content: 'ui-delete-opening-question',
    });
    await seedChat(request, { chatId, content: 'ui-delete-second-question' });

    await page.goto(`/c/${chatId}`);
    await expect(page.getByText('ui-delete-second-question')).toBeVisible();

    // The opening question offers no delete: truncating it would empty the
    // conversation, which is what deleting the chat is for.
    const deleteButtons = page.getByRole('button', { name: 'Delete message' });
    await expect(deleteButtons).toHaveCount(1);

    await deleteButtons.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(
      'Removes this message and everything after it',
    );
    await expect(
      dialog
        .getByRole('listitem')
        .filter({ hasText: 'ui-delete-second-question' }),
    ).toHaveCount(1);
    // The answer it prompted is listed too — it goes with the question.
    await expect(dialog.getByRole('listitem')).toHaveCount(2);

    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByText('ui-delete-second-question')).toHaveCount(0);
    await expect(
      page.getByText('ui-delete-opening-question').first(),
    ).toBeVisible();

    // The server truncated the transcript as well, not just the local view.
    await page.reload();
    await expect(page.getByText('ui-delete-second-question')).toHaveCount(0);
    await expect(
      page.getByText('ui-delete-opening-question').first(),
    ).toBeVisible();
  });
});
