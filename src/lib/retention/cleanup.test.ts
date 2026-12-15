import { mkdtempSync, rmSync } from 'node:fs';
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

const sqlite = new Database(':memory:');
const testDb = drizzle(sqlite, { schema });
const dataDir = mkdtempSync(join(tmpdir(), 'yaawc-retention-'));

let runRetentionCleanup: typeof import('./cleanup').runRetentionCleanup;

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
  vi.doMock('@/lib/privateSessionCleanup', () => ({
    cleanupExpiredPrivateSessions: async () => 0,
  }));
  vi.resetModules();
  migrate(testDb, { migrationsFolder: 'drizzle' });
  ({ runRetentionCleanup } = await import('./cleanup'));
});

afterAll(() => {
  sqlite.close();
  rmSync(dataDir, { recursive: true, force: true });
  for (const mod of [
    '@/lib/db',
    '@/lib/runs/runHub',
    '@/lib/runs/checkpointer',
    '@/lib/history/service',
    '@/lib/privateSessionCleanup',
  ])
    vi.doUnmock(mod);
  vi.unstubAllEnvs();
});

beforeEach(() => {
  for (const table of [schema.chats, schema.monitorChecks, schema.appSettings])
    testDb.delete(table).run();
});

const DAY = 86_400_000;
const daysAgo = (days: number) => Date.now() - days * DAY;

function setSettings(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values))
    testDb.insert(schema.appSettings).values({ key, value }).run();
}

function chat(
  id: string,
  ageDays: number,
  monitor?: { role: 'main' | 'check' },
) {
  testDb
    .insert(schema.chats)
    .values({
      id,
      title: id,
      createdAt: daysAgo(ageDays),
      focusMode: 'webSearch',
      ...(monitor && { monitorId: 'monitor-1', monitorRole: monitor.role }),
    })
    .run();
}

/** A check started `ageDays` ago, with a check chat unless it was skipped. */
function check(
  id: string,
  ageDays: number,
  status: (typeof schema.monitorChecks.$inferSelect)['status'],
) {
  const chatId = status === 'skipped' ? null : `${id}-chat`;
  if (chatId) chat(chatId, ageDays, { role: 'check' });
  testDb
    .insert(schema.monitorChecks)
    .values({
      id,
      monitorId: 'monitor-1',
      chatId,
      trigger: 'cron',
      status,
      startedAt: new Date(daysAgo(ageDays)),
    })
    .run();
}

const chatIds = () =>
  testDb
    .select({ id: schema.chats.id })
    .from(schema.chats)
    .all()
    .map((r) => r.id)
    .sort();

const checkIds = () =>
  testDb
    .select({ id: schema.monitorChecks.id })
    .from(schema.monitorChecks)
    .all()
    .map((r) => r.id)
    .sort();

describe('monitor-check retention', () => {
  it('purges finished checks and their transcripts older than 7 days by default', async () => {
    chat('main', 30, { role: 'main' });
    check('old-silent', 8, 'silent');
    check('old-update', 8, 'update');
    check('old-error', 8, 'error');
    check('old-skipped', 8, 'skipped');
    check('old-running', 8, 'running');
    check('recent', 6, 'silent');

    const summary = await runRetentionCleanup();

    expect(summary.monitorChecksDeleted).toBe(4);
    expect(checkIds()).toEqual(['old-running', 'recent']);
    expect(chatIds()).toEqual(['main', 'old-running-chat', 'recent-chat']);
  });

  it('uses the configured number of days', async () => {
    setSettings({ retentionMonitorChecksDays: '2' });
    check('three-days', 3, 'silent');
    check('one-day', 1, 'update');

    await runRetentionCleanup();

    expect(checkIds()).toEqual(['one-day']);
    expect(chatIds()).toEqual(['one-day-chat']);
  });
});

describe('chat retention', () => {
  it('never purges monitor chats by age', async () => {
    setSettings({ retentionChatsMode: 'days', retentionChatsValue: '1' });
    chat('regular', 5);
    chat('main', 5, { role: 'main' });
    // A check chat goes with its check, never by chat age.
    chat('check-chat', 5, { role: 'check' });

    await runRetentionCleanup();

    expect(chatIds()).toEqual(['check-chat', 'main']);
  });

  it('never purges monitor chats by count', async () => {
    setSettings({ retentionChatsMode: 'count', retentionChatsValue: '1' });
    chat('regular-old', 5);
    chat('regular-new', 1);
    chat('main', 10, { role: 'main' });

    await runRetentionCleanup();

    expect(chatIds()).toEqual(['main', 'regular-new']);
  });
});
