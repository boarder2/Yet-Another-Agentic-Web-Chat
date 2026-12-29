import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from '../fixtures';
import { DashboardPage } from '../pages/DashboardPage';
import { expectComposerPopover } from '../utils/composerPopover';
import { listWidgets, refreshWidget, seedWidgets } from '../utils/seed';

const DIRECT_ANSWER = 'This is a deterministic test answer.';
const LONG_ANSWER = 'Paragraph 1 of a deterministic long test answer.';
const LOADING = '[data-list-state="loading"][data-list-layout="compact"]';

const ALPHA = {
  id: 'widget-test-alpha',
  title: 'Test Widget Alpha',
  layout: { x: 0, y: 0, w: 4, h: 4 },
};
const BETA = {
  id: 'widget-test-beta',
  title: 'Test Widget Beta',
  model: 'test-long',
  layout: { x: 6, y: 0, w: 4, h: 4 },
};

async function openWidgetCreator(page: Page): Promise<void> {
  await new DashboardPage(page).goto();
  await page.getByRole('button', { name: 'Create Your First Widget' }).click();
}

async function enterEditMode(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Switch to Edit Mode' }).click();
  await expect(
    page.getByRole('button', { name: 'Switch to View Mode' }),
  ).toBeVisible();
}

const card = (page: Page, title: string): Locator =>
  page.locator('.react-grid-item').filter({
    has: page.getByRole('heading', { name: title, exact: true }),
  });

/** Creates an AI widget from the open "Create New Widget" dialog. */
async function fillNewWidget(page: Page, title: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Widget Title', { exact: true }).fill(title);
  await dialog.getByLabel('LLM Prompt', { exact: true }).fill('test');
  await dialog.locator('button:has(svg.lucide-cpu)').click();
  await (
    await expectComposerPopover(page, 'Select Chat Model')
  )
    .getByText('Test (direct)', { exact: true })
    .click();
  await dialog.getByRole('button', { name: 'Create Widget' }).click();
  await expect(dialog).toBeHidden();
}

/** Drags `handle` sideways by whole columns of a four-column-wide widget. */
async function dragColumns(
  page: Page,
  widget: Locator,
  handle: Locator,
  columns: number,
): Promise<void> {
  const box = (await widget.boundingBox())!;
  const step = (box.width + 16) / 4;
  await handle.hover();
  const start = (await handle.boundingBox())!;
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  const saved = page.waitForResponse('**/api/dashboard/widgets/layouts');
  await page.mouse.down();
  await page.mouse.move(x + columns * step, y, { steps: 10 });
  await page.mouse.up();
  expect((await saved).status()).toBe(204);
}

