import fs from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures/api';
import {
  NEVER_CRON,
  oneOffCheckTime,
  postMonitor,
  readMonitor,
  seedMonitorProposal,
  seedWorkspace,
  waitForMonitorCheck,
} from '../utils/seed';
import { baseURL, uid, uniq } from '../utils/helpers';
import { eventsOfType, joinResponseText, streamChatUntil } from '../utils/sse';
import {
  MONITOR_SILENT_ANSWER,
  MONITOR_STATE_FILE,
  MONITOR_UPDATE_ANSWER,
  MONITOR_UPDATE_NARRATION,
} from '../../src/lib/providers/test';

const CHAT_FILES_ROOT = path.resolve('./e2e/.test-data/workspace-files/_chats');
const RETIMED = '0 4 29 2 *';

const createBody = (overrides: Record<string, unknown> = {}) => ({
  title: uniq('monitor'),
  prompt: 'Watch the launch.',
  cron: NEVER_CRON,
  timezone: 'UTC',
  chatModel: { provider: 'test', name: 'test-direct' },
  runFirstCheck: false,
  ...overrides,
});

async function getChat(request: APIRequestContext, chatId: string) {
  const res = await request.get(`/api/chats/${chatId}`);
  return { status: res.status(), body: res.ok() ? await res.json() : null };
}

async function listedChatIds(request: APIRequestContext, q?: string) {
  const res = await request.get(
    `/api/chats${q ? `?q=${encodeURIComponent(q)}` : '?limit=50'}`,
  );
  expect(res.status()).toBe(200);
  return ((await res.json()).chats as { id: string }[]).map((c) => c.id);
}

async function activeChatIds(request: APIRequestContext) {
  const res = await request.get('/api/chat/runs/active');
  return ((await res.json()).active as { chatId: string }[]).map(
    (r) => r.chatId,
  );
}

const patch = (
  request: APIRequestContext,
  id: string,
  data: Record<string, unknown>,
) => request.patch(`/api/monitors/${id}`, { data });

test.describe('/api/monitors create and read', () => {
  test('rejects invalid bodies with 400', async ({ request }) => {
    for (const data of [
      createBody({ title: undefined }),
      createBody({ cron: 'not a cron' }),
      createBody({ timezone: 'Mars/Base' }),
      createBody({ chatModel: 'test' }),
      createBody({ workspaceId: 'missing-workspace' }),
      createBody({ status: 'sleeping' }),
    ]) {
      const res = await request.post('/api/monitors', { data });
      expect(res.status(), JSON.stringify(data)).toBe(400);
      expect((await res.json()).error).toEqual(expect.any(String));
    }
  });

  test('creates a monitor with its main chat and default timezone', async ({
    request,
  }) => {
    const workspaceId = await seedWorkspace(request);
    const title = uniq('monitor');
    const res = await request.post('/api/monitors', {
      data: createBody({ title, timezone: undefined, workspaceId }),
      headers: { 'X-Timezone': 'Europe/Berlin' },
    });
    expect(res.status()).toBe(201);
    const { monitor, check } = await res.json();
    expect(check).toBeNull();
    expect(monitor).toMatchObject({
      title,
      prompt: 'Watch the launch.',
      cronExpression: NEVER_CRON,
      cadence: NEVER_CRON,
      timezone: 'Europe/Berlin',
      status: 'active',
      revision: 1,
      unread: false,
      running: false,
      lastCheckAt: null,
      workspaceId,
      workspace: { id: workspaceId, name: expect.any(String) },
    });

    const read = await request.get(`/api/monitors/${monitor.id}`);
    expect((await read.json()).monitor).toEqual(monitor);
    const list = await request.get('/api/monitors');
    expect((await list.json()).monitors).toContainEqual(monitor);

    // The main chat is a listed chat carrying its monitor.
    const { body } = await getChat(request, monitor.chatId);
    expect(body.chat).toMatchObject({
      title,
      monitorId: monitor.id,
      monitorRole: 'main',
      workspaceId,
    });
    const listed = await request.get(`/api/chats?workspaceId=${workspaceId}`);
    expect((await listed.json()).chats).toEqual([
      expect.objectContaining({ id: monitor.chatId, monitorId: monitor.id }),
    ]);
  });

  test('unknown monitors are 404', async ({ request }) => {
    expect((await request.get('/api/monitors/missing')).status()).toBe(404);
    expect((await patch(request, 'missing', { title: 'X' })).status()).toBe(
      404,
    );
    expect((await request.delete('/api/monitors/missing')).status()).toBe(404);
    expect((await request.post('/api/monitors/missing/check')).status()).toBe(
      404,
    );
    expect((await request.get('/api/monitors/missing/checks')).status()).toBe(
      404,
    );
    expect(
      (await request.get('/api/monitors/missing/revisions')).status(),
    ).toBe(404);
  });
});

