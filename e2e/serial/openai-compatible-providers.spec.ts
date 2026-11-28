import http, { type IncomingHttpHeaders } from 'node:http';

import { test, expect } from '../fixtures';
import { expectComposerPopover } from '../utils/composerPopover';
import { SettingsPage } from '../pages/SettingsPage';

test.describe.configure({ mode: 'serial' });

type UpstreamRequest = { headers: IncomingHttpHeaders };

let upstream: http.Server;
let upstreamPort: number;
const upstreamRequests: UpstreamRequest[] = [];
/** Parsed `/v1/chat/completions` bodies the app sent upstream. */
const upstreamCompletions: Record<string, unknown>[] = [];
let createdProviderId: string | null = null;

function upstreamBaseUrl(): string {
  return `http://127.0.0.1:${upstreamPort}`;
}

function sseCompletion(text: string): string {
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-upstream',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'ui-model',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return (
    chunk({ role: 'assistant', content: text }, null) +
    chunk({}, 'stop') +
    'data: [DONE]\n\n'
  );
}

test.beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        try {
          upstreamCompletions.push(
            JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
              string,
              unknown
            >,
          );
        } catch {
          upstreamCompletions.push({});
        }
        res
          .writeHead(200, { 'Content-Type': 'text/event-stream' })
          .end(sseCompletion('Upstream answer.'));
      });
      return;
    }

    if (req.method !== 'GET' || req.url !== '/v1/models') {
      res.writeHead(404).end();
      return;
    }

    upstreamRequests.push({ headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        data: [{ id: 'ui-model', name: 'Discovered UI Model' }],
      }),
    );
  });

  await new Promise<void>((resolve) => {
    upstream.listen(0, '127.0.0.1', () => {
      const address = upstream.address();
      if (!address || typeof address === 'string') {
        throw new Error('upstream server did not expose a TCP address');
      }
      upstreamPort = address.port;
      resolve();
    });
  });
});

test.afterEach(async ({ page, request }) => {
  if (createdProviderId) {
    await request.delete(
      `/api/providers/openai-compatible/${createdProviderId}`,
    );
    createdProviderId = null;
  }

  // Restore the seeded model selection so this instance-wide serial workflow
  // cannot leave a stale dynamic reference or effort level for the next spec.
  await page.evaluate(() => {
    localStorage.setItem('chatModelProvider', 'test');
    localStorage.setItem('chatModel', 'test-direct');
    localStorage.setItem('systemModelProvider', 'test');
    localStorage.setItem('systemModel', 'test-direct');
    localStorage.removeItem('chatReasoningEffort');
    localStorage.removeItem('systemReasoningEffort');
  });
  await page.waitForTimeout(500);
  await request.patch('/api/settings', {
    data: {
      chatModelProvider: 'test',
      chatModel: 'test-direct',
      systemModelProvider: 'test',
      systemModel: 'test-direct',
      chatReasoningEffort: null,
      systemReasoningEffort: null,
    },
  });
  upstreamRequests.length = 0;
  upstreamCompletions.length = 0;
});

test.afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    upstream.close((error) => (error ? reject(error) : resolve()));
  });
});

