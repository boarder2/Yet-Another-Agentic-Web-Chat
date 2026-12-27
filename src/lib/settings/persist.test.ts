import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  patchSettings: vi.fn(),
}));

vi.mock('@/lib/hooks/api/useSettings', () => ({
  fetchSettings: vi.fn(),
  patchSettings: mocks.patchSettings,
}));

async function createPersistenceHarness({ loaded = true } = {}) {
  vi.resetModules();
  class MemoryStorage {
    private readonly values = new Map<string, string>();
    capacity = Infinity;

    get length() {
      return this.values.size;
    }

    clear() {
      this.values.clear();
    }

    getItem(key: string) {
      return this.values.get(key) ?? null;
    }

    key(index: number) {
      return [...this.values.keys()][index] ?? null;
    }

    removeItem(key: string) {
      this.values.delete(key);
    }

    setItem(key: string, value: string) {
      let size = value.length;
      for (const [k, v] of this.values) if (k !== key) size += v.length;
      if (size > this.capacity) throw new Error('QuotaExceededError');
      this.values.set(key, value);
    }
  }

  const storage = new MemoryStorage();
  if (loaded) storage.setItem('settingsDbMigrated', 'true');
  const windowMock = new EventTarget();
  const documentMock = new EventTarget();
  Object.defineProperty(windowMock, 'localStorage', { value: storage });
  Object.defineProperty(documentMock, 'visibilityState', { value: 'visible' });
  vi.stubGlobal('window', windowMock);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', documentMock);

  const persist = await import('./persist');
  persist.installSettingsPersistence();
  return { persist, storage };
}