test.describe('PATCH /api/monitors/[id]', () => {
  test('settings apply as a ui revision; title and models in place', async ({
    request,
  }) => {
    const { monitor } = await postMonitor(request);

    const res = await patch(request, monitor.id, {
      cron: RETIMED,
      timezone: 'America/New_York',
      expectedRevision: 1,
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).monitor).toMatchObject({
      cronExpression: RETIMED,
      timezone: 'America/New_York',
      revision: 2,
    });

    const renamed = await patch(request, monitor.id, {
      title: 'Renamed monitor',
      chatModel: { provider: 'test', name: 'test-monitor-silent' },
    });
    expect((await renamed.json()).monitor).toMatchObject({
      title: 'Renamed monitor',
      chatModel: { provider: 'test', name: 'test-monitor-silent' },
      revision: 2,
    });
    expect((await getChat(request, monitor.chatId)).body.chat.title).toBe(
      'Renamed monitor',
    );

    const revisions = await request.get(
      `/api/monitors/${monitor.id}/revisions`,
    );
    expect((await revisions.json()).revisions).toEqual([
      expect.objectContaining({
        revision: 2,
        cronExpression: RETIMED,
        timezone: 'America/New_York',
        actor: 'user',
        source: 'ui',
      }),
      expect.objectContaining({ revision: 1, source: 'create' }),
    ]);
  });

  test('refuses stale revisions and invalid settings', async ({ request }) => {
    const { monitor } = await postMonitor(request);
    expect(
      (
        await patch(request, monitor.id, { prompt: 'New', expectedRevision: 5 })
      ).status(),
    ).toBe(409);
    expect((await patch(request, monitor.id, { cron: 'bad' })).status()).toBe(
      400,
    );
    expect(
      (await patch(request, monitor.id, { timezone: 'Mars/Base' })).status(),
    ).toBe(400);
    expect((await patch(request, monitor.id, { title: ' ' })).status()).toBe(
      400,
    );
    expect(readMonitor(monitor.id)).toMatchObject({
      prompt: 'Watch the launch.',
      revision: 1,
    });
  });
});

test.describe('one-off checks', () => {
  test('the opt-in is a revisioned setting', async ({ request }) => {
    const { monitor } = await postMonitor(request, { oneOffChecks: true });
    expect(monitor).toMatchObject({ oneOffChecks: true, nextCheckAt: null });

    expect(
      (await patch(request, monitor.id, { oneOffChecks: 'yes' })).status(),
    ).toBe(400);
    const res = await patch(request, monitor.id, { oneOffChecks: false });
    expect((await res.json()).monitor).toMatchObject({
      oneOffChecks: false,
      revision: 2,
    });
  });

  test('a check schedules one, and cancelling clears it', async ({
    request,
  }) => {
    const at = oneOffCheckTime();
    const { monitor, check } = await postMonitor(request, {
      chatModel: 'test-monitor-schedule',
      prompt: `Report each final score.\nSCHEDULE:${at}`,
      oneOffChecks: true,
      runFirstCheck: true,
    });
    await waitForMonitorCheck(request, monitor.id, check!.checkId);

    const read = await request.get(`/api/monitors/${monitor.id}`);
    expect((await read.json()).monitor).toMatchObject({
      nextCheckAt: at,
      nextCheckReason: 'Scripted schedule.',
    });

    const cleared = await request.delete(
      `/api/monitors/${monitor.id}/next-check`,
    );
    expect(cleared.status()).toBe(200);
    expect((await cleared.json()).monitor).toMatchObject({
      nextCheckAt: null,
      nextCheckReason: null,
    });
    expect(
      (await request.delete('/api/monitors/missing/next-check')).status(),
    ).toBe(404);
  });

  test('a check cannot schedule one while they are off', async ({
    request,
  }) => {
    const { monitor, check } = await postMonitor(request, {
      chatModel: 'test-monitor-schedule',
      prompt: `Report each final score.\nSCHEDULE:${oneOffCheckTime()}`,
      runFirstCheck: true,
    });
    await waitForMonitorCheck(request, monitor.id, check!.checkId);

    const read = await request.get(`/api/monitors/${monitor.id}`);
    expect((await read.json()).monitor.nextCheckAt).toBeNull();
  });
});

