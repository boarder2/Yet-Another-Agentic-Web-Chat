import { test, expect } from '../fixtures/api';

test.describe('POST /api/dashboard/process-widget', () => {
  test('rejects missing required fields', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-widget', {
      data: {},
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toEqual({
      error: 'Missing required fields: prompt, provider, model',
    });
  });

  test('rejects when only prompt is provided', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-widget', {
      data: { prompt: 'hello' },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toEqual({
      error: 'Missing required fields: prompt, provider, model',
    });
  });

  test('processes a prompt with the mocked test model', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-widget', {
      data: {
        prompt: 'Summarize: hello',
        provider: 'test',
        model: 'test-direct',
      },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.sourcesFetched).toBe(0);
    expect(body.totalSources).toBe(0);
    expect(body.content).toBe('This is a deterministic test answer.');
  });

  test('processes prompt with theme (mocked model)', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-widget', {
      data: {
        prompt: 'Summarize: hello',
        provider: 'test',
        model: 'test-direct',
        theme: {
          mode: 'dark' as const,
          colors: {
            background: 'rgb(28,28,28)',
            foreground: 'rgb(242,242,242)',
            surface: 'rgb(38,38,38)',
            surface2: 'rgb(48,48,48)',
            border: 'rgb(48,48,48)',
            accent: 'rgb(37,99,235)',
            accentForeground: 'rgb(252,252,252)',
            danger: 'rgb(239,68,68)',
            success: 'rgb(34,197,94)',
            warning: 'rgb(234,179,8)',
            info: 'rgb(59,130,246)',
          },
        },
      },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.content).toBe('This is a deterministic test answer.');
  });

  test('returns 500 when all sources fail to fetch', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-widget', {
      data: {
        prompt: 'Analyze sources',
        provider: 'test',
        model: 'test-direct',
        sources: [{ url: 'http://127.0.0.1:1/nonexistent', type: 'HTTP Data' }],
      },
    });
    expect(res.status()).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('Failed to fetch content from all sources');
  });
});

test.describe('POST /api/dashboard/process-code-widget', () => {
  test('rejects missing code field', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-code-widget', {
      data: {},
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toEqual({ error: 'Missing required field: code' });
  });

  test('rejects code over 50000 characters', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-code-widget', {
      data: { code: 'x'.repeat(50001) },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toEqual({ error: 'Code exceeds 50000 characters.' });
  });

  test('rejects too many sources', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-code-widget', {
      data: {
        code: 'return 1;',
        sources: Array.from({ length: 9 }, (_, i) => ({
          url: `http://example.com/${i}`,
          type: 'HTTP Data' as const,
        })),
      },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toEqual({ error: 'At most 8 sources allowed.' });
  });

  test('accepts exactly at the source limit', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-code-widget', {
      data: {
        code: 'return 1;',
        sources: Array.from({ length: 8 }, (_, i) => ({
          url: `http://example.com/${i}`,
          type: 'HTTP Data' as const,
        })),
      },
    });
    // 8 is allowed; the code runner may fail (no Docker in tests) but that's an
    // infra concern — the validation should pass.
    expect(res.status()).not.toBe(400);
  });

  test('rejects non-string code', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-code-widget', {
      data: { code: 123 },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toEqual({ error: 'Missing required field: code' });
  });

  test('null sources passes validation (not array)', async ({ request }) => {
    const res = await request.post('/api/dashboard/process-code-widget', {
      data: { code: 'return 1;', sources: null },
    });
    // Null is not an array, so the source-count check is skipped.
    // Validation passes; the runner may fail (no Docker) but it's not a 400.
    expect(res.status()).not.toBe(400);
  });
});

