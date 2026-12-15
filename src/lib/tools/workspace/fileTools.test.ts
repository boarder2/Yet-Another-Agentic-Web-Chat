import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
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
import type { AgentEmitEvent } from '@/lib/streaming/events';
import type { FileScope } from '@/lib/workspaces/types';

const interrupt = vi.hoisted(() => vi.fn());
vi.mock('@langchain/langgraph', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@langchain/langgraph')>()),
  interrupt,
}));

const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
const dataDir = mkdtempSync(join(tmpdir(), 'yaawc-file-tools-'));

let tools: typeof import('./index');
let files: typeof import('@/lib/workspaces/files');

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const MAIN_CHAT = 'monitor-main-chat';
const WS: FileScope = { kind: 'workspace', id: WORKSPACE_ID };
const CHAT: FileScope = { kind: 'chat', id: MAIN_CHAT };

beforeAll(async () => {
  vi.stubEnv('DATA_DIR', dataDir);
  vi.doMock('@/lib/db', () => ({ default: testDb, sqlite }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  tools = await import('./index');
  files = await import('@/lib/workspaces/files');
  testDb
    .insert(schema.workspaces)
    .values({ id: WORKSPACE_ID, name: 'WS' })
    .run();
});

afterAll(() => {
  sqlite.close();
  rmSync(dataDir, { recursive: true, force: true });
  vi.doUnmock('@/lib/db');
  vi.unstubAllEnvs();
});

let events: AgentEmitEvent[];
let emitter: EventEmitter;

beforeEach(() => {
  testDb.delete(schema.workspaceFiles).run();
  interrupt.mockReset();
  events = [];
  emitter = new EventEmitter();
  emitter.on('stream_event', (e: AgentEmitEvent) => events.push(e));
});

type Invokable = {
  name: string;
  invoke(input: unknown, config: unknown): Promise<unknown>;
};

/** Monitor tools resolve their chat the way a check resolves its main chat. */
const monitor = () =>
  tools.fileTools(
    tools.monitorFamily((ctx) => (ctx as { mainChatId?: string }).mainChatId),
    { visionCapable: false },
  ) as unknown as Invokable[];
const workspace = () =>
  tools.fileTools(tools.workspaceFamily, {
    visionCapable: false,
  }) as unknown as Invokable[];

async function call(
  family: Invokable[],
  name: string,
  args: Record<string, unknown>,
  context: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const tool = family.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  const result = (await tool.invoke(
    { type: 'tool_call', name, id: 'call-1', args },
    {
      context: {
        emitter,
        runId: 'run-1',
        interactiveSession: false,
        workspaceId: WORKSPACE_ID,
        mainChatId: MAIN_CHAT,
        ...context,
      },
      toolCallId: 'call-1',
    },
  )) as
    | string
    | { content?: unknown; update?: { messages?: { content: unknown }[] } };
  const content =
    typeof result === 'string'
      ? result
      : (result.update?.messages?.[0]?.content ?? result.content);
  return JSON.parse(String(content));
}

describe('file tool families', () => {
  it('keeps the workspace tool surface', () => {
    expect(workspace().map((t) => t.name)).toEqual([
      'workspace_ls',
      'workspace_grep',
      'workspace_read',
      'workspace_edit',
      'workspace_create_file',
    ]);
    expect(monitor().map((t) => t.name)).toEqual([
      'monitor_ls',
      'monitor_grep',
      'monitor_read',
      'monitor_edit',
      'monitor_create_file',
      'monitor_delete_file',
    ]);
  });

  it('writes monitor storage headlessly, without approval', async () => {
    const created = await call(monitor(), 'monitor_create_file', {
      file: 'state.md',
      content: 'seen: a',
    });
    expect(created).toMatchObject({ ok: true });

    const edited = await call(monitor(), 'monitor_edit', {
      file: 'state.md',
      oldString: 'a',
      newString: 'a, b',
    });
    expect(edited).toMatchObject({ ok: true, file: 'state.md' });

    expect(interrupt).not.toHaveBeenCalled();
    const row = await files.getFileByName(CHAT, 'state.md');
    expect((await files.readFileBytes(CHAT, row!.id))!.bytes.toString()).toBe(
      'seen: a, b',
    );
    expect(events).toEqual([
      {
        type: 'workspace_file_changed',
        data: { scope: CHAT, file: 'state.md', action: 'create' },
      },
      {
        type: 'workspace_file_changed',
        data: { scope: CHAT, file: 'state.md', action: 'edit' },
      },
    ]);
  });

  it('still requires an interactive session for workspace writes', async () => {
    expect(
      await call(workspace(), 'workspace_create_file', {
        file: 'notes.md',
        content: 'x',
      }),
    ).toMatchObject({ error: 'interactive_only' });
  });

  it('still asks before writing workspace files', async () => {
    interrupt.mockReturnValue({ decision: 'reject' });
    const result = await call(
      workspace(),
      'workspace_create_file',
      { file: 'notes.md', content: 'x' },
      { interactiveSession: true },
    );
    expect(result).toMatchObject({ error: 'rejected_by_user' });
    expect(interrupt).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'workspace_create',
        payload: expect.objectContaining({ workspaceId: WORKSPACE_ID }),
      }),
    );
    expect(await files.listFiles(WS)).toEqual([]);
  });

  it('never reads across scopes', async () => {
    await files.createFile({
      scope: CHAT,
      name: 'chat.md',
      bytes: Buffer.from('chat secret'),
    });
    await files.createFile({
      scope: WS,
      name: 'ws.md',
      bytes: Buffer.from('workspace secret'),
    });

    expect(
      await call(workspace(), 'workspace_read', { file: 'chat.md' }),
    ).toEqual({ error: 'file_not_found' });
    expect(await call(monitor(), 'monitor_read', { file: 'ws.md' })).toEqual({
      error: 'file_not_found',
    });
    expect(
      await call(workspace(), 'workspace_grep', { pattern: 'secret' }),
    ).toEqual({
      matches: [{ file: 'ws.md', line: 1, snippet: 'workspace secret' }],
    });
    expect(
      await call(monitor(), 'monitor_grep', { pattern: 'secret' }),
    ).toEqual({
      matches: [{ file: 'chat.md', line: 1, snippet: 'chat secret' }],
    });
    const listed = (await call(monitor(), 'monitor_ls', {})) as {
      files: { name: string; sha256: string }[];
    };
    expect(listed.files.map((f) => f.name)).toEqual(['chat.md']);
    expect(listed.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    const wsListed = (await call(workspace(), 'workspace_ls', {})) as {
      files: Record<string, unknown>[];
    };
    expect(wsListed.files.map((f) => f.name)).toEqual(['ws.md']);
    expect(wsListed.files[0]).not.toHaveProperty('sha256');
  });

  it('deletes monitor files against the sha the agent saw', async () => {
    const row = await files.createFile({
      scope: CHAT,
      name: 'old.md',
      bytes: Buffer.from('x'),
    });

    expect(
      await call(monitor(), 'monitor_delete_file', {
        file: 'old.md',
        expectedSha: 'f'.repeat(64),
      }),
    ).toMatchObject({ error: 'stale_state', currentSha256: row.sha256 });
    expect(await files.getFile(CHAT, row.id)).not.toBeNull();

    expect(
      await call(monitor(), 'monitor_delete_file', {
        file: 'old.md',
        expectedSha: row.sha256,
      }),
    ).toEqual({ ok: true, file: 'old.md' });
    expect(await files.getFile(CHAT, row.id)).toBeNull();
    expect(events.at(-1)).toEqual({
      type: 'workspace_file_changed',
      data: { scope: CHAT, file: 'old.md', action: 'delete' },
    });

    expect(
      await call(monitor(), 'monitor_delete_file', {
        file: 'old.md',
        expectedSha: row.sha256,
      }),
    ).toMatchObject({ error: 'file_not_found' });
  });
});