test('manages a compatible provider and keeps dynamic selections explicitly stale', async ({
  page,
  request,
}) => {
  const initialName = `UI Gateway ${Date.now()}`;
  const renamedName = `${initialName} Renamed`;
  const secret = 'Bearer ui-only-secret';
  const settings = new SettingsPage(page);

  await settings.goto();
  await page.waitForLoadState('networkidle');
  await settings.openSection('OpenAI-Compatible Providers');

  await page
    .getByRole('button', { name: 'Add provider', exact: true })
    .first()
    .click();
  const addDialog = page.getByRole('dialog').last();
  const addHeading = addDialog.getByRole('heading', {
    name: 'Add OpenAI-Compatible Provider',
    exact: true,
  });
  await expect(addHeading).toBeVisible();
  await addDialog.getByLabel('Name').fill(initialName);
  await addDialog.getByLabel('Base URL').fill(upstreamBaseUrl());

  await addDialog
    .getByRole('switch', { name: 'Supports Embeddings', exact: true })
    .click();
  await addDialog
    .getByRole('button', { name: 'Add Bearer Token', exact: true })
    .click();
  const headerName = addDialog.getByLabel('Header 1 name');
  const headerValue = addDialog.getByLabel('Header 1 value');
  await expect(headerName).toHaveValue('Authorization');
  await expect(headerValue).toBeFocused();
  await headerValue.fill(secret);

  const createResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === 'POST' &&
      url.pathname === '/api/providers/openai-compatible'
    );
  });
  await addDialog
    .getByRole('button', { name: 'Add provider', exact: true })
    .click();
  const createResponse = await createResponsePromise;
  expect(createResponse.status()).toBe(201);
  createdProviderId = (
    (await createResponse.json()) as { provider: { id: string } }
  ).provider.id;
  await expect(addHeading).toBeHidden();

  const providerRow = page
    .locator('[data-list-row]')
    .filter({ hasText: initialName });
  await expect(providerRow).toBeVisible();
  await expect(providerRow).toContainText(`${upstreamBaseUrl()}/v1`);
  await expect(providerRow).toContainText('Enabled');
  await expect(providerRow).toContainText('Embeddings');
  await expect(providerRow).toContainText('1 header');
  await expect(page.locator('body')).not.toContainText(secret);

  // The mutation invalidates the model/config queries without a page reload,
  // and the catalog exposes the provider's display name and discovered model.
  await settings.close();
  await expect(
    page.getByRole('button', { name: 'Configure models', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Configure models', exact: true })
    .click();
  const modelDialog = page.getByRole('dialog').last();
  await expect(
    modelDialog.getByRole('heading', {
      name: 'Model Configuration',
      exact: true,
    }),
  ).toBeVisible();
  const chatFieldButton = modelDialog
    .locator('button:has(svg.lucide-cpu)')
    .first();
  await chatFieldButton.click();
  const chatPopover = await expectComposerPopover(page, 'Select Chat Model');
  const providerButton = chatPopover.getByRole('button', {
    name: new RegExp(initialName),
  });
  await expect(providerButton).toBeVisible();
  await providerButton.click();
  await expect(
    chatPopover.getByRole('button', {
      name: 'Discovered UI Model',
      exact: true,
    }),
  ).toBeVisible();
  await chatPopover
    .getByRole('button', { name: 'Discovered UI Model', exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        provider: localStorage.getItem('chatModelProvider'),
        model: localStorage.getItem('chatModel'),
      })),
    )
    .toEqual({
      provider: `openai-compatible:${createdProviderId}`,
      model: 'ui-model',
    });
  await modelDialog.locator('button').filter({ hasText: 'Close' }).click();
  await expect(modelDialog).toBeHidden();

  // Edit shows write-only headers as blank and keeps the stored value when
  // the user leaves it unchanged.
  await page.getByLabel('Settings').first().click();
  await page.getByLabel('Close').waitFor({ state: 'visible' });
  await settings.openSection('OpenAI-Compatible Providers');
  await providerRow.getByRole('button', { name: 'Edit' }).click();
  const editDialog = page.getByRole('dialog').last();
  await expect(
    editDialog.getByRole('heading', {
      name: 'Edit OpenAI-Compatible Provider',
      exact: true,
    }),
  ).toBeVisible();
  const editHeaderValue = editDialog.getByLabel('Header 1 value');
  await expect(editHeaderValue).toHaveValue('');
  await expect(editHeaderValue).toHaveAttribute('placeholder', 'Unchanged');
  await editDialog.getByLabel('Name', { exact: true }).fill(renamedName);

  const patchResponsePromise = page.waitForResponse((response) => {
    return (
      response.request().method() === 'PATCH' &&
      response
        .url()
        .endsWith(`/api/providers/openai-compatible/${createdProviderId}`)
    );
  });
  await editDialog
    .getByRole('button', { name: 'Save changes', exact: true })
    .click();
  const patchResponse = await patchResponsePromise;
  expect(patchResponse.status()).toBe(200);
  await expect(
    editDialog.getByRole('heading', {
      name: 'Edit OpenAI-Compatible Provider',
      exact: true,
    }),
  ).toBeHidden();

  const renamedRow = page
    .locator('[data-list-row]')
    .filter({ hasText: renamedName });
  await expect(renamedRow).toBeVisible();
  await expect(renamedRow).toContainText('1 header');
  await expect(page.locator('body')).not.toContainText(secret);

  const disableResponsePromise = page.waitForResponse((response) => {
    return (
      response.request().method() === 'PATCH' &&
      response
        .url()
        .endsWith(`/api/providers/openai-compatible/${createdProviderId}`)
    );
  });
  await renamedRow.getByRole('switch').click();
  const disableResponse = await disableResponsePromise;
  expect(disableResponse.status()).toBe(200);
  await expect(renamedRow).toContainText('Disabled');
  await expect(renamedRow.getByRole('switch')).toHaveAttribute(
    'aria-checked',
    'false',
  );

  // Test intentionally bypasses enabled filtering and still uses the
  // preserved secret header.
  upstreamRequests.length = 0;
  const testResponsePromise = page.waitForResponse((response) => {
    return (
      response.request().method() === 'POST' &&
      response
        .url()
        .endsWith(`/api/providers/openai-compatible/${createdProviderId}/test`)
    );
  });
  await renamedRow.getByRole('button', { name: 'Test' }).click();
  const testResponse = await testResponsePromise;
  expect(testResponse.status()).toBe(200);
  await expect(renamedRow.getByRole('status')).toHaveText(
    'Test successful — 1 model discovered.',
  );
  expect(upstreamRequests).toHaveLength(1);
  expect(upstreamRequests[0].headers.authorization).toBe(secret);

  // Disabling removes the dynamic catalog entry but does not rewrite the
  // explicit chat selection; the picker must surface it as unavailable.
  await settings.close();
  await page
    .getByRole('button', { name: 'Configure models', exact: true })
    .click();
  const staleModelDialog = page.getByRole('dialog').last();
  const staleChatButton = staleModelDialog
    .locator('button:has(svg.lucide-cpu)')
    .first();
  await expect(staleChatButton).toContainText('Unavailable');
  await staleChatButton.click();
  const stalePopover = await expectComposerPopover(page, 'Select Chat Model');
  await expect(
    stalePopover.getByText('Unavailable', { exact: true }),
  ).toBeVisible();
  await expect(stalePopover).toContainText(`ui-model · ${renamedName}`);
  await expect(
    stalePopover.getByRole('button', { name: 'Open settings', exact: true }),
  ).toBeVisible();
  await staleModelDialog.locator('button').filter({ hasText: 'Close' }).click();
  await expect(staleModelDialog).toBeHidden();

  await page.getByLabel('Settings').first().click();
  await page.getByLabel('Close').waitFor({ state: 'visible' });
  await settings.openSection('OpenAI-Compatible Providers');
  const currentRow = page
    .locator('[data-list-row]')
    .filter({ hasText: renamedName });
  await currentRow.getByRole('button', { name: 'Delete' }).click();
  const confirmation = page.getByRole('dialog').last();
  await expect(
    confirmation.getByRole('heading', {
      name: 'Delete OpenAI-compatible provider',
      exact: true,
    }),
  ).toBeVisible();
  await expect(confirmation).toContainText(
    'Saved model references will remain after deletion and may be unavailable',
  );

  const deleteResponsePromise = page.waitForResponse((response) => {
    return (
      response.request().method() === 'DELETE' &&
      response
        .url()
        .endsWith(`/api/providers/openai-compatible/${createdProviderId}`)
    );
  });
  await confirmation
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  const deleteResponse = await deleteResponsePromise;
  expect(deleteResponse.status()).toBe(200);
  createdProviderId = null;
  await expect(currentRow).toHaveCount(0);
  await expect(
    page.getByText('No OpenAI-compatible providers configured yet.'),
  ).toBeVisible();

  const listed = await (
    await request.get('/api/providers/openai-compatible')
  ).json();
  expect(listed.providers).toEqual([]);
});