// Only requests that store nothing: widgets are instance-wide, so whatever
// creates or lists them is in serial/dashboard-widgets-api.spec.ts.
test.describe('/api/dashboard/widgets request validation', () => {
  const WIDGETS = '/api/dashboard/widgets';
  const MISSING = `${WIDGETS}/no-such-widget`;
  const LLM = {
    widgetType: 'llm',
    title: 'Contract',
    sources: [],
    prompt: 'test',
    provider: 'test',
    model: 'test-direct',
    refreshFrequency: 60,
    refreshUnit: 'minutes',
  };
  const CODE = { ...LLM, widgetType: 'code', code: 'render(1)' };
  const source = { url: 'http://example.com', type: 'HTTP Data' };

  for (const [name, config, message] of [
    ['a blank title', { ...LLM, title: ' ' }, 'Title is required.'],
    ['a blank prompt', { ...LLM, prompt: ' ' }, 'Prompt is required.'],
    ['blank code', { ...CODE, code: ' ' }, 'Code is required.'],
    [
      'a refresh frequency of zero',
      { ...LLM, refreshFrequency: 0 },
      'Refresh frequency must be positive.',
    ],
    [
      'nine sources',
      { ...LLM, sources: Array(9).fill(source) },
      'At most 8 sources allowed.',
    ],
    [
      'code over 50000 characters',
      { ...CODE, code: 'x'.repeat(50_001) },
      'Code exceeds 50000 characters.',
    ],
  ] as const) {
    test(`create and edit reject ${name}`, async ({ request }) => {
      const create = await request.post(WIDGETS, {
        data: { config, surface: 'dashboard' },
      });
      const edit = await request.patch(MISSING, {
        data: { revision: 1, config },
      });
      for (const res of [create, edit]) {
        expect(res.status()).toBe(400);
        expect((await res.json()).error).toContain(message);
      }
    });
  }

  for (const [name, method, url, data] of [
    ['create without a surface', 'POST', WIDGETS, { config: LLM }],
    [
      'create with an unknown surface',
      'POST',
      WIDGETS,
      { config: LLM, surface: 'sidebar' },
    ],
    [
      'create with an unknown widget type',
      'POST',
      WIDGETS,
      { config: { ...LLM, widgetType: 'other' }, surface: 'home' },
    ],
    ['import without a list', 'PUT', WIDGETS, {}],
    ['an empty patch', 'PATCH', MISSING, {}],
    ['an edit without a revision', 'PATCH', MISSING, { config: LLM }],
    [
      'an edit mixed with a placement',
      'PATCH',
      MISSING,
      { revision: 1, config: LLM, showOnHome: true },
    ],
    [
      'layouts for an unknown surface',
      'PUT',
      `${WIDGETS}/layouts`,
      { surface: 'sidebar', layouts: [] },
    ],
    [
      'a layout without a size',
      'PUT',
      `${WIDGETS}/layouts`,
      { surface: 'home', layouts: [{ id: 'x', x: 0, y: 0 }] },
    ],
    [
      'a refresh with a malformed theme',
      'POST',
      `${MISSING}/refresh`,
      { theme: { mode: 'sepia' } },
    ],
  ] as const) {
    test(`rejects ${name}`, async ({ request }) => {
      const res = await request.fetch(url, { method, data });
      expect(res.status()).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    });
  }

  test('rejects a body that is not JSON', async ({ request }) => {
    const res = await request.post(WIDGETS, {
      headers: { 'content-type': 'application/json' },
      data: Buffer.from('{nope'),
    });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid JSON' });
  });

  test('an unknown id is a 404 on every widget route', async ({ request }) => {
    for (const res of [
      await request.patch(MISSING, { data: { revision: 1, config: LLM } }),
      await request.patch(MISSING, { data: { showOnHome: true } }),
      await request.patch(MISSING, { data: { showOnDashboard: false } }),
      await request.delete(MISSING),
      await request.post(`${MISSING}/refresh`, { data: {} }),
    ]) {
      expect(res.status()).toBe(404);
      expect(await res.json()).toEqual({ error: 'Widget not found' });
    }
  });
});
