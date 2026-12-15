import { test, expect } from '../fixtures';
import { baseURL, uid } from '../utils/helpers';
import { streamChatUntil } from '../utils/sse';
import { readMonitor, seedMonitor } from '../utils/seed';

test.describe('monitor change approval', () => {
  test('the card shows the proposed change and Accept applies it', async ({
    page,
  }) => {
    // Feb 29 cadences never fire during the run; a re-time needs approval.
    const { monitorId, chatId } = seedMonitor({
      title: 'Launch watch',
      prompt: 'Watch the launch.\nSCRIPT:0 4 29 2 *|||Watch the landing.',
      cronExpression: '0 3 29 2 *',
    });
    await streamChatUntil(
      baseURL(),
      {
        message: { messageId: uid(), chatId, content: 'Change it.' },
        focusMode: 'webSearch',
        files: [],
        chatModel: { provider: 'test', name: 'test-monitor-change' },
        systemModel: { provider: 'test', name: 'test-monitor-change' },
        selectedSystemPromptIds: [],
      },
      (evts) => evts.some((e) => e.type === 'monitor_change_pending'),
    );

    await page.goto(`/c/${chatId}`);
    const panel = page.locator('[data-approval-panel]');
    await expect(panel.getByText('Change monitor')).toBeVisible();
    await expect(panel.getByText('Launch watch')).toBeVisible();
    await expect(panel.getByText('Scripted change.')).toBeVisible();
    await expect(panel.getByText('0 3 29 2 *')).toBeVisible();
    await expect(panel.getByText(/→ 0 4 29 2 \*/)).toBeVisible();
    await expect(
      panel.getByText('Watch the landing.', { exact: true }),
    ).toBeVisible();

    await panel.getByRole('button', { name: 'Accept' }).click();

    await expect
      .poll(() => readMonitor(monitorId).revision, { timeout: 15_000 })
      .toBe(2);
    expect(readMonitor(monitorId)).toMatchObject({
      prompt: 'Watch the landing.',
      cronExpression: '0 4 29 2 *',
    });
    await expect(panel).toHaveCount(0);
  });
});
