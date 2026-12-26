import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_REQUIRED_HEADER } from '@/lib/auth/shared';
import { CURRENT_DATE_HEADER, TIMEZONE_HEADER } from '@/lib/clock';
import {
  apiFetch,
  AUTH_REQUIRED_EVENT,
  clientFetch,
  SIGNED_IN_EVENT,
} from './client';

const refused = () =>
  new Response('{}', {
    status: 401,
    headers: { [AUTH_REQUIRED_HEADER]: 'required' },
  });

describe('clientFetch behind the password gate', () => {
  const fetchMock = vi.fn();
  const onAuthRequired = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    onAuthRequired.mockReset();
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('fetch', fetchMock);
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('holds a refused request and sends it again after sign-in', async () => {
    fetchMock
      .mockResolvedValueOnce(refused())
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const request = apiFetch('/api/chat', { method: 'POST', body: 'draft' });
    await vi.waitFor(() => expect(onAuthRequired).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledOnce();

    window.dispatchEvent(new Event(SIGNED_IN_EVENT));
    await expect(request).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ body: 'draft' });
  });

  it('holds it again, with a new date, when the second send is refused', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-02T12:00Z') });
    try {
      fetchMock
        .mockResolvedValueOnce(refused())
        .mockResolvedValueOnce(refused())
        .mockResolvedValueOnce(Response.json({}));
      const request = clientFetch('/api/chat', {
        headers: { [TIMEZONE_HEADER]: 'Pinned/Zone' },
      });
      await vi.waitFor(() => expect(onAuthRequired).toHaveBeenCalledTimes(1));
      vi.setSystemTime(new Date('2026-01-05T12:00Z'));
      window.dispatchEvent(new Event(SIGNED_IN_EVENT));
      await vi.waitFor(() => expect(onAuthRequired).toHaveBeenCalledTimes(2));
      window.dispatchEvent(new Event(SIGNED_IN_EVENT));
      expect((await request).ok).toBe(true);

      const sent = fetchMock.mock.calls.map(([, init]) => init.headers);
      expect(sent[0].get(CURRENT_DATE_HEADER)).toContain('2026-01-02');
      expect(sent[1].get(CURRENT_DATE_HEADER)).toContain('2026-01-05');
      expect(sent[1].get(TIMEZONE_HEADER)).toBe('Pinned/Zone');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up a held request when it is aborted', async () => {
    fetchMock.mockResolvedValueOnce(refused());
    const controller = new AbortController();
    const request = clientFetch('/api/chat', { signal: controller.signal });
    await vi.waitFor(() => expect(onAuthRequired).toHaveBeenCalledOnce());

    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    window.dispatchEvent(new Event(SIGNED_IN_EVENT));
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('passes on a 401 that is not from the gate', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'Wrong password' }, { status: 401 }),
    );
    await expect(apiFetch('/api/auth/session')).rejects.toMatchObject({
      status: 401,
      message: 'Wrong password',
    });
    expect(onAuthRequired).not.toHaveBeenCalled();
  });
});
