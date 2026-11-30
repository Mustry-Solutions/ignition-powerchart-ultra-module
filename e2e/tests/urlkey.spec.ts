import { Page } from '@playwright/test';
import { SESSION, chartAction, expect, openChart, signIn, test, toggleTag, unique } from './helpers';

// The sample's /twocharts page: two full charts that both keep the default urlKey "pcu".

/** The pens and span of the chart state under #pcu=, or null when there is none. */
function stateInUrl(page: Page): { pens: string[]; span: number } | null {
    const m = /[#&]pcu=1\.([^&]*)/.exec(new URL(page.url()).hash);
    if (!m) return null;
    const j = JSON.parse(Buffer.from(m[1], 'base64url').toString());
    return { pens: j.pens.map((p: { path: string }) => p.path), span: j.span ?? j.end - j.start };
}

async function pick(page: Page, root: ReturnType<Page['getByTestId']>, label: string) {
    await root.getByTestId('pcu-range').click();
    await page.getByTestId('pcu-tp-quick-item').filter({ hasText: new RegExp(`^${label}$`) }).click();
    await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
}

test('of two charts with the same urlKey only the first keeps the URL', async ({ page }) => {
    await openChart(page, '/twocharts');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const [first, second] = [roots.nth(0), roots.nth(1)];
    await expect(first).toHaveAttribute('data-url', 'own');
    await expect(second).toHaveAttribute('data-url', 'shared');
    // (The Designer's warning is for the Designer only.)
    await expect(page.getByTestId('pcu-urlkey-warning')).toHaveCount(0);
    await expect.poll(() => stateInUrl(page)?.pens).toEqual(['[default]PowerChartDemo/Line1/Flow']);

    // The second chart's changes never reach the URL; the first chart's do.
    await pick(page, second, 'Last 24 hours');
    await expect(second).toHaveAttribute('data-span', String(24 * 3600_000));
    await page.waitForTimeout(1000);
    expect(stateInUrl(page)).toEqual({ pens: ['[default]PowerChartDemo/Line1/Flow'], span: 8 * 3600_000 });
    await pick(page, first, 'Last 1 hour');
    await expect.poll(() => stateInUrl(page)).toEqual({ pens: ['[default]PowerChartDemo/Line1/Flow'], span: 3600_000 });

    // After a reload each chart opens with its own pens: the first from the URL, the second as the view sets it.
    await page.reload();
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await expect(first).toHaveAttribute('data-span', String(3600_000));
    await expect(first.getByTestId('pcu-legend')).toContainText('Line1/Flow');
    await expect(second).toHaveAttribute('data-span', String(8 * 3600_000));
    await expect(second.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(second.getByTestId('pcu-legend')).not.toContainText('Line1/Flow');

    // Browser Back on the page leaves the second chart as it is (it has nothing in the address to go back to).
    await pick(page, second, 'Last 24 hours');
    await page.evaluate(() => { window.location.hash = `${window.location.hash}&other=1`; });
    await expect.poll(() => new URL(page.url()).hash).toContain('other=1');
    await page.goBack();
    await expect.poll(() => new URL(page.url()).hash).not.toContain('other=1');
    await page.waitForTimeout(1000);
    await expect(second).toHaveAttribute('data-span', String(24 * 3600_000));
    await expect(second.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(first).toHaveAttribute('data-span', String(3600_000));
});

test('a copied link carries only its own chart\'s state, never the other chart\'s on the page', async ({ browser }) => {
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    await openChart(page, '/twocharts');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const [first, second] = [roots.nth(0), roots.nth(1)];
    await expect.poll(() => stateInUrl(page)?.pens).toEqual(['[default]PowerChartDemo/Line1/Flow']);
    await page.evaluate(() => { window.location.hash = `${window.location.hash}&other=1`; });
    await expect.poll(() => new URL(page.url()).hash).toContain('other=1');
    const copied = async (root: typeof first) => {
        await root.getByTestId('pcu-chart-menu').click();
        await root.getByTestId('pcu-copy-link').click();
        await expect(page.getByTestId('pcu-toast').first()).toContainText('Link copied');
        return new URL(await page.evaluate(() => navigator.clipboard.readText()));
    };
    // The first chart's link: its own entry only.
    const own = await copied(first);
    expect(own.hash).toMatch(/^#pcu=1\.[A-Za-z0-9_-]+$/);
    // The second chart stays out of the URL: its link has no fragment, not the first chart's state.
    const other = await copied(second);
    expect(other.pathname).toBe(`${SESSION}/twocharts`);
    expect(other.hash).toBe('');
    await context.close();
});

test('a saved chart opened in the chart that stays out of the URL leaves the address alone, and its link carries no other chart', async ({ browser }) => {
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    await openChart(page, '/trends');
    await signIn(page, 'alice');
    // A saved chart of alice's, shown on its own page.
    const title = unique('E2E urlkey');
    await page.goto(`${SESSION}/trends`);
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const id = page.url().split('#')[0].split('/').pop()!;

    await openChart(page, '/twocharts');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const [first, second] = [roots.nth(0), roots.nth(1)];
    await expect(second).toHaveAttribute('data-url', 'shared');
    await expect.poll(() => stateInUrl(page)?.pens).toEqual(['[default]PowerChartDemo/Line1/Flow']);
    const before = new URL(page.url());
    // The second chart opens the saved chart: the address (page and fragment) stays the first chart's.
    await second.getByTestId('pcu-panel-toggle').click();
    await second.getByTestId('pcu-tab-charts').click();
    await second.locator(`[data-testid=pcu-chart-item][data-id="${id}"]`).first().click();
    await expect(second.getByTestId('pcu-title')).toContainText(title);
    await page.waitForTimeout(1000);
    expect(new URL(page.url()).pathname).toBe(before.pathname);
    expect(stateInUrl(page)?.pens).toEqual(['[default]PowerChartDemo/Line1/Flow']);
    // Its link opens the saved chart as saved, without the first chart's state.
    await second.getByTestId('pcu-chart-menu').click();
    await second.getByTestId('pcu-copy-link').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Link copied');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(link).pathname).toBe(`${SESSION}/trends/${id}`);
    expect(new URL(link).hash).toBe('');
    // The first chart's state is still only its own.
    await expect(first.getByTestId('pcu-legend')).toContainText('Line1/Flow');

    await page.goto(`${SESSION}/trends/${id}`);
    await expect(page.getByTestId('pcu-title')).toContainText(title);
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await context.close();
});

test('a tile beside a saved chart\'s page opens the chart it is given, not the one in the address', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await openChart(page, '/pinned');
    await signIn(page, 'alice');
    await openChart(page, '/pinned');
    const main = page.getByTestId('pcu-root').first();
    // Two saved charts of alice's: A with the page's pen, B with the tank level.
    const save = async (title: string) => {
        await main.getByTestId('pcu-save').click();
        await page.getByTestId('pcu-dialog-title').fill(title);
        await page.getByTestId('pcu-vis-private').check();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page).toHaveURL(/\/pinned\/[A-Za-z0-9]{16}/);
        return page.url().split('#')[0].split('/').pop()!;
    };
    const a = await save(unique('E2E pinned A'));
    await chartAction(page, 'pcu-new');
    await expect(page).toHaveURL(/\/pinned(#.*)?$/);
    await toggleTag(page, '[default]PowerChartDemo/Line1/Flow');
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await expect(main.getByTestId('pcu-legend')).not.toContainText('Line1/Flow');
    const b = await save(unique('E2E pinned B'));
    expect(b).not.toBe(a);

    // On A's page, the tile is given B: it shows B, the page goes on showing A.
    await openChart(page, `/pinned/${a}`);
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2);
    const tile = roots.nth(1);
    await page.locator('#tileId input, input[placeholder="Saved chart id for the tile"]').first().fill(b);
    await page.keyboard.press('Enter');
    await expect(tile.getByTestId('pcu-legend')).toContainText('Tank/Level', { timeout: 30_000 });
    await expect(tile.getByTestId('pcu-legend')).not.toContainText('Line1/Flow');
    await expect(roots.nth(0).getByTestId('pcu-legend')).toContainText('Line1/Flow');
    await page.waitForTimeout(1000);
    expect(new URL(page.url()).pathname).toBe(`${SESSION}/pinned/${a}`);

    for (const id of [a, b]) {
        await openChart(page, `/pinned/${id}`);
        await chartAction(page, 'pcu-delete');
        await page.getByTestId('pcu-dialog-ok').click();
    }
    await context.close();
});

test('a tile whose chartId is cleared while its chart is on its way does not open it', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    // (Holds the gateway's answer that opens the chart titled `holdTitle` on its way to the browser.)
    let holdTitle: string | null = null;
    let held: string | null = null;
    let toBrowser: ((m: string) => void) | null = null;
    await page.routeWebSocket(/\/system\/pws\//, (ws) => {
        const server = ws.connectToServer();
        toBrowser = (m) => ws.send(m);
        ws.onMessage((m) => server.send(m));
        server.onMessage((m) => {
            const text = String(m);
            if (holdTitle && held === null && text.startsWith('event-fired:') && text.includes(holdTitle) && /"state":\s*\{/.test(text)) {
                held = text;
                return;
            }
            ws.send(m);
        });
    });
    await openChart(page, '/pinned');
    await signIn(page, 'alice');
    await openChart(page, '/pinned');
    const main = page.getByTestId('pcu-root').first();
    // A saved chart of alice's with the tank level.
    await chartAction(page, 'pcu-new');
    await toggleTag(page, '[default]PowerChartDemo/Line1/Flow');
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await main.getByTestId('pcu-save').click();
    const title = unique('E2E pinned cleared');
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page).toHaveURL(/\/pinned\/[A-Za-z0-9]{16}/);
    const id = page.url().split('#')[0].split('/').pop()!;

    await openChart(page, '/pinned');
    const tile = page.getByTestId('pcu-root').nth(1);
    const field = page.locator('#tileId input, input[placeholder="Saved chart id for the tile"]').first();
    holdTitle = title;
    await field.fill(id);
    await page.keyboard.press('Enter');
    await expect(tile).toHaveAttribute('data-chart-id', id);
    await expect.poll(() => held !== null).toBe(true);
    // The binding clears before the gateway answers: the answer comes, the chart does not open.
    await field.fill('');
    await page.keyboard.press('Enter');
    await expect(tile).toHaveAttribute('data-chart-id', '');
    holdTitle = null;
    toBrowser!(held!);
    await page.waitForTimeout(2000);
    await expect(tile).not.toContainText('Tank/Level');

    await openChart(page, `/pinned/${id}`);
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await context.close();
});
