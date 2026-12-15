import { test, expect, type APIRequestContext } from '../fixtures/api';
import {
  bumpMonitorRevision,
  NEVER_CRON,
  readMonitor,
  seedMonitor,
  seedMonitorCheckChat,
  seedWorkspace,
  waitForMonitorCheck,
} from '../utils/seed';
import {
  collectSseEvents,
  eventsOfType,
  joinResponseText,
  streamChatUntil,
  type ChatEvent,
} from '../utils/sse';
import { baseURL, uid, uniq } from '../utils/helpers';

// Valid cadences that never fire during a test run (Feb 29 only). A re-time
// is never a reduction, so changing one into the other needs approval.
const CRON = '0 3 29 2 *';
const RETIMED = '0 4 29 2 *';

const turnBody = (chatId: string, messageId: string) => ({
  message: { messageId, chatId, content: 'Apply the scripted change.' },
  focusMode: 'webSearch',
  files: [],
  chatModel: { provider: 'test', name: 'test-monitor-change' },
  systemModel: { provider: 'test', name: 'test-monitor-change' },
  selectedSystemPromptIds: [],
});

/** Start a main-chat turn and read it until the change approval is pending. */
async function startAwaitingChange(chatId: string) {
  const messageId = uid();
  const events = await streamChatUntil(
    baseURL(),
    turnBody(chatId, messageId),
    (evts) => evts.some((e) => e.type === 'monitor_change_pending'),
  );
  const [pending] = eventsOfType(events, 'monitor_change_pending');
  if (!pending) throw new Error('monitor_change_pending never arrived');
  return {
    messageId,
    approvalId: (pending.data as { approvalId: string }).approvalId,
    pending: pending.data as Record<string, unknown>,
  };
}

/** Resume the paused turn and read it to the end. */
async function resume(
  request: APIRequestContext,
  approvalId: string,
  messageId: string,
  response: Record<string, unknown>,
): Promise<ChatEvent[]> {
  const res = await request.post('/api/chat/runs/resume', {
    data: { approvalId, response },
  });
  expect(res.status()).toBe(200);
  return collectSseEvents(
    await request.get(`/api/chat/runs/${messageId}/stream`),
  );
}

const scriptedPrompt = (script: string) =>
  `Watch the launch.\nSCRIPT:${script}`;

test.describe('monitor change approvals in the main chat', () => {
  test('an accepted change applies as the user with a new revision', async ({
    request,
  }) => {
    const { monitorId, chatId } = seedMonitor({
      prompt: scriptedPrompt(`${RETIMED}|||`),
      cronExpression: CRON,
      title: 'Launch watch',
    });

    const { messageId, approvalId, pending } =
      await startAwaitingChange(chatId);
    expect(pending).toMatchObject({
      op: 'change',
      monitorId,
      title: 'Launch watch',
      reason: 'Scripted change.',
      change: {
        from: { cronExpression: CRON },
        to: { cronExpression: RETIMED },
      },
      cadence: { from: CRON, to: RETIMED },
    });
    // Nothing applies while the approval waits.
    expect(readMonitor(monitorId).revision).toBe(1);

    const events = await resume(request, approvalId, messageId, {
      decision: 'accept',
    });
    expect(eventsOfType(events, 'monitor_change_answered')).toHaveLength(1);
    expect(joinResponseText(events)).toContain(
      "Applied with the user's approval",
    );

    const monitor = readMonitor(monitorId);
    expect(monitor).toMatchObject({ cronExpression: RETIMED, revision: 2 });
    expect(monitor.revisions).toEqual([
      expect.objectContaining({ revision: 1, source: 'create' }),
      {
        revision: 2,
        cronExpression: RETIMED,
        status: 'active',
        actor: 'user',
        source: 'chat_approval',
        reason: 'Scripted change.',
      },
    ]);
  });

  test('a declined change applies nothing', async ({ request }) => {
    const { monitorId, chatId } = seedMonitor({
      prompt: scriptedPrompt(`${RETIMED}|||`),
      cronExpression: CRON,
    });
    const { messageId, approvalId } = await startAwaitingChange(chatId);

    const events = await resume(request, approvalId, messageId, {
      decision: 'reject',
      freeformText: 'Keep the old time',
    });

    expect(joinResponseText(events)).toContain(
      'The user declined the change: Keep the old time. Nothing was applied.',
    );
    const monitor = readMonitor(monitorId);
    expect(monitor).toMatchObject({ cronExpression: CRON, revision: 1 });
    expect(monitor.revisions).toHaveLength(1);
  });

  test('accepting after the monitor changed is rejected as stale', async ({
    request,
  }) => {
    const { monitorId, chatId } = seedMonitor({
      prompt: scriptedPrompt(`${RETIMED}|||`),
      cronExpression: CRON,
      title: 'Stale watch',
    });
    const { messageId, approvalId } = await startAwaitingChange(chatId);
    bumpMonitorRevision(monitorId);

    const events = await resume(request, approvalId, messageId, {
      decision: 'accept',
    });

    expect(eventsOfType(events, 'monitor_change_stale')).toEqual([
      expect.objectContaining({
        data: {
          approvalId,
          reason:
            'Monitor "Stale watch" changed since the change was proposed.',
        },
      }),
    ]);
    expect(joinResponseText(events)).toContain('Nothing was applied');
    expect(readMonitor(monitorId)).toMatchObject({
      cronExpression: CRON,
      revision: 2,
    });
    const pending = await request.get(
      `/api/approvals/pending?chatId=${chatId}`,
    );
    expect((await pending.json()).pending).toEqual([]);
  });

  test('a reducing change applies at once with a notice', async ({
    request,
  }) => {
    const { monitorId, chatId } = seedMonitor({
      prompt: scriptedPrompt('||paused|'),
      cronExpression: CRON,
    });
    const messageId = uid();

    const events = await streamChatUntil(
      baseURL(),
      turnBody(chatId, messageId),
      (evts) => evts.some((e) => e.type === 'messageEnd'),
    );

    expect(eventsOfType(events, 'monitor_change_pending')).toEqual([]);
    expect(joinResponseText(events)).toContain('Applied');
    const monitor = readMonitor(monitorId);
    expect(monitor).toMatchObject({ status: 'paused', revision: 2 });
    expect(monitor.revisions[1]).toMatchObject({
      actor: 'agent',
      source: 'interactive_auto',
      reason: 'Scripted change.',
    });
    const chat = await (await request.get(`/api/chats/${chatId}`)).json();
    expect(
      (chat.messages as Array<{ content: string }>).filter((m) =>
        m.content.includes('```yaawc:monitor_notice\n'),
      ),
    ).toHaveLength(1);
  });

  test('a check chat cannot be continued', async ({ request }) => {
    const { monitorId } = seedMonitor({
      prompt: 'Watch the launch.',
      cronExpression: CRON,
    });
    const checkChatId = seedMonitorCheckChat(monitorId);

    const res = await request.post('/api/chat', {
      data: turnBody(checkChatId, uid()),
    });

    expect(res.status()).toBe(403);
    expect(await res.json()).toEqual({
      error: 'A monitor check transcript cannot be continued.',
    });
  });
});

