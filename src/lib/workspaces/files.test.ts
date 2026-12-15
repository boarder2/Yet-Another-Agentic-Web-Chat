import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import * as schema from '@/lib/db/schema';
import type { FileScope } from './types';

const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
const dataDir = mkdtempSync(join(tmpdir(), 'yaawc-scoped-files-'));

let files: typeof import('./files');
let paths: typeof import('./paths');
let deleteChatWithOrphanCleanup: typeof import('@/lib/retention/deleteChat').deleteChatWithOrphanCleanup;

const WS: FileScope = {
  kind: 'workspace',
  id: '11111111-1111-4111-8111-111111111111',
};
const CHAT: FileScope = { kind: 'chat', id: 'monitor-main-chat' };

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dataDir);
  vi.doMock('@/lib/db', () => ({ default: testDb, sqlite }));
  vi.doMock('@/lib/runs/runHub', () => ({
    getRunByChatId: () => undefined,
    evictByChatId: () => {},
  }));
  vi.doMock('@/lib/runs/checkpointer', () => ({
    deleteCheckpoint: async () => {},
  }));
  vi.doMock('@/lib/history/service', () => ({ deleteForChat: () => {} }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  files = await import('./files');
  paths = await import('./paths');
  ({ deleteChatWithOrphanCleanup } =
    await import('@/lib/retention/deleteChat'));
});

afterAll(() => {
  sqlite.close();
  rmSync(dataDir, { recursive: true, force: true });
  vi.doUnmock('@/lib/db');
  vi.doUnmock('@/lib/runs/runHub');
  vi.doUnmock('@/lib/runs/checkpointer');
  vi.doUnmock('@/lib/history/service');
  vi.unstubAllEnvs();
});

beforeEach(() => {
  testDb.delete(schema.workspaceFiles).run();
});

const create = (scope: FileScope, name: string, text: string) =>
  files.createFile({ scope, name, bytes: Buffer.from(text) });

describe('chat-scoped files', () => {
  it('stores exactly one owner and keeps the blob under the chats tree', async () => {
    const row = await create(CHAT, 'state.md', 'v1');
    expect(row).toMatchObject({ chatId: CHAT.id, workspaceId: null });
    expect(
      existsSync(join(dataDir, 'workspace-files', '_chats', CHAT.id, row.id)),
    ).toBe(true);
  });

  it('rejects a stale write with the winning sha', async () => {
    const row = await create(CHAT, 'state.md', 'v1');
    const won = await files.replaceFile({
      scope: CHAT,
      fileId: row.id,
      bytes: Buffer.from('v2'),
      expectedSha: row.sha256,
    });
    const lost = files.replaceFile({
      scope: CHAT,
      fileId: row.id,
      bytes: Buffer.from('v3'),
      expectedSha: row.sha256,
    });
    await expect(lost).rejects.toMatchObject({
      name: 'ConflictError',
      currentSha: won!.sha256,
    });
    expect((await files.readFileBytes(CHAT, row.id))!.bytes.toString()).toBe(
      'v2',
    );
  });

  it('deletes only the version it was told to', async () => {
    const row = await create(CHAT, 'seen.json', '[]');
    await expect(
      files.deleteFile(CHAT, row.id, 'f'.repeat(64)),
    ).rejects.toMatchObject({ currentSha: row.sha256 });
    expect(await files.deleteFile(CHAT, row.id, row.sha256)).toBe(true);
    expect(await files.getFile(CHAT, row.id)).toBeNull();
  });

  it('never reads across scopes', async () => {
    const chatRow = await create(CHAT, 'same.md', 'chat');
    const wsRow = await create(WS, 'same.md', 'workspace');

    expect((await files.listFiles(WS)).map((f) => f.id)).toEqual([wsRow.id]);
    expect((await files.listFiles(CHAT)).map((f) => f.id)).toEqual([
      chatRow.id,
    ]);
    expect(await files.getFile(WS, chatRow.id)).toBeNull();
    expect(await files.getFile(CHAT, wsRow.id)).toBeNull();
    expect(await files.readFileBytes(WS, chatRow.id)).toBeNull();
    expect((await files.getFileByName(CHAT, 'same.md'))!.id).toBe(chatRow.id);
    expect(await files.deleteFile(WS, chatRow.id)).toBe(false);
    await expect(
      files.replaceFile({
        scope: WS,
        fileId: chatRow.id,
        bytes: Buffer.from('x'),
        expectedSha: chatRow.sha256,
      }),
    ).resolves.toBeNull();
  });

  it('leaves chat files alone when a workspace loses its files', async () => {
    const chatRow = await create(CHAT, 'state.md', 'chat');
    await create(WS, 'notes.md', 'ws');

    files.deleteScopeFiles(WS);

    expect(existsSync(paths.scopeDir(WS))).toBe(false);
    expect(await files.listFiles(WS)).toEqual([]);
    expect(await files.getFile(CHAT, chatRow.id)).not.toBeNull();
    expect(existsSync(paths.scopeDir(CHAT))).toBe(true);
  });

  it('goes with its chat', async () => {
    const other: FileScope = { kind: 'chat', id: 'other-chat' };
    await create(CHAT, 'state.md', 'chat');
    const kept = await create(other, 'state.md', 'other');

    deleteChatWithOrphanCleanup(CHAT.id);

    expect(await files.listFiles(CHAT)).toEqual([]);
    expect(existsSync(paths.scopeDir(CHAT))).toBe(false);
    expect(await files.getFile(other, kept.id)).not.toBeNull();
  });

  it('skips the tree for a chat id that could never own files', () => {
    expect(() => files.deleteChatFiles('../escape')).not.toThrow();
  });
});