test.describe('monitor checks', () => {
  test('a silent check writes storage and nothing to the main chat', async ({
    request,
  }) => {
    const title = uniq('silent-monitor');
    const { monitor, check } = await postMonitor(request, {
      chatModel: 'test-monitor-silent',
      title,
      runFirstCheck: true,
    });
    expect(check).toMatchObject({ status: 'running' });

    const row = await waitForMonitorCheck(request, monitor.id, check!.checkId);
    expect(row).toMatchObject({
      trigger: 'create',
      status: 'silent',
      outcomeReason: 'Nothing new.',
      noOutcome: false,
      filesChanged: [MONITOR_STATE_FILE],
      chatExists: true,
    });

    const { body: main } = await getChat(request, monitor.chatId);
    expect(main.messages).toEqual([]);
    const files = await request.get(`/api/chats/${monitor.chatId}/files`);
    expect((await files.json()).files).toEqual([
      expect.objectContaining({ name: MONITOR_STATE_FILE }),
    ]);
    const after = (
      await (await request.get(`/api/monitors/${monitor.id}`)).json()
    ).monitor;
    expect(after).toMatchObject({
      lastCheckStatus: 'silent',
      unread: false,
      running: false,
    });

    // The transcript opens by id for the check log, and nowhere else.
    const checkChatId = row.chatId as string;
    const { body: transcript } = await getChat(request, checkChatId);
    expect(transcript.chat).toMatchObject({
      monitorId: monitor.id,
      monitorRole: 'check',
    });
    expect(await listedChatIds(request)).not.toContain(checkChatId);
    const searched = await listedChatIds(request, title);
    expect(searched).toContain(monitor.chatId);
    expect(searched).not.toContain(checkChatId);
    const messageId = transcript.messages[0].id;
    expect((await request.get(`/api/messages/${messageId}`)).status()).toBe(
      404,
    );
  });

  test('a main-chat turn can explain a silent check from its transcript', async ({
    request,
  }) => {
    const { monitor, check } = await postMonitor(request, {
      chatModel: 'test-monitor-silent',
      runFirstCheck: true,
    });
    await waitForMonitorCheck(request, monitor.id, check!.checkId);

    const model = { provider: 'test', name: 'test-monitor-checks' };
    const events = await streamChatUntil(
      baseURL(),
      {
        message: {
          messageId: uid(),
          chatId: monitor.chatId,
          content: 'Why did the last check stay silent?',
        },
        focusMode: 'webSearch',
        files: [],
        chatModel: model,
        systemModel: model,
        selectedSystemPromptIds: [],
      },
      (evts) => evts.some((e) => e.type === 'messageEnd'),
    );

    expect(
      eventsOfType(events, 'tool_call_started').map((e) => e.data),
    ).toEqual([
      expect.objectContaining({
        toolType: 'monitor_checks',
        attrs: { action: 'list' },
      }),
      expect.objectContaining({
        toolType: 'monitor_checks',
        attrs: { action: 'read' },
      }),
    ]);
    // The model answers with what `read` returned: the check's outcome, its
    // answer, and the storage listing it saw, none of which was posted here.
    const answer = joinResponseText(events);
    expect(answer).toContain(check!.checkId);
    expect(answer).toContain('Nothing new.');
    expect(answer).toContain(MONITOR_SILENT_ANSWER);
    expect(answer).toContain('[monitor_ls]\n{"files":[]}');
    // A copy of the transcript in the main chat would outlive its retention.
    expect(eventsOfType(events, 'context_grew')).toEqual([]);
  });

  test('an update check posts to the main chat and marks it unread', async ({
    request,
  }) => {
    const { monitor } = await postMonitor(request, {
      chatModel: 'test-monitor-update',
    });
    const res = await request.post(`/api/monitors/${monitor.id}/check`);
    expect(res.status()).toBe(200);
    const { checkId, status } = await res.json();
    expect(status).toBe('running');

    const row = await waitForMonitorCheck(request, monitor.id, checkId);
    expect(row).toMatchObject({
      trigger: 'manual',
      status: 'update',
      outcomeReason: 'Something new happened.',
    });
    const { body: main } = await getChat(request, monitor.chatId);
    expect(main.messages).toHaveLength(1);
    expect(main.messages[0]).toMatchObject({ role: 'assistant' });
    expect(main.messages[0].content).toContain(MONITOR_UPDATE_ANSWER);
    expect(main.messages[0].content).not.toContain(MONITOR_UPDATE_NARRATION);
    expect(main.messages[0].content).toContain('```yaawc:monitor_check');
    const { body: transcript } = await getChat(request, row.chatId as string);
    expect(transcript.messages.at(-1).content).toContain(
      MONITOR_UPDATE_NARRATION,
    );
    expect(main.chat.lastRunViewed).toBe(0);

    const view = async () =>
      (await (await request.get(`/api/monitors/${monitor.id}`)).json()).monitor;
    expect(await view()).toMatchObject({
      unread: true,
      lastCheckStatus: 'update',
      lastUpdateAt: expect.any(String),
    });
    const active = await (await request.get('/api/chat/runs/active')).json();
    expect(active.monitorUnreadCount).toBeGreaterThanOrEqual(1);

    await request.post(`/api/chats/${monitor.chatId}/seen`);
    expect(await view()).toMatchObject({ unread: false });
  });

  test('check now is refused while a check runs and once paused', async ({
    request,
  }) => {
    const { monitor } = await postMonitor(request, { chatModel: 'test-slow' });
    const first = await request.post(`/api/monitors/${monitor.id}/check`);
    expect(first.status()).toBe(200);
    const { checkId } = await first.json();

    const second = await request.post(`/api/monitors/${monitor.id}/check`);
    expect(second.status()).toBe(409);
    expect((await second.json()).error).toBe('A check is already running.');
    expect(
      (await (await request.get(`/api/monitors/${monitor.id}`)).json()).monitor
        .running,
    ).toBe(true);

    // A live check is not a run the History/sidebar flare shows.
    const checks = await (
      await request.get(`/api/monitors/${monitor.id}/checks`)
    ).json();
    expect(await activeChatIds(request)).not.toContain(checks.checks[0].chatId);

    await waitForMonitorCheck(request, monitor.id, checkId);
    expect(
      (await patch(request, monitor.id, { status: 'paused' })).status(),
    ).toBe(200);
    const paused = await request.post(`/api/monitors/${monitor.id}/check`);
    expect(paused.status()).toBe(409);
    expect((await paused.json()).error).toBe('The monitor is paused.');
  });
});

