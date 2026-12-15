import { test, expect } from '../fixtures';
import { baseURL, uid, uniq } from '../utils/helpers';
import { streamChatUntil } from '../utils/sse';
import {
  NEVER_CRON,
  readMonitor,
  seedMonitor,
  waitForMonitorCheck,
} from '../utils/seed';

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

  test('the card shows the new monitor and Accept creates it', async ({
    page,
    request,
  }) => {
    const title = uniq('chat-monitor');
    const chatId = uid();
    const model = { provider: 'test', name: 'test-monitor-create' };
    await streamChatUntil(
      baseURL(),
      {
        message: {
          messageId: uid(),
          chatId,
          content: `${title}|Report launch date changes.|${NEVER_CRON}`,
        },
        focusMode: 'webSearch',
        files: [],
        chatModel: model,
        systemModel: model,
        selectedSystemPromptIds: [],
      },
      (evts) => evts.some((e) => e.type === 'monitor_change_pending'),
    );

    await page.goto(`/c/${chatId}`);
    const panel = page.locator('[data-approval-panel]');
    await expect(panel.getByText('Create monitor')).toBeVisible();
    await expect(panel.getByText(title)).toBeVisible();
    await expect(panel.getByText(NEVER_CRON, { exact: false })).toBeVisible();
    await expect(panel.getByText('Report launch date changes.')).toBeVisible();

    await panel.getByRole('button', { name: 'Accept' }).click();

    const widget = page.locator('[data-execution]', {
      hasText: 'Creating monitor',
    });
    const link = widget.getByRole('link', { name: /Open monitor/ });
    await expect(link).toBeVisible({ timeout: 15_000 });
    const { monitors } = await (await request.get('/api/monitors')).json();
    const monitor = (
      monitors as Array<{ id: string; title: string; chatId: string }>
    ).find((m) => m.title === title)!;
    await expect(link).toHaveAttribute('href', `/c/${monitor.chatId}`);

    const { checks } = await (
      await request.get(`/api/monitors/${monitor.id}/checks`)
    ).json();
    await waitForMonitorCheck(request, monitor.id, checks[0].id);
    await request.delete(`/api/monitors/${monitor.id}`);
  });
});
