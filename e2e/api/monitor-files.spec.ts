import fs from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '../fixtures/api';
import {
  postMonitor,
  seedChat,
  seedMonitorCheckChat,
  seedWorkspace,
  seedWorkspaceFile,
} from '../utils/seed';

// Monitor storage lives under the main chat's id, beside workspace files.
const CHAT_FILES_ROOT = path.resolve('./e2e/.test-data/workspace-files/_chats');

const base = (chatId: string) => `/api/chats/${chatId}/files`;

async function createFile(
  request: APIRequestContext,
  chatId: string,
  name: string,
  content: string,
) {
  const res = await request.post(base(chatId), { data: { name, content } });
  expect(res.status()).toBe(200);
  return (await res.json()).file as { id: string; sha256: string };
}

test.describe('monitor storage files', () => {
  test('list, read, replace with CAS, and delete', async ({ request }) => {
    const { monitor } = await postMonitor(request);
    const chatId = monitor.chatId;
    const file = await createFile(request, chatId, 'state.md', 'v1');
    expect(fs.existsSync(path.join(CHAT_FILES_ROOT, chatId, file.id))).toBe(
      true,
    );

    const list = await request.get(base(chatId));
    expect((await list.json()).files).toEqual([
      expect.objectContaining({ id: file.id, name: 'state.md', chatId }),
    ]);
    const read = await request.get(`${base(chatId)}/${file.id}`);
    expect(await read.json()).toMatchObject({ content: 'v1', isBinary: false });
    const raw = await request.get(`${base(chatId)}/${file.id}?raw=true`);
    expect(await raw.text()).toBe('v1');

    const noSha = await request.put(`${base(chatId)}/${file.id}`, {
      data: { content: 'v2' },
    });
    expect(noSha.status()).toBe(400);

    const saved = await request.put(`${base(chatId)}/${file.id}`, {
      data: { content: 'v2', expectedSha: file.sha256 },
    });
    expect(saved.status()).toBe(200);
    const current = (await saved.json()).file.sha256;

    const stale = await request.put(`${base(chatId)}/${file.id}`, {
      data: { content: 'v3', expectedSha: file.sha256 },
    });
    expect(stale.status()).toBe(409);
    expect((await stale.json()).currentSha).toBe(current);
    expect(
      (await (await request.get(`${base(chatId)}/${file.id}`)).json()).content,
    ).toBe('v2');

    const dup = await request.post(base(chatId), {
      data: { name: 'state.md', content: 'again' },
    });
    expect(dup.status()).toBe(409);

    expect((await request.delete(`${base(chatId)}/${file.id}`)).status()).toBe(
      200,
    );
    expect((await (await request.get(base(chatId))).json()).files).toEqual([]);
  });

  test('stay apart from the workspace files of a workspace monitor', async ({
    request,
  }) => {
    const workspaceId = await seedWorkspace(request);
    const { monitor } = await postMonitor(request, { workspaceId });
    const wsFileId = await seedWorkspaceFile(request, workspaceId, {
      name: 'notes.md',
      content: 'workspace',
    });
    const monitorFile = await createFile(
      request,
      monitor.chatId,
      'notes.md',
      'monitor',
    );

    const monitorList = await (await request.get(base(monitor.chatId))).json();
    expect(monitorList.files.map((f: { id: string }) => f.id)).toEqual([
      monitorFile.id,
    ]);
    const wsList = await (
      await request.get(`/api/workspaces/${workspaceId}/files`)
    ).json();
    expect(wsList.files.map((f: { id: string }) => f.id)).toEqual([wsFileId]);

    // Neither scope reaches the other's file by id.
    expect(
      (await request.get(`${base(monitor.chatId)}/${wsFileId}`)).status(),
    ).toBe(404);
    expect(
      (
        await request.get(
          `/api/workspaces/${workspaceId}/files/${monitorFile.id}`,
        )
      ).status(),
    ).toBe(404);
    expect(
      (await request.delete(`${base(monitor.chatId)}/${wsFileId}`)).status(),
    ).toBe(404);
  });

  test('only a monitor main chat owns files', async ({ request }) => {
    const plainChat = await seedChat(request);
    const { monitor } = await postMonitor(request);
    const checkChat = seedMonitorCheckChat(monitor.id);

    for (const chatId of [plainChat, checkChat, 'missing-chat']) {
      expect((await request.get(base(chatId))).status(), chatId).toBe(404);
      const create = await request.post(base(chatId), {
        data: { name: 'x.md', content: 'x' },
      });
      expect(create.status(), chatId).toBe(404);
    }
  });
});
