import { Page } from '@playwright/test';
import { chartAction, expect, openChart, openTab, preset, sessionAs, test, unique } from './helpers';

// The sample's /switch page: two buttons set the chart's configuration from the gateway, as a
// binding would. The restricted configuration reads only Line1.
test('a switch of configuration reads the chart again under the new one: history and bars of a fixed range', async ({ page }) => {
    test.setTimeout(120_000);
    await openChart(page, '/switch');
    // A fixed range, which no clock reads again: yesterday.
    await preset(page, 'Yesterday');
    await openTab(page, 'pens');
    const row = (name: string) => page.getByTestId('pcu-pen').filter({ hasText: name });
    // Line2's flow as bars per hour; its pressure as a line.
    await row('Line2/Flow').getByTestId('pcu-pen-edit').click();
    const editor = page.getByTestId('pcu-pen-editor');
    await editor.getByTestId('pcu-pen-show-as').selectOption('bar');
    await editor.getByTestId('pcu-pen-bars').getByTestId('pcu-bars-unit').selectOption('hour');
    await editor.getByTestId('pcu-pen-bars').getByTestId('pcu-bars-value').selectOption('sum');
    await expect(editor.getByTestId('pcu-pen-editor-stat')).toHaveText(/^24 bars, sum per hour/, { timeout: 30_000 });
    await editor.getByTestId('pcu-pen-editor-done').click();
    await expect(row('Line2/Pressure').locator('.pcu-pen__stat')).toContainText(/points/, { timeout: 30_000 });
    await expect(row('Line2/Flow').locator('.pcu-error')).toHaveCount(0);

    // Restricted: Line2 is outside its root. Nothing read under the default configuration stays.
    await page.getByRole('button', { name: 'Restricted', exact: true }).click();
    await expect(page.getByText('restricted', { exact: true })).toBeVisible();
    await expect(row('Line2/Flow').locator('.pcu-error')).toBeVisible({ timeout: 30_000 });
    await expect(row('Line2/Pressure').locator('.pcu-error')).toBeVisible({ timeout: 30_000 });
    await expect(row('Line2/Flow')).not.toContainText(/\d+ bars/);
    // Line1 is allowed in both: read again, and shown.
    await expect(row('Line1/Flow').locator('.pcu-pen__stat')).toContainText(/points/, { timeout: 30_000 });
    await expect(row('Line1/Flow').locator('.pcu-error')).toHaveCount(0);
    // On the chart only Line1 has values: the bars and line read under the default configuration are gone.
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    const box = (name: string) => page.getByTestId('pcu-trace-box').filter({ hasText: name });
    await expect(async () => {
        await page.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
        await page.mouse.move(plot.x + plot.width * 0.55, plot.y + plot.height * 0.5);
        await expect(box('Line1/Flow')).toHaveText(/^-?[\d,.]+/, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    // (A box says a value first: these have none.)
    await expect(box('Line2/Flow').filter({ hasText: /^-?[\d,.]+/ })).toHaveCount(0);
    await expect(box('Line2/Pressure').filter({ hasText: /^-?[\d,.]+/ })).toHaveCount(0);
    await page.mouse.move(1, 1);

    // And back: read again under the default configuration.
    await page.getByRole('button', { name: 'Default', exact: true }).click();
    await expect(row('Line2/Flow').locator('.pcu-error')).toHaveCount(0, { timeout: 30_000 });
    await expect(row('Line2/Flow').locator('.pcu-pen__stat')).toContainText(/^24 bars/, { timeout: 30_000 });
    await expect(row('Line2/Pressure').locator('.pcu-pen__stat')).toContainText(/points/, { timeout: 30_000 });
});

const configure = async (page: Page, name: 'Default' | 'Restricted') => {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByText(name.toLowerCase(), { exact: true })).toBeVisible();
};

/** Saves the chart on screen as a new private chart; returns its id (from the Charts list: /switch keeps no chart in its path). */
async function saveNew(page: Page, title: string): Promise<string> {
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-title-text')).toHaveText(title);
    await openTab(page, 'charts');
    const item = page.getByTestId('pcu-charts-mine').getByTestId('pcu-chart-item').filter({ hasText: title });
    await expect(item).toHaveCount(1, { timeout: 30_000 });
    return (await item.getAttribute('data-id'))!;
}

async function remove(page: Page, title: string): Promise<void> {
    await expect(page.getByTestId('pcu-title-text')).toHaveText(title);
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Chart deleted');
}

const mine = (page: Page, title: string) => page.getByTestId('pcu-charts-mine').getByTestId('pcu-chart-item').filter({ hasText: title });

test('a switch of configuration: the saved chart opened from the list goes, its list too, and the tag tree and search start again', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await sessionAs(browser, 'bob', '/switch');
    const title = unique('E2E switch');
    await saveNew(page, title);

    // The tag tree under the default configuration's root, with Line2 open, and a search.
    await openTab(page, 'tags');
    const folder = (path: string) => page.locator(`[data-testid=pcu-folder][data-path="[default]PowerChartDemo${path}"]`);
    await folder('/Line2').click();
    await expect(page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line2/Flow"]')).toBeVisible();
    await page.getByTestId('pcu-search').fill('Pressure');
    await expect(page.getByRole('tree', { name: 'Matching tags' }).locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line2/Pressure"]'))
        .toBeVisible({ timeout: 30_000 });

    // Restricted (another chart table, Line1 only): nothing of the default configuration's saved chart, list or tree stays.
    await configure(page, 'Restricted');
    await expect(page.getByTestId('pcu-title-text')).toHaveText('Unsaved chart', { timeout: 30_000 });
    await expect(page.getByTestId('pcu-star')).toHaveCount(0);
    await expect(page.getByTestId('pcu-search')).toHaveValue('');
    await expect(page.getByRole('tree', { name: 'Matching tags' })).toHaveCount(0);
    await expect(folder('/Line1')).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
    await expect(page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Flow"]')).toBeVisible();
    await expect(folder('/Line2')).toHaveCount(0);
    await expect(page.locator('[data-testid=pcu-tag][data-path^="[default]PowerChartDemo/Line2"]')).toHaveCount(0);
    await openTab(page, 'charts');
    await expect(page.getByTestId('pcu-charts-mine')).toBeVisible({ timeout: 30_000 });
    await expect(mine(page, title)).toHaveCount(0);

    // Back: the view asks for no saved chart, so the chart stays unsaved; the list has it again.
    await configure(page, 'Default');
    await expect(mine(page, title)).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId('pcu-title-text')).toHaveText('Unsaved chart');
    await openTab(page, 'tags');
    await expect(folder('/Line2')).toBeVisible({ timeout: 30_000 });
    await openTab(page, 'charts');
    await mine(page, title).click();
    await remove(page, title);
    await context.close();
});

test('a switch of configuration: a saved chart the view asks for opens again under the new one, with its access checked there', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await sessionAs(browser, 'bob', '/switch');
    const title = unique('E2E switch asked');
    const id = await saveNew(page, title);
    await openChart(page, `/switch/${id}`);
    await expect(page.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });

    // Restricted has another chart table: no chart of that id there.
    await configure(page, 'Restricted');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link.', { timeout: 30_000 });
    await expect(page.getByTestId('pcu-title-text')).toHaveText('Unsaved chart');

    // Back under the default configuration it opens again.
    await configure(page, 'Default');
    await expect(page.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    await remove(page, title);
    await context.close();
});

/**
 * Holds the gateway's first answer to the chart's init on its way to the browser (every other
 * message passes), so the configuration can change while the chart starts. `release` sends it on,
 * as it was or as a failure.
 */
async function holdInit(page: Page) {
    let held: string | null = null;
    let send: ((m: string) => void) | null = null;
    await page.routeWebSocket(/\/system\/pws\//, (ws) => {
        const server = ws.connectToServer();
        send = (m) => ws.send(m);
        ws.onMessage((m) => server.send(m));
        server.onMessage((m) => {
            const text = String(m);
            if (held === null && text.startsWith('event-fired:') && /"eventName":\s*"response"/.test(text)
                && /"configuration":\s*\{/.test(text) && /"canStar"/.test(text)) {
                held = text;
                return;
            }
            ws.send(m);
        });
    });
    return {
        held: () => held !== null,
        release(fail = false) {
            const m = held!;
            send!(fail ? m.replace(/"ok":\s*true,\s*"data":\s*\{[\s\S]*\}\s*\}\s*\}\s*$/,
                '"ok": false, "error": {"code": "error", "message": "The gateway could not answer."}}}') : m);
        }
    };
}