test('declares reasoning effort levels in the modal and lists them on the row', async ({
  page,
}) => {
  const name = `Effort Gateway ${Date.now()}`;
  const settings = new SettingsPage(page);

  await settings.goto();
  await page.waitForLoadState('networkidle');
  await settings.openSection('OpenAI-Compatible Providers');
  await page
    .getByRole('button', { name: 'Add provider', exact: true })
    .first()
    .click();

  const addDialog = page.getByRole('dialog').last();
  await addDialog.getByLabel('Name').fill(name);
  await addDialog.getByLabel('Base URL').fill(upstreamBaseUrl());
  await addDialog
    .getByRole('switch', { name: 'Reasoning effort', exact: true })
    .click();

  // Levels are opt-in and curated: the switch alone declares nothing, and only
  // the seven canonical levels can be chosen.
  const chips = addDialog.getByRole('group', {
    name: 'Supported reasoning effort levels',
  });
  await expect(chips.getByRole('button')).toHaveText([
    'Off',
    'Minimal',
    'Low',
    'Medium',
    'High',
    'X-high',
    'Max',
  ]);
  await expect(
    chips.getByRole('button', { name: 'Low', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');

  await addDialog
    .getByRole('button', { name: 'Suggest common levels', exact: true })
    .click();
  for (const level of ['Off', 'Low', 'Medium', 'High']) {
    await expect(
      chips.getByRole('button', { name: level, exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
  }
  for (const level of ['Minimal', 'X-high', 'Max']) {
    await expect(
      chips.getByRole('button', { name: level, exact: true }),
    ).toHaveAttribute('aria-pressed', 'false');
  }

  const createResponsePromise = page.waitForResponse((response) => {
    return (
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/providers/openai-compatible'
    );
  });
  await addDialog
    .getByRole('button', { name: 'Add provider', exact: true })
    .click();
  const createResponse = await createResponsePromise;
  expect(createResponse.status()).toBe(201);
  expect(createResponse.request().postDataJSON()).toMatchObject({
    supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
  });
  createdProviderId = (
    (await createResponse.json()) as { provider: { id: string } }
  ).provider.id;

  const providerRow = page.locator('[data-list-row]').filter({ hasText: name });
  await expect(providerRow).toContainText('effort: off · low · medium · high');

  await providerRow.getByRole('button', { name: 'Edit' }).click();
  const editDialog = page.getByRole('dialog').last();
  await expect(
    editDialog.getByRole('switch', { name: 'Reasoning effort', exact: true }),
  ).toHaveAttribute('aria-checked', 'true');
  await expect(
    editDialog
      .getByRole('group', { name: 'Supported reasoning effort levels' })
      .getByRole('button', { name: 'Medium', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');

  let patches = 0;
  page.on('response', (response) => {
    if (
      response.request().method() === 'PATCH' &&
      response
        .url()
        .endsWith(`/api/providers/openai-compatible/${createdProviderId}`)
    ) {
      patches += 1;
    }
  });

  // An enabled switch with no level is unsavable — the declaration must never
  // be written as "supports effort" with nothing to send.
  for (const level of ['Off', 'Low', 'Medium', 'High']) {
    await editDialog.getByRole('button', { name: level, exact: true }).click();
  }
  await editDialog
    .getByRole('button', { name: 'Save changes', exact: true })
    .click();
  await expect(editDialog.getByRole('alert')).toHaveText(
    'Select at least one reasoning effort level.',
  );
  expect(patches).toBe(0);

  await editDialog.getByRole('button', { name: 'High', exact: true }).click();
  const patchResponsePromise = page.waitForResponse((response) => {
    return (
      response.request().method() === 'PATCH' &&
      response
        .url()
        .endsWith(`/api/providers/openai-compatible/${createdProviderId}`)
    );
  });
  await editDialog
    .getByRole('button', { name: 'Save changes', exact: true })
    .click();
  const patchResponse = await patchResponsePromise;
  expect(patchResponse.status()).toBe(200);
  expect(patchResponse.request().postDataJSON()).toMatchObject({
    supportedReasoningEfforts: ['high'],
  });
  await expect(providerRow).toContainText('effort: high');

  // Turning the switch off explicitly clears the declaration.
  await providerRow.getByRole('button', { name: 'Edit' }).click();
  const clearDialog = page.getByRole('dialog').last();
  await clearDialog
    .getByRole('switch', { name: 'Reasoning effort', exact: true })
    .click();
  await expect(
    clearDialog.getByRole('group', {
      name: 'Supported reasoning effort levels',
    }),
  ).toHaveCount(0);
  const clearResponsePromise = page.waitForResponse((response) => {
    return (
      response.request().method() === 'PATCH' &&
      response
        .url()
        .endsWith(`/api/providers/openai-compatible/${createdProviderId}`)
    );
  });
  await clearDialog
    .getByRole('button', { name: 'Save changes', exact: true })
    .click();
  const clearResponse = await clearResponsePromise;
  expect(clearResponse.status()).toBe(200);
  expect(clearResponse.request().postDataJSON()).toMatchObject({
    supportedReasoningEfforts: null,
  });
  await expect(
    page.locator('[data-list-row]').filter({ hasText: name }),
  ).not.toContainText('effort:');
});

test('sends the selected Chat and System effort upstream through the composer', async ({
  page,
  request,
}) => {
  const name = `Composer Effort ${Date.now()}`;
  const created = await request.post('/api/providers/openai-compatible', {
    data: {
      name,
      baseUrl: upstreamBaseUrl(),
      enabled: true,
      supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
    },
  });
  expect(created.status()).toBe(201);
  createdProviderId = ((await created.json()) as { provider: { id: string } })
    .provider.id;

  let chatId: string | undefined;
  try {
    await page.goto('/');
    await page.locator('#message-input').waitFor({ state: 'visible' });
    await page
      .getByRole('button', { name: 'Configure models', exact: true })
      .click();
    const modelDialog = page.getByRole('dialog').last();

    await modelDialog.locator('button:has(svg.lucide-cpu)').first().click();
    const chatPopover = await expectComposerPopover(page, 'Select Chat Model');
    await chatPopover.getByRole('button', { name: new RegExp(name) }).click();
    await chatPopover
      .getByRole('button', { name: 'Discovered UI Model', exact: true })
      .click();
    const chatEffort = page.getByLabel('Chat reasoning effort');
    await expect(chatEffort.locator('option')).toHaveText([
      'default',
      'Off',
      'Low',
      'Medium',
      'High',
    ]);
    await chatEffort.selectOption('low');

    await modelDialog.locator('button:has(svg.lucide-cpu)').nth(1).click();
    const systemPopover = await expectComposerPopover(
      page,
      'Select System Model',
    );
    await systemPopover.getByRole('button', { name: new RegExp(name) }).click();
    await systemPopover
      .getByRole('button', { name: 'Discovered UI Model', exact: true })
      .click();
    await page.getByLabel('System reasoning effort').selectOption('high');

    await expect
      .poll(async () => {
        const settings = await (await request.get('/api/settings')).json();
        return [
          settings.chatModel,
          settings.chatReasoningEffort,
          settings.systemModel,
          settings.systemReasoningEffort,
        ];
      })
      .toEqual(['ui-model', 'low', 'ui-model', 'high']);

    await modelDialog.locator('button').filter({ hasText: 'Close' }).click();
    await expect(modelDialog).toBeHidden();

    upstreamCompletions.length = 0;
    await page.locator('#message-input').fill('Composer effort probe');
    await page.locator('#message-input').press('Enter');
    await expect(page.locator('button[type="submit"]')).toBeVisible({
      timeout: 30_000,
    });

    const agentRequests = upstreamCompletions.filter(
      (body) => Array.isArray(body.tools) && body.tools.length > 0,
    );
    expect(agentRequests.map((body) => body.reasoning_effort)).toContain('low');

    const context = page.locator('button[title^="Context usage:"]');
    await expect(context).toBeVisible();
    await context.click();
    const compact = page.getByRole('button', {
      name: 'Compact conversation',
      exact: true,
    });
    await expect(compact).toBeEnabled();

    const compactResponsePromise = page.waitForResponse((response) => {
      return (
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/chat/compact'
      );
    });
    await compact.click();
    const compactResponse = await compactResponsePromise;
    expect(compactResponse.ok()).toBe(true);

    // Compaction summarizes with the System model, so its level must reach the
    // same endpoint on a request the agent never issued.
    const summarizerRequests = upstreamCompletions.filter(
      (body) => !Array.isArray(body.tools),
    );
    expect(summarizerRequests.map((body) => body.reasoning_effort)).toContain(
      'high',
    );

    const match = new URL(page.url()).pathname.match(/^\/c\/([^/]+)/);
    if (match) chatId = match[1];
  } finally {
    if (chatId) {
      const deleted = await request.delete(`/api/chats/${chatId}`);
      expect([200, 204, 404]).toContain(deleted.status());
    }
  }
});
