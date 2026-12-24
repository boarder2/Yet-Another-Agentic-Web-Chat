import { seedChat, seedZoomableImage, setAnswerContent } from '../utils/seed';
import { capture, expect, test } from './capture';

// Copy this file to start a scenario. See README.md.
test('image in an answer', async ({ page, request }) => {
  const chatId = await seedChat(request, { content: 'Show me the chart' });
  const { imageUrl } = await seedZoomableImage(request);
  setAnswerContent(chatId, `Here it is.\n\n![Example chart](${imageUrl})`);

  await page.goto(`/c/${chatId}`);
  const image = page.getByRole('img', { name: 'Example chart' });
  await expect(image).toBeVisible();
  await capture(page, 'answer');

  await image.click();
  await expect(page.locator('.yarl__container img').first()).toBeVisible();
  await capture(page, 'viewer');
});
