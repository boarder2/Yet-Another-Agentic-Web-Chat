import { test, expect } from '../fixtures';
import { baseURL, uniq, uid } from '../utils/helpers';
import { streamChatUntil } from '../utils/sse';
import { cancelAwaitingRun } from '../utils/seed';

test.describe('scheduled task approval', () => {
  test('an agent-proposed schedule create applies on accept and lands under Automations', async ({
    page,
    request,
  }) => {
    const name = uniq('sched-tool');
    const chatId = uid();
    const messageId = uid();

    // Prompt the agent (via the scripted test model) to create the schedule;
    // stop reading once the run parks at the approval interrupt.
    const events = await streamChatUntil(
      baseURL(),
      {
        message: {
          messageId,
          chatId,
          content: `${name}|Summarize the day's top stories.|30 9 * * 1-5`,
        },
        focusMode: 'webSearch',
        files: [],
        chatModel: { provider: 'test', name: 'test-schedule-create' },
        systemModel: { provider: 'test', name: 'test-schedule-create' },
        selectedSystemPromptIds: [],
        workspaceId: null,
      },
      (evts) => evts.some((e) => e.type === 'schedule_change_pending'),
    );
    expect(events.some((e) => e.type === 'schedule_change_pending')).toBe(true);

    let schedule: { id: string; workflowId: string } | null = null;
    let accepted = false;
    try {
      await page.goto(`/c/${chatId}`);

      // The approval widget states the proposal before anything is written.
      const panel = page.locator('[data-approval-panel]');
      await expect(panel).toBeVisible();
      await expect(panel.getByText('Create scheduled task')).toBeVisible();
      await expect(panel.getByText(name, { exact: true })).toBeVisible();
      await expect(panel.getByText(/weekdays 09:30/)).toBeVisible();

      await panel.getByRole('button', { name: 'Accept' }).click();
      accepted = true;

      // The chat message records a rich tool-call widget for the change.
      const widget = page.locator('[data-execution]', {
        hasText: 'Creating scheduled task',
      });
      await expect(widget).toBeVisible();
      await expect(widget).toContainText(name);
      await expect(widget).toContainText(/weekdays 09:30/);
      // …and the accepted approval resolves the pending widget (spinner gone).
      await expect(widget.locator('.animate-spin')).toHaveCount(0, {
        timeout: 15_000,
      });

      // The schedule is persisted, linked to its dedicated workflow…
      await expect
        .poll(async () => {
          const rows = (await (
            await request.get('/api/schedules')
          ).json()) as Array<{ id: string; label: string; workflowId: string }>;
          const row = rows.find((r) => r.label === name);
          schedule = row ? { id: row.id, workflowId: row.workflowId } : null;
          return schedule !== null;
        })
        .toBe(true);

      // …and appears as one conceptual scheduled task under /automations.
      await page.goto('/automations/scheduled');
      const row = page.locator(`[data-schedule-id="${schedule!.id}"]`);
      await expect(row).toBeVisible({ timeout: 15_000 });
      // Title cell plus the backing workflow's name — one conceptual task.
      await expect(
        row.locator('[data-list-row-title]', { hasText: name }),
      ).toBeVisible();
    } finally {
      // Don't leak the parked run or the instance-wide schedule+workflow.
      if (!accepted) {
        await cancelAwaitingRun(request, { chatId, messageId });
      }
      const workflows = (await (
        await request.get('/api/workflows')
      ).json()) as Array<{ id: string; name: string }>;
      const created = workflows.find((w) => w.name === name);
      if (created) {
        await request.delete(`/api/workflows/${created.id}`);
      }
    }
  });
});