/** The time picker's Last 30 days: within the default configuration's year, beyond the restricted one's 7 days. */
async function thirtyDaysAllowed(page: Page): Promise<boolean> {
    await page.getByTestId('pcu-range').click();
    const item = page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 30 days$/ });
    await expect(item).toBeVisible();
    const allowed = (await item.getAttribute('aria-disabled')) === null;
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
    return allowed;
}

test('a switch of configuration while the chart starts: the first init answer is dropped, the chart starts under the new one', async ({ page }) => {
    const init = await holdInit(page);
    await page.goto('/data/perspective/client/powerchart/switch');
    await expect(page.getByTestId('pcu-starting')).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => init.held(), { timeout: 30_000 }).toBe(true);
    await configure(page, 'Restricted');
    // The default configuration's answer arrives late: not used.
    init.release();
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    expect(await thirtyDaysAllowed(page)).toBe(false);
    await openTab(page, 'tags');
    await expect(page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line2"]')).toHaveCount(0);
});

test('a chart that could not start starts again when its configuration changes', async ({ page }) => {
    const init = await holdInit(page);
    await page.goto('/data/perspective/client/powerchart/switch');
    await expect.poll(() => init.held(), { timeout: 60_000 }).toBe(true);
    init.release(true);
    await expect(page.getByTestId('pcu-root')).toContainText('PowerChart Ultra could not start: The gateway could not answer.');
    await configure(page, 'Restricted');
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('pcu-range')).toBeVisible({ timeout: 30_000 });
    expect(await thirtyDaysAllowed(page)).toBe(false);
});