test.describe('creating a monitor from chat', () => {
  const CREATE_MODEL = { provider: 'test', name: 'test-monitor-create' };

  /** Ask `test-monitor-create` for a monitor and read until it awaits approval. */
  async function startAwaitingCreate(
    title: string,
    workspaceId: string | null,
  ) {
    const messageId = uid();
    const events = await streamChatUntil(
      baseURL(),
      {
        message: {
          messageId,
          chatId: uid(),
          content: `${title}|Report launch date changes.|${NEVER_CRON}`,
        },
        focusMode: 'webSearch',
        files: [],
        chatModel: CREATE_MODEL,
        systemModel: CREATE_MODEL,
        selectedSystemPromptIds: [],
        workspaceId,
      },
      (evts) => evts.some((e) => e.type === 'monitor_change_pending'),
    );
    const [pending] = eventsOfType(events, 'monitor_change_pending');
    if (!pending) throw new Error('monitor_change_pending never arrived');
    return {
      messageId,
      approvalId: (pending.data as { approvalId: string }).approvalId,
      pending: pending.data as Record<string, unknown>,
    };
  }

  const monitorTitled = async (request: APIRequestContext, title: string) => {
    const { monitors } = (await (
      await request.get('/api/monitors')
    ).json()) as {
      monitors: Array<Record<string, unknown> & { id: string; title: string }>;
    };
    return monitors.find((m) => m.title === title);
  };

  test("an accepted create makes the monitor in the chat's workspace and starts its first check", async ({
    request,
  }) => {
    const workspaceId = await seedWorkspace(request);
    const title = uniq('chat-monitor');

    const { messageId, approvalId, pending } = await startAwaitingCreate(
      title,
      workspaceId,
    );
    expect(pending).toMatchObject({
      op: 'create',
      title,
      prompt: 'Report launch date changes.',
      cronExpression: NEVER_CRON,
      cadence: expect.any(String),
      timezone: expect.stringMatching(/.+/),
      chatModel: CREATE_MODEL,
      workspaceId,
    });
    // Nothing exists while the approval waits.
    expect(await monitorTitled(request, title)).toBeUndefined();

    const events = await resume(request, approvalId, messageId, {
      decision: 'accept',
    });
    expect(eventsOfType(events, 'monitor_change_answered')).toHaveLength(1);

    const monitor = await monitorTitled(request, title);
    expect(monitor).toMatchObject({
      prompt: 'Report launch date changes.',
      cronExpression: NEVER_CRON,
      timezone: pending.timezone,
      status: 'active',
      revision: 1,
      chatModel: CREATE_MODEL,
      systemModel: CREATE_MODEL,
      workspaceId,
    });
    const mainChatId = monitor!.chatId as string;
    expect(joinResponseText(events)).toContain(
      `Monitor chat: /workspaces/${workspaceId}/c/${mainChatId}`,
    );
    const { chat } = await (
      await request.get(`/api/chats/${mainChatId}`)
    ).json();
    expect(chat).toMatchObject({
      workspaceId,
      monitorId: monitor!.id,
      monitorRole: 'main',
    });
    expect(readMonitor(monitor!.id).revisions).toEqual([
      expect.objectContaining({ actor: 'user', source: 'create' }),
    ]);

    const { checks } = await (
      await request.get(`/api/monitors/${monitor!.id}/checks`)
    ).json();
    expect(checks).toEqual([expect.objectContaining({ trigger: 'create' })]);
    // The check cannot manage monitors headlessly and sets no outcome.
    expect(
      await waitForMonitorCheck(request, monitor!.id, checks[0].id),
    ).toMatchObject({ status: 'silent' });

    expect(
      (await request.delete(`/api/monitors/${monitor!.id}`)).status(),
    ).toBe(200);
  });

  test('a declined create makes nothing', async ({ request }) => {
    const title = uniq('chat-monitor');
    const { messageId, approvalId } = await startAwaitingCreate(title, null);

    const events = await resume(request, approvalId, messageId, {
      decision: 'reject',
      freeformText: 'Not now',
    });

    expect(joinResponseText(events)).toContain(
      'The user declined the new monitor: Not now. Nothing was applied.',
    );
    expect(await monitorTitled(request, title)).toBeUndefined();
  });
});
