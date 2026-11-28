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

/**
 * Declared effort levels live on the provider row, so the store owns their
 * persistence and validation. Exercised against the migrated schema rather than
 * a mocked query builder, because the column's JSON round-trip is the contract.
 */
const sqlite = new Database(':memory:');
sqlite.pragma('foreign_keys = ON');
const testDb = drizzle(sqlite, { schema });

vi.doMock('@/lib/db', () => ({ default: testDb }));

let store: typeof import('./store');
let providerCounter = 0;

function nextName(): string {
  providerCounter += 1;
  return `Effort Gateway ${providerCounter}`;
}

beforeAll(async () => {
  migrate(testDb, { migrationsFolder: 'drizzle' });
  store = await import('./store');
});

afterAll(() => {
  sqlite.close();
  vi.doUnmock('@/lib/db');
});

beforeEach(() => {
  testDb.delete(schema.openaiCompatibleProviders).run();
});

describe('declared reasoning effort levels', () => {
  it('defaults to no levels and stores a curated subset in canonical order', async () => {
    const undeclared = await store.createOpenAICompatibleProvider({
      name: nextName(),
      baseUrl: 'https://effort.example/v1',
    });
    expect(undeclared.supportedReasoningEfforts).toEqual([]);

    const declared = await store.createOpenAICompatibleProvider({
      name: nextName(),
      baseUrl: 'https://effort.example/v1',
      supportedReasoningEfforts: ['high', 'off', 'low'],
    });
    expect(declared.supportedReasoningEfforts).toEqual(['off', 'low', 'high']);

    const listed = await store.listOpenAICompatibleProviders();
    expect(
      listed.find((row) => row.id === declared.id)?.supportedReasoningEfforts,
    ).toEqual(['off', 'low', 'high']);
    expect(store.redactProvider(declared).supportedReasoningEfforts).toEqual([
      'off',
      'low',
      'high',
    ]);
  });

  it('replaces the declaration on patch and clears it with null or an empty array', async () => {
    const created = await store.createOpenAICompatibleProvider({
      name: nextName(),
      baseUrl: 'https://effort.example/v1',
      supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
    });

    const replaced = await store.updateOpenAICompatibleProvider(created.id, {
      supportedReasoningEfforts: ['minimal', 'low'],
    });
    expect(replaced?.supportedReasoningEfforts).toEqual(['minimal', 'low']);

    const cleared = await store.updateOpenAICompatibleProvider(created.id, {
      supportedReasoningEfforts: null,
    });
    expect(cleared?.supportedReasoningEfforts).toEqual([]);

    const empty = await store.updateOpenAICompatibleProvider(created.id, {
      supportedReasoningEfforts: ['high'],
    });
    expect(empty?.supportedReasoningEfforts).toEqual(['high']);
    const emptied = await store.updateOpenAICompatibleProvider(created.id, {
      supportedReasoningEfforts: [],
    });
    expect(emptied?.supportedReasoningEfforts).toEqual([]);

    // An unrelated patch leaves the declaration untouched.
    await store.updateOpenAICompatibleProvider(created.id, {
      supportedReasoningEfforts: ['high'],
    });
    const renamed = await store.updateOpenAICompatibleProvider(created.id, {
      name: 'Renamed Gateway',
    });
    expect(renamed?.supportedReasoningEfforts).toEqual(['high']);
  });

  it('rejects malformed declarations without writing them', async () => {
    const created = await store.createOpenAICompatibleProvider({
      name: nextName(),
      baseUrl: 'https://effort.example/v1',
      supportedReasoningEfforts: ['low'],
    });

    await expect(
      store.createOpenAICompatibleProvider({
        name: nextName(),
        baseUrl: 'https://effort.example/v1',
        supportedReasoningEfforts: ['ultra'] as never,
      }),
    ).rejects.toThrowError(store.OpenAICompatibleProviderValidationError);

    for (const invalid of [['ultra'], ['low', 'low'], 'low']) {
      await expect(
        store.updateOpenAICompatibleProvider(created.id, {
          supportedReasoningEfforts: invalid as never,
        }),
      ).rejects.toThrowError(store.OpenAICompatibleProviderValidationError);
    }

    const unchanged = await store.getOpenAICompatibleProvider(created.id);
    expect(unchanged?.supportedReasoningEfforts).toEqual(['low']);
  });
});