test.describe('monitor proposals', () => {
  const url = (monitorId: string, proposalId: string) =>
    `/api/monitors/${monitorId}/proposals/${proposalId}`;

  test('accepting applies the change once', async ({ request }) => {
    const { monitor } = await postMonitor(request);
    const pid = seedMonitorProposal(monitor.id, { cronExpression: RETIMED });

    const read = await request.get(url(monitor.id, pid));
    expect(await read.json()).toMatchObject({
      proposal: { id: pid, status: 'pending', baseRevision: 1 },
      change: {
        from: { cronExpression: NEVER_CRON },
        to: { cronExpression: RETIMED },
      },
      cadence: { from: NEVER_CRON, to: RETIMED },
      currentRevision: 1,
    });

    const res = await request.post(url(monitor.id, pid), {
      data: { decision: 'accept' },
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({
      proposal: { status: 'accepted', resolvedAt: expect.any(String) },
      currentRevision: 2,
    });
    expect(readMonitor(monitor.id)).toMatchObject({
      cronExpression: RETIMED,
      revision: 2,
    });
    expect(readMonitor(monitor.id).revisions[1]).toMatchObject({
      actor: 'user',
      source: 'proposal_accept',
      reason: 'Scripted proposal.',
    });

    const again = await request.post(url(monitor.id, pid), {
      data: { decision: 'accept' },
    });
    expect(again.status()).toBe(409);
  });

  test('declining changes nothing', async ({ request }) => {
    const { monitor } = await postMonitor(request);
    const pid = seedMonitorProposal(monitor.id, { prompt: 'Something else' });
    const res = await request.post(url(monitor.id, pid), {
      data: { decision: 'decline' },
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).proposal.status).toBe('declined');
    expect(readMonitor(monitor.id)).toMatchObject({
      prompt: 'Watch the launch.',
      revision: 1,
    });
  });

  test('a proposal is stale once the monitor changed', async ({ request }) => {
    const { monitor } = await postMonitor(request);
    const pid = seedMonitorProposal(monitor.id, { cronExpression: RETIMED });
    await patch(request, monitor.id, { prompt: 'Edited meanwhile' });

    const res = await request.post(url(monitor.id, pid), {
      data: { decision: 'accept' },
    });
    expect(res.status()).toBe(409);
    expect(
      await (await request.get(url(monitor.id, pid))).json(),
    ).toMatchObject({ proposal: { status: 'stale' }, currentRevision: 2 });
    expect(readMonitor(monitor.id)).toMatchObject({
      cronExpression: NEVER_CRON,
      revision: 2,
    });
  });

  test('rejects bad decisions and unknown proposals', async ({ request }) => {
    const { monitor } = await postMonitor(request);
    const pid = seedMonitorProposal(monitor.id, { prompt: 'Other' });
    expect(
      (
        await request.post(url(monitor.id, pid), {
          data: { decision: 'maybe' },
        })
      ).status(),
    ).toBe(400);
    expect((await request.get(url(monitor.id, 'missing'))).status()).toBe(404);
  });
});

test.describe('POST /api/monitors/[id]/revisions/[rev]/revert', () => {
  test('undoes only the latest revision', async ({ request }) => {
    const { monitor } = await postMonitor(request);
    const revert = (rev: number) =>
      request.post(`/api/monitors/${monitor.id}/revisions/${rev}/revert`);

    expect((await revert(1)).status()).toBe(409);
    await patch(request, monitor.id, { prompt: 'Second' });
    await patch(request, monitor.id, { prompt: 'Third' });
    expect((await revert(2)).status()).toBe(409);

    const res = await revert(3);
    expect(res.status()).toBe(200);
    expect((await res.json()).monitor).toMatchObject({
      prompt: 'Second',
      revision: 4,
    });
    expect(readMonitor(monitor.id).revisions[3]).toMatchObject({
      revision: 4,
      actor: 'user',
      source: 'undo',
    });
  });
});

test.describe('DELETE /api/monitors/[id]', () => {
  test('deletes the monitor with its chats and storage', async ({
    request,
  }) => {
    const { monitor, check } = await postMonitor(request, {
      chatModel: 'test-monitor-silent',
      runFirstCheck: true,
    });
    const row = await waitForMonitorCheck(request, monitor.id, check!.checkId);
    const storageDir = path.join(CHAT_FILES_ROOT, monitor.chatId);
    expect(fs.existsSync(storageDir)).toBe(true);

    const res = await request.delete(`/api/monitors/${monitor.id}`);
    expect(res.status()).toBe(200);

    expect((await request.get(`/api/monitors/${monitor.id}`)).status()).toBe(
      404,
    );
    expect((await getChat(request, monitor.chatId)).status).toBe(404);
    expect((await getChat(request, row.chatId as string)).status).toBe(404);
    expect(
      (await request.get(`/api/chats/${monitor.chatId}/files`)).status(),
    ).toBe(404);
    expect(fs.existsSync(storageDir)).toBe(false);
  });
});