test('browser Back after a switch to a configuration with lower limits: the chart in the address opens within them, and says so', async ({ browser }) => {
    test.setTimeout(150_000);
    // The sample's /pair page: its main chart owns the path (/pair/:chartId), and two buttons switch its configuration.
    const { context, page } = await sessionAs(browser, 'bob', '/pair');
    const main = page.getByTestId('pcu-root').first();
    await expect(page.getByTestId('pcu-root')).toHaveCount(2, { timeout: 60_000 });
    // Four pens over the last 30 days, kept in the address of the new-chart page.
    await main.getByTestId('pcu-range').click();
    await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 30 days$/ }).click();
    await expect(main).toHaveAttribute('data-span', String(30 * 86_400_000));
    await expect(main.getByTestId('pcu-legend-item')).toHaveCount(4);
    await expect.poll(() => new URL(page.url()).hash).toMatch(/(^#|&)main=1\./);
    // Saved: its own page is pushed on top.
    const title = unique('E2E back limits');
    await main.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page).toHaveURL(/\/pair\/[A-Za-z0-9]{16}/);
    const id = page.url().split('#')[0].split('/').pop()!;

    // Restricted: at most 3 pens and 7 days, and another chart table. The page's path asks for the
    // saved chart, which opens again under it: that table has no such chart, so the chart says so
    // and shows the view's own chart within the limits (nothing is said of the chart it replaced).
    await configure(page, 'Restricted');
    await expect(main.getByTestId('pcu-notice').locator('span')).toHaveText('There is no chart at this link. Showing a new chart instead.', { timeout: 30_000 });
    await expect(main.getByTestId('pcu-legend-item')).toHaveCount(3);
    await expect(main).toHaveAttribute('data-span', String(8 * 3_600_000));
    await expect(main.getByTestId('pcu-title-text')).not.toHaveText(title);
    // Back to the new-chart page with the four pens over 30 days in its address: within the limits now.
    await page.goBack();
    await expect(page).toHaveURL(/\/pair(#.*)?$/);
    await expect(main.getByTestId('pcu-notice')).toContainText('This link has 4 pens and a chart here has at most 3', { timeout: 30_000 });
    await expect(main.getByTestId('pcu-notice')).toContainText('it shows the last 7 days');
    await expect(main.getByTestId('pcu-legend-item')).toHaveCount(3);
    await expect(main.getByTestId('pcu-legend')).not.toContainText('Line1/Mode');
    await expect(main).toHaveAttribute('data-span', String(7 * 86_400_000));

    await configure(page, 'Default');
    await openChart(page, `/pair/${id}`);
    await expect(main.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    await main.getByTestId('pcu-chart-menu').click();
    await main.getByTestId('pcu-delete').click();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    await context.close();
});