describe('settings persistence flush failures', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.patchSettings.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('propagates explicit flush failures and retains the pending write for retry', async () => {
    const { persist, storage } = await createPersistenceHarness();
    const failure = new Error('offline');
    mocks.patchSettings
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(undefined);

    storage.setItem('openrouterQuantizations', '["fp8"]');

    await expect(persist.flushSettings()).rejects.toBe(failure);
    expect(mocks.patchSettings).toHaveBeenCalledTimes(1);
    expect(mocks.patchSettings).toHaveBeenLastCalledWith({
      openrouterQuantizations: '["fp8"]',
    });

    // A caller can retry without rewriting the setting because the failed key
    // remains pending after the rejected explicit flush.
    await expect(persist.flushSettings()).resolves.toBeUndefined();
    expect(mocks.patchSettings).toHaveBeenCalledTimes(2);
    expect(mocks.patchSettings).toHaveBeenLastCalledWith({
      openrouterQuantizations: '["fp8"]',
    });
  });

  it('swallows debounced failures while leaving the write retryable', async () => {
    const { persist, storage } = await createPersistenceHarness();
    mocks.patchSettings
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(undefined);

    storage.setItem('openrouterQuantizations', '["int4"]');
    await vi.advanceTimersByTimeAsync(400);
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.patchSettings).toHaveBeenCalledTimes(1);

    // The background rejection must not escape as an unhandled rejection, and
    // its pending key remains available to an explicit retry.
    await expect(persist.flushSettings()).resolves.toBeUndefined();
    expect(mocks.patchSettings).toHaveBeenCalledTimes(2);
    expect(mocks.patchSettings).toHaveBeenLastCalledWith({
      openrouterQuantizations: '["int4"]',
    });
  });

  it('syncs both composer effort keys through the migrated settings allowlist', async () => {
    const { persist, storage } = await createPersistenceHarness();
    mocks.patchSettings.mockResolvedValue(undefined);

    storage.setItem('chatReasoningEffort', 'high');
    storage.setItem('systemReasoningEffort', 'low');
    await expect(persist.flushSettings()).resolves.toBeUndefined();

    expect(mocks.patchSettings).toHaveBeenCalledWith({
      chatReasoningEffort: 'high',
      systemReasoningEffort: 'low',
    });
  });

  it('never sends a sign-out in another tab to the DB as deleted settings', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const { persist, storage } = await createPersistenceHarness();
    const { fetchSettings } = await import('@/lib/hooks/api/useSettings');
    let signIn = (_settings: Record<string, string>) => {};
    vi.mocked(fetchSettings).mockReturnValueOnce(
      new Promise((resolve) => (signIn = resolve)),
    );

    storage.setItem('chatModel', 'unsaved');
    storage.clear();
    window.dispatchEvent(Object.assign(new Event('storage'), { key: null }));
    storage.setItem('autoSuggestions', 'default');
    window.dispatchEvent(new Event('pagehide'));
    await persist.flushSettings();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.patchSettings).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    signIn({ chatModel: 'saved', autoSuggestions: 'saved' });
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.getItem('chatModel')).toBe('saved');
    expect(storage.getItem('autoSuggestions')).toBe('saved');

    storage.setItem('chatModel', 'changed');
    await persist.flushSettings();
    expect(mocks.patchSettings).toHaveBeenLastCalledWith({
      chatModel: 'changed',
    });
  });

  describe('with an empty cache', () => {
    const stored = { chatModel: 'saved', selectedMethodologyId: 'saved' };

    async function openWithEmptyCache() {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);
      const harness = await createPersistenceHarness({ loaded: false });
      const { fetchSettings } = await import('@/lib/hooks/api/useSettings');
      const load = vi.mocked(fetchSettings).mockReset();
      mocks.patchSettings.mockResolvedValue(undefined);
      // What the chat does on an empty cache.
      const writeDefaults = () => {
        harness.storage.setItem('chatModel', 'default');
        harness.storage.removeItem('selectedMethodologyId');
      };
      const expectNothingSent = async () => {
        await vi.advanceTimersByTimeAsync(1_000);
        window.dispatchEvent(new Event('pagehide'));
        expect(mocks.patchSettings).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      };
      return { ...harness, load, writeDefaults, expectNothingSent };
    }

    async function expectSaves(
      persist: Awaited<ReturnType<typeof createPersistenceHarness>>['persist'],
      storage: { setItem(key: string, value: string): void },
    ) {
      storage.setItem('chatModel', 'changed');
      await persist.flushSettings();
      expect(mocks.patchSettings).toHaveBeenLastCalledWith({
        chatModel: 'changed',
      });
    }

    it('sends nothing when the load fails, then recovers on focus', async () => {
      const { persist, storage, load, writeDefaults, expectNothingSent } =
        await openWithEmptyCache();
      load.mockRejectedValueOnce(new Error('offline'));
      await persist.hydrateSettingsFromDb();
      expect(persist.isSettingsHydrated()).toBe(true);
      writeDefaults();
      await expectNothingSent();

      load.mockResolvedValue(stored);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(storage.getItem('chatModel')).toBe('saved');
      expect(storage.getItem('selectedMethodologyId')).toBe('saved');
      await expectSaves(persist, storage);
    });

    it('stops waiting for a hung load, then ignores it once another succeeds', async () => {
      const { persist, storage, load, writeDefaults, expectNothingSent } =
        await openWithEmptyCache();
      let finishHung = (_settings: Record<string, string>) => {};
      load.mockReturnValueOnce(
        new Promise((resolve) => (finishHung = resolve)),
      );
      const waited = persist.hydrateSettingsFromDb();
      await vi.advanceTimersByTimeAsync(10_000);
      await waited;
      writeDefaults();
      await expectNothingSent();

      load.mockResolvedValue(stored);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      finishHung({ chatModel: 'old' });
      await vi.advanceTimersByTimeAsync(0);
      expect(storage.getItem('chatModel')).toBe('saved');
      await expectSaves(persist, storage);
    });

    it('saves in a new browser on a new database', async () => {
      const { persist, storage, load } = await openWithEmptyCache();
      storage.setItem('autoSuggestions', 'true');
      load.mockResolvedValue({});
      await persist.hydrateSettingsFromDb();
      expect(mocks.patchSettings).toHaveBeenLastCalledWith({
        autoSuggestions: 'true',
      });
      await expectSaves(persist, storage);
    });

    it('still saves when the backfill of local settings is refused', async () => {
      const { persist, storage, load } = await openWithEmptyCache();
      storage.setItem('autoSuggestions', 'true');
      load.mockResolvedValue({});
      mocks.patchSettings.mockRejectedValueOnce(new Error('HTTP 400'));
      await persist.hydrateSettingsFromDb();
      await expectSaves(persist, storage);
    });
  });

  it('drops a save whose cache was wiped before the timer fired', async () => {
    const { storage } = await createPersistenceHarness();
    storage.setItem('chatModel', 'unsaved');
    storage.clear();
    await vi.advanceTimersByTimeAsync(400);
    expect(mocks.patchSettings).not.toHaveBeenCalled();
  });

  it('does not delete a setting whose held save fails after a sign-out', async () => {
    const { persist, storage } = await createPersistenceHarness();
    const { fetchSettings } = await import('@/lib/hooks/api/useSettings');
    let refuse = (_error: Error) => {};
    mocks.patchSettings.mockReturnValueOnce(
      new Promise((_resolve, reject) => (refuse = reject)),
    );
    storage.setItem('chatModel', 'unsaved');
    const held = persist.flushSettings();

    storage.clear();
    vi.mocked(fetchSettings).mockResolvedValueOnce({ chatModel: 'saved' });
    await persist.rehydrateSettings();
    refuse(new Error('offline'));
    await expect(held).rejects.toThrow('offline');
    expect(storage.getItem('chatModel')).toBe('saved');
    await persist.flushSettings();
    expect(mocks.patchSettings).toHaveBeenCalledOnce();
  });

  it('keeps a write the server refused while the page was being hidden', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    const { persist, storage } = await createPersistenceHarness();
    mocks.patchSettings.mockResolvedValue(undefined);
    storage.setItem('chatModel', 'changed');
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    await persist.flushSettings();
    expect(mocks.patchSettings).toHaveBeenLastCalledWith({
      chatModel: 'changed',
    });
  });

  it('forgets a write refused while the page was being hidden once the cache is wiped', async () => {
    let refuse = (_response: Response) => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (refuse = resolve))),
    );
    const { persist, storage } = await createPersistenceHarness();
    const { fetchSettings } = await import('@/lib/hooks/api/useSettings');
    storage.setItem('chatModel', 'changed');
    window.dispatchEvent(new Event('pagehide'));

    storage.clear();
    vi.mocked(fetchSettings).mockReset().mockResolvedValueOnce({});
    await persist.rehydrateSettings();
    refuse(new Response(null, { status: 401 }));
    await vi.advanceTimersByTimeAsync(0);
    await persist.flushSettings();
    expect(mocks.patchSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['still empty', false],
    ['loaded again', true],
  ])(
    'ignores a re-sync answer when the cache was wiped meanwhile and is %s',
    async (_state, reload) => {
      const { persist, storage } = await createPersistenceHarness();
      const { fetchSettings } = await import('@/lib/hooks/api/useSettings');
      const load = vi.mocked(fetchSettings).mockReset();
      load.mockResolvedValueOnce({ chatModel: 'old' });
      await persist.hydrateSettingsFromDb();

      let answer = (_settings: Record<string, string>) => {};
      load.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      window.dispatchEvent(new Event('focus'));
      expect(load).toHaveBeenCalledTimes(2);
      storage.clear();
      if (reload) {
        load.mockResolvedValueOnce({ chatModel: 'new' });
        await persist.rehydrateSettings();
      }
      answer({ chatModel: 'old' });
      await vi.advanceTimersByTimeAsync(0);
      expect(storage.getItem('chatModel')).toBe(reload ? 'new' : null);
    },
  );

  it('announces loaded settings once, before the backfill finishes', async () => {
    const { persist, storage } = await createPersistenceHarness({
      loaded: false,
    });
    const { fetchSettings } = await import('@/lib/hooks/api/useSettings');
    vi.mocked(fetchSettings)
      .mockReset()
      .mockResolvedValueOnce({ chatModel: 'saved' });
    let finishBackfill = () => {};
    mocks.patchSettings.mockReturnValueOnce(
      new Promise<void>((resolve) => (finishBackfill = resolve)),
    );
    const seen: (string | null)[] = [];
    persist.subscribeSettingsSynced(() =>
      seen.push(storage.getItem('chatModel')),
    );
    storage.setItem('autoSuggestions', 'true');
    const hydration = persist.hydrateSettingsFromDb();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.patchSettings).toHaveBeenCalledOnce();
    expect(seen).toEqual(['saved']);

    finishBackfill();
    await hydration;
    expect(seen).toEqual(['saved']);
  });

  describe('when storage is full', () => {
    const widgets = JSON.stringify([{ id: 'a' }]);
    const cache = 'x'.repeat(1_000);

    async function load(capacity: number, server: Record<string, string>) {
      const harness = await createPersistenceHarness();
      harness.storage.capacity = capacity;
      mocks.patchSettings.mockResolvedValue(undefined);
      const { fetchSettings } = await import('@/lib/hooks/api/useSettings');
      vi.mocked(fetchSettings).mockReset().mockResolvedValue(server);
      await harness.persist.hydrateSettingsFromDb();
      return harness;
    }

    it.each([
      [
        'before',
        { yaawc_dashboard_cache: cache, yaawc_dashboard_widgets: widgets },
      ],
      [
        'after',
        { yaawc_dashboard_widgets: widgets, yaawc_dashboard_cache: cache },
      ],
    ])(
      'keeps the widgets when their cache is loaded %s them',
      async (_order, server) => {
        const { persist, storage } = await load(1_010, server);
        expect(storage.getItem('yaawc_dashboard_widgets')).toBe(widgets);
        expect(storage.getItem('yaawc_dashboard_cache')).toBeNull();

        storage.setItem('yaawc_dashboard_widgets', '[]');
        await persist.flushSettings();
        expect(mocks.patchSettings).toHaveBeenCalledExactlyOnceWith({
          yaawc_dashboard_widgets: '[]',
        });
      },
    );

    it('never saves over a value it could not store, until it can', async () => {
      const { persist, storage } = await load(10, {
        yaawc_dashboard_widgets: widgets,
      });
      storage.setItem('yaawc_dashboard_widgets', '[]');
      await persist.flushSettings();
      expect(mocks.patchSettings).not.toHaveBeenCalled();

      storage.capacity = Infinity;
      await persist.hydrateSettingsFromDb();
      expect(storage.getItem('yaawc_dashboard_widgets')).toBe(widgets);
      storage.setItem('yaawc_dashboard_widgets', '[]');
      await persist.flushSettings();
      expect(mocks.patchSettings).toHaveBeenCalledOnce();
    });
  });
});