test.describe('dashboard', () => {
  // Widgets are instance-wide, so every test starts and leaves with none.
  test.beforeEach(({ request }) => seedWidgets(request, []));
  test.afterEach(({ request }) => seedWidgets(request, []));

  test('renders the heading and the empty-state board when no widgets exist', async ({
    page,
  }) => {
    const dashboard = new DashboardPage(page);
    await dashboard.goto();

    await expect(dashboard.heading).toBeVisible();
    // The isolated test DB has no widgets, so the welcome/empty state shows.
    await expect(dashboard.emptyTitle).toBeVisible();

    const empty = page.locator(
      '[data-list-state="empty"][data-list-layout="page"]',
    );
    await expect(empty).toBeVisible();
    await expect(
      empty.getByRole('heading', {
        name: 'Welcome to your Dashboard',
        exact: true,
      }),
    ).toBeVisible();
    await expect(empty).toContainText(
      'Create your first widget to get started with personalized information',
    );
    await expect(empty).toContainText(
      'Widgets let you fetch content from any URL and process it with AI to show exactly what you need.',
    );
    await expect(
      empty.getByRole('button', { name: 'Create Your First Widget' }),
    ).toBeVisible();
  });

  test('code widget fields wire title and code validation captions', async ({
    page,
  }) => {
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({
        response,
        json: {
          ...body,
          codeExecution: { ...(body.codeExecution ?? {}), enabled: true },
        },
      });
    });
    await page.addInitScript(() => {
      localStorage.setItem('codeExecutionWarningAccepted', 'true');
    });

    const dashboard = new DashboardPage(page);
    await dashboard.goto();
    await page
      .getByRole('button', { name: 'Create Your First Widget' })
      .click();

    const chooser = page.getByRole('dialog');
    await chooser.getByRole('button', { name: /^Code Widget/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', { name: 'Create Code Widget', exact: true }),
    ).toBeVisible();

    await dialog
      .getByRole('button', { name: 'Runtime & API', exact: true })
      .click();
    await expect(dialog).toContainText('unique labels');
    await expect(dialog).toContainText('aligned numeric series');
    await expect(dialog).toContainText('positive total');
    await expect(dialog).toContainText('<Chart id="cN"/>');
    await expect(dialog).toContainText(
      '100 labels, 15 series, and 20 pie slices',
    );
    await expect(dialog).toContainText(
      'Canonical data/xKey chart source is not accepted',
    );

    const code = dialog.getByLabel('Code', { exact: true });
    await expect(code).toBeVisible();

    const refreshGroup = dialog.getByRole('group', {
      name: 'Refresh Frequency',
      exact: true,
    });
    await expect(
      refreshGroup.getByRole('spinbutton', {
        name: 'Refresh frequency',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      refreshGroup.getByRole('combobox', {
        name: 'Refresh unit',
        exact: true,
      }),
    ).toBeVisible();

    const sources = dialog.getByRole('group', {
      name: 'Widget sources',
      exact: true,
    });
    await dialog
      .getByRole('button', { name: 'Add Source', exact: true })
      .click();
    await expect(
      sources.getByRole('textbox', { name: 'Source URL 1', exact: true }),
    ).toBeVisible();
    await expect(
      sources.getByRole('combobox', {
        name: 'Source type 1',
        exact: true,
      }),
    ).toBeVisible();

    await code.fill('');
    await dialog
      .getByRole('button', { name: 'Create Widget', exact: true })
      .click();

    const title = dialog.getByLabel('Widget Title', { exact: true });
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    const titleDescribedBy = await title.getAttribute('aria-describedby');
    expect(titleDescribedBy).not.toBeNull();
    await expect(dialog.locator(`[id="${titleDescribedBy}"]`)).toHaveText(
      'Title is required.',
    );

    const codeGroup = dialog.getByRole('group', {
      name: 'Code',
      exact: true,
    });
    await expect(codeGroup.locator('legend')).toHaveText('Code');
    await expect(codeGroup).toHaveAttribute('aria-invalid', 'true');
    const codeDescribedBy = await codeGroup.getAttribute('aria-describedby');
    expect(codeDescribedBy).not.toBeNull();
    await expect(dialog.locator(`[id="${codeDescribedBy}"]`)).toHaveText(
      'Code is required.',
    );
  });

  test('LLM widget composite fields name every source and refresh control', async ({
    page,
  }) => {
    await openWidgetCreator(page);

    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', {
        name: 'Create New Widget',
        exact: true,
      }),
    ).toBeVisible();

    const sourceField = dialog.getByRole('group', {
      name: 'Source URLs',
      exact: true,
    });
    const sources = sourceField.getByRole('group', {
      name: 'Widget sources',
      exact: true,
    });
    await expect(
      sources.getByRole('textbox', { name: 'Source URL 1', exact: true }),
    ).toBeVisible();
    await expect(
      sources.getByRole('combobox', {
        name: 'Source type 1',
        exact: true,
      }),
    ).toBeVisible();

    const refreshField = dialog.getByRole('group', {
      name: 'Refresh Frequency',
      exact: true,
    });
    await expect(
      refreshField.getByRole('spinbutton', {
        name: 'Refresh frequency',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      refreshField.getByRole('combobox', {
        name: 'Refresh unit',
        exact: true,
      }),
    ).toBeVisible();

    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
  });

  test('shows a compact widget loading state during refresh and restores content afterward', async ({
    page,
    request,
  }) => {
    await seedWidgets(request, [ALPHA]);
    await refreshWidget(request, ALPHA.id);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/dashboard/widgets/*/refresh', async (route) => {
      await held;
      const response = await route.fetch();
      const { widget } = await response.json();
      await route.fulfill({
        response,
        json: { widget: { ...widget, content: 'Refreshed alpha content' } },
      });
    });

    try {
      await new DashboardPage(page).goto();
      await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();

      await page
        .getByRole('button', { name: 'Refresh All Widgets', exact: true })
        .click();

      const loading = page.locator(LOADING);
      await expect(loading).toBeVisible();
      await expect(loading).toContainText('Loading content...');
      await expect(loading.locator('svg')).toHaveAttribute('width', '20');
      await expect(loading.locator('svg')).toHaveAttribute('height', '20');

      release();
      await expect(loading).toBeHidden();
      await expect(page.getByText('Refreshed alpha content')).toBeVisible();
    } finally {
      release();
    }
  });

  test('a widget exported mid-refresh loads with content and a usable refresh button', async ({
    page,
    request,
  }) => {
    await seedWidgets(request, [{ ...ALPHA, isLoading: true }]);
    await refreshWidget(request, ALPHA.id);

    await new DashboardPage(page).goto();
    await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();
    await expect(page.locator('[data-list-state="loading"]')).toHaveCount(0);
    await enterEditMode(page);
    await expect(
      page.getByRole('button', { name: 'Refresh Widget', exact: true }),
    ).toBeEnabled();
  });

  test('renders seeded widgets with stored content and hides empty state', async ({
    page,
    request,
  }) => {
    await seedWidgets(request, [ALPHA, BETA]);
    await refreshWidget(request, ALPHA.id);
    await refreshWidget(request, BETA.id);
    const refreshes: Request[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/refresh')) refreshes.push(r);
    });

    const dashboard = new DashboardPage(page);
    await dashboard.goto();

    await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();
    await expect(page.getByText(LONG_ANSWER)).toBeVisible();
    await expect(dashboard.emptyTitle).not.toBeVisible();

    // View mode shows content alone; titles appear in edit mode.
    await enterEditMode(page);
    await expect(card(page, ALPHA.title)).toBeVisible();
    await expect(card(page, BETA.title)).toBeVisible();
    expect(refreshes).toHaveLength(0);
  });

  test('a new widget loads its content after creation', async ({
    page,
    request,
  }) => {
    await openWidgetCreator(page);
    await fillNewWidget(page, 'Brand new');

    await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();
    expect(await listWidgets(request)).toMatchObject([
      { title: 'Brand new', content: DIRECT_ANSWER, error: null },
    ]);

    await page.reload();
    await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();
  });

  test('a board left open keeps a widget another browser adds', async ({
    page,
    request,
    browser,
  }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await seedWidgets(request, [ALPHA]);
    await new DashboardPage(page).goto();
    await enterEditMode(page);
    await expect(card(page, ALPHA.title)).toContainText(DIRECT_ANSWER);

    // A context of its own: another device, sharing no localStorage.
    const other = await browser.newContext();
    try {
      const otherPage = await other.newPage();
      await new DashboardPage(otherPage).goto();
      await enterEditMode(otherPage);
      await otherPage.getByRole('button', { name: 'Add New Widget' }).click();
      await fillNewWidget(otherPage, 'From elsewhere');
      await expect(card(otherPage, 'From elsewhere')).toContainText(
        DIRECT_ANSWER,
      );
    } finally {
      await other.close();
    }

    const refreshed = page.waitForResponse('**/widgets/*/refresh');
    await page.getByRole('button', { name: 'Refresh All Widgets' }).click();
    await refreshed;
    const alpha = card(page, ALPHA.title);
    await expect(alpha).toContainText(DIRECT_ANSWER);
    await dragColumns(page, alpha, alpha.getByTitle('Drag to move widget'), 2);

    await page.reload();
    await enterEditMode(page);
    await expect(alpha).toBeVisible();
    await expect(card(page, 'From elsewhere')).toBeVisible();
    expect(await listWidgets(request)).toMatchObject([
      { title: ALPHA.title, layout: { ...ALPHA.layout, x: 2 } },
      { title: 'From elsewhere', layout: { x: 6, y: 0 } },
    ]);
  });

  test('a stale edit is refused and keeps the dialog and draft open', async ({
    page,
    request,
  }) => {
    const [seeded] = await seedWidgets(request, [ALPHA]);
    await refreshWidget(request, ALPHA.id);
    await new DashboardPage(page).goto();
    await enterEditMode(page);
    await page.getByRole('button', { name: 'Edit Widget' }).click();
    const dialog = page.getByRole('dialog');
    const title = dialog.getByLabel('Widget Title', { exact: true });
    await expect(title).toHaveValue(ALPHA.title);
    await title.fill('My draft');

    const edit = await request.patch(`/api/dashboard/widgets/${ALPHA.id}`, {
      data: {
        revision: seeded.revision,
        config: {
          widgetType: 'llm',
          title: 'Changed elsewhere',
          prompt: 'test',
          provider: 'test',
          model: 'test-direct',
          refreshFrequency: 60,
          refreshUnit: 'minutes',
        },
      },
    });
    expect(edit.status()).toBe(200);

    const refused = page.waitForResponse(
      (r) => r.request().method() === 'PATCH',
    );
    await dialog.getByRole('button', { name: 'Update Widget' }).click();
    expect((await refused).status()).toBe(409);
    await expect(
      page.getByText(
        'This widget was changed elsewhere. Copy your draft, then close and reopen the editor',
      ),
    ).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(title).toHaveValue('My draft');
    expect(await listWidgets(request)).toMatchObject([
      { title: 'Changed elsewhere' },
    ]);
  });

  test('only a real theme change in another tab expires widget output', async ({
    page,
    request,
    context,
  }) => {
    await seedWidgets(request, [ALPHA]);
    await refreshWidget(request, ALPHA.id);
    await new DashboardPage(page).goto();
    await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();
    const expiries: Request[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/widgets/expire')) expiries.push(r);
    });
    await page.evaluate(() => {
      window.addEventListener('storage', ({ key }) => {
        if (key) document.documentElement.dataset.lastStorageKey = key;
      });
    });
    const root = page.locator('html');

    // No board here, so any expiry comes from the first tab.
    const other = await context.newPage();
    await other.goto('/settings');
    await other.evaluate(() => localStorage.setItem('e2eUnrelated', '1'));
    await expect(root).toHaveAttribute('data-last-storage-key', 'e2eUnrelated');
    // Requests are reported in order, so an expiry would show up before this.
    await page.evaluate(() => fetch('/api/dashboard/widgets'));
    expect(expiries).toHaveLength(0);

    const expired = page.waitForResponse('**/api/dashboard/widgets/expire');
    await other.evaluate(() => localStorage.setItem('appTheme', 'light'));
    expect((await expired).status()).toBe(204);
    await expect(root).toHaveAttribute('data-theme', 'light');
    expect(expiries).toHaveLength(1);
    expect(await listWidgets(request)).toMatchObject([{ expiresAt: null }]);
    await other.close();
  });

  test('moving and resizing a widget persists after a reload', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await seedWidgets(request, [ALPHA]);
    await refreshWidget(request, ALPHA.id);
    await new DashboardPage(page).goto();
    await enterEditMode(page);
    const alpha = card(page, ALPHA.title);

    await dragColumns(page, alpha, alpha.getByTitle('Drag to move widget'), 3);
    await dragColumns(
      page,
      alpha,
      alpha.locator('.react-resizable-handle-se'),
      2,
    );
    const layout = { ...ALPHA.layout, x: 3, w: 6 };
    expect(await listWidgets(request)).toMatchObject([{ layout }]);

    await page.reload();
    await enterEditMode(page);
    const grid = (await page.locator('.react-grid-layout').boundingBox())!;
    const column = (grid.width + 16) / 12;
    await expect
      .poll(async () => {
        const box = (await alpha.boundingBox())!;
        return {
          x: Math.round((box.x - grid.x) / column),
          w: Math.round((box.width + 16) / column),
        };
      })
      .toEqual({ x: layout.x, w: layout.w });
  });

  test('using the board leaves no widgets in browser storage or settings', async ({
    page,
    request,
  }) => {
    await openWidgetCreator(page);
    await fillNewWidget(page, 'Server owned');
    await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();
    const refreshed = page.waitForResponse('**/widgets/*/refresh');
    await page.getByRole('button', { name: 'Refresh All Widgets' }).click();
    await refreshed;
    await page.reload();
    await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();

    const keys = ['yaawc_dashboard_widgets', 'yaawc_dashboard_cache'];
    const stored = await page.evaluate(() => Object.keys(localStorage));
    const synced = await (await request.get('/api/settings')).json();
    for (const key of keys) {
      expect(stored).not.toContain(key);
      expect(synced).not.toHaveProperty(key);
    }
  });

  for (const { surface, path, absent } of [
    { surface: 'dashboard', path: '/dashboard', absent: 'Create Your First' },
    { surface: 'home page', path: '/', absent: 'Add widget' },
  ]) {
    test(`a failed load on the ${surface} shows an error with a retry, not an empty board`, async ({
      page,
      request,
    }) => {
      await seedWidgets(request, [{ ...ALPHA, showOnHome: true }]);
      await refreshWidget(request, ALPHA.id);
      const list = '**/api/dashboard/widgets';
      await page.route(list, (route) =>
        route.fulfill({ status: 500, json: { error: 'Database is locked' } }),
      );

      await page.goto(path);
      // The query retries for some seconds before giving up.
      await expect(page.getByText("Couldn't load your widgets")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByRole('button', { name: absent })).toHaveCount(0);

      await page.unroute(list);
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByText(DIRECT_ANSWER)).toBeVisible();
    });
  }
});
