import { Page } from '@playwright/test';
import { SESSION, chartAction, expect, openChart, sessionAs, signIn, test, toggleTag, unique } from './helpers';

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

/** The entry under a key of a link's or the address's fragment, as JSON, or null when there is none. */
function entryOf(url: string, key: string): Record<string, unknown> | null {
    const m = new RegExp(`[#&]${key}=1\\.([^&]*)`).exec(new URL(url).hash);
    return m ? JSON.parse(Buffer.from(m[1], 'base64url').toString()) : null;
}

test('two charts with their own keys on a saved chart\'s page: the second\'s link keeps the page and carries its own saved chart', async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    // The sample's /pair page: the main chart owns the path (/pair/:chartId), the side chart keeps its entry under "side".
    await openChart(page, '/pair');
    await signIn(page, 'alice');
    await openChart(page, '/pair');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const [main, side] = [roots.nth(0), roots.nth(1)];
    const save = async (root: typeof main, title: string) => {
        await root.getByTestId('pcu-save').click();
        await page.getByTestId('pcu-dialog-title').fill(title);
        await page.getByTestId('pcu-vis-private').check();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(root.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    };
    const titleA = unique('E2E pair main');
    const titleB = unique('E2E pair side');
    await save(main, titleA);
    await expect(page).toHaveURL(/\/pair\/[A-Za-z0-9]{16}/);
    const a = page.url().split('#')[0].split('/').pop()!;
    await save(side, titleB);
    // The side chart's saved chart goes in its own entry; the path stays the main chart's.
    await expect.poll(() => entryOf(page.url(), 'side')?.chart).toBeTruthy();
    const b = String(entryOf(page.url(), 'side')!.chart);
    expect(b).not.toBe(a);
    expect(new URL(page.url()).pathname).toBe(`${SESSION}/pair/${a}`);

    // Its copied link: the page's path, its own entry with its saved chart (no state: as saved).
    await side.getByTestId('pcu-chart-menu').click();
    await side.getByTestId('pcu-copy-link').click();
    await expect(page.getByTestId('pcu-toast').first()).toContainText('Link copied');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(link).pathname).toBe(`${SESSION}/pair/${a}`);
    expect(entryOf(link, 'side')).toEqual({ chart: b });
    expect(entryOf(link, 'main')).toBeNull();

    // Opened in another tab: each chart opens its own saved chart (both read through the gateway).
    const other = await context.newPage();
    await other.goto(link);
    const roots2 = other.getByTestId('pcu-root');
    await expect(roots2).toHaveCount(2, { timeout: 60_000 });
    await expect(roots2.nth(0).getByTestId('pcu-title-text')).toHaveText(titleA, { timeout: 30_000 });
    await expect(roots2.nth(1).getByTestId('pcu-title-text')).toHaveText(titleB, { timeout: 30_000 });
    await expect(roots2.nth(1).getByTestId('pcu-legend')).toContainText('Tank/Level');
    await other.close();

    // Someone else gets the link: the side chart's private chart does not open for them, and its title is not shown.
    const { context: bobs, page: bob } = await sessionAs(browser, 'bob', '/pair');
    await bob.goto(link);
    const roots3 = bob.getByTestId('pcu-root');
    await expect(roots3).toHaveCount(2, { timeout: 60_000 });
    await expect(roots3.nth(1).getByTestId('pcu-notice')).toBeVisible({ timeout: 30_000 });
    await expect(roots3.nth(1)).not.toContainText(titleB);
    await bobs.close();

    for (const root of [side, main]) {
        await root.getByTestId('pcu-chart-menu').click();
        await root.getByTestId('pcu-delete').click();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-toast').first()).toContainText('Chart deleted');
    }
    await context.close();
});

test('Back past a pasted link on a two-chart page takes the second chart back to the chart the page asks for', async ({ page }) => {
    test.setTimeout(150_000);
    await openChart(page, '/pair');
    await signIn(page, 'alice');
    await openChart(page, '/pair');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const side = roots.nth(1);
    // The side chart saved over a day, so its saved chart and its view's own chart (8 hours) differ.
    await pick(page, side, 'Last 24 hours');
    const title = unique('E2E pair back');
    await side.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(side.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    await expect.poll(() => entryOf(page.url(), 'side')?.chart).toBeTruthy();
    const pasted = `side=${/[#&]side=([^&]*)/.exec(new URL(page.url()).hash)![1]}`;

    // The page afresh, then the link pasted into the tab: the side chart opens the saved chart its entry names.
    await openChart(page, '/pair');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    await expect(side).toHaveAttribute('data-span', String(8 * 3600_000), { timeout: 30_000 });
    await page.evaluate((h) => { window.location.hash = h; }, pasted);
    await expect(side.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    await expect(side).toHaveAttribute('data-span', String(24 * 3600_000));

    // Back takes the entry away: the side chart shows its view's chart again, as the address says.
    await page.goBack();
    await expect(side).toHaveAttribute('data-span', String(8 * 3600_000), { timeout: 30_000 });
    // (Its entry then is the view's chart, as on the page afresh: no saved chart named.)
    await expect.poll(() => entryOf(page.url(), 'side')?.span).toBe(8 * 3600_000);
    expect(entryOf(page.url(), 'side')?.chart).toBeUndefined();
    await expect(side).not.toContainText(title);
    await expect(side.getByTestId('pcu-legend')).toContainText('Tank/Level');
    // Forward brings the link back.
    await page.goForward();
    await expect(side.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });

    await side.getByTestId('pcu-chart-menu').click();
    await side.getByTestId('pcu-delete').click();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast').first()).toContainText('Chart deleted');
});

test('a link\'s saved chart in the second chart stays, with its state, when that chart\'s chartId binding comes after it opened', async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openChart(page, '/pair');
    await signIn(page, 'alice');
    await openChart(page, '/pair');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const side = roots.nth(1);
    // The title can show before the URL entry names the new saved chart: wait for an id other
    // than the one the side chart had before this save.
    const save = async (title: string) => {
        const before = entryOf(page.url(), 'side')?.chart;
        await side.getByTestId('pcu-save').click();
        await page.getByTestId('pcu-dialog-title').fill(title);
        await page.getByTestId('pcu-vis-private').check();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(side.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
        await expect.poll(() => {
            const chart = entryOf(page.url(), 'side')?.chart;
            return Boolean(chart) && chart !== before;
        }).toBe(true);
        return String(entryOf(page.url(), 'side')!.chart);
    };
    // Two saved charts of the side chart's: A, and B over a day, then B changed to a week, not saved.
    const titleA = unique('E2E side A');
    const titleB = unique('E2E side B');
    const a = await save(titleA);
    await side.getByTestId('pcu-chart-menu').click();
    await side.getByTestId('pcu-new').click();
    await expect(side.getByTestId('pcu-title-text')).not.toHaveText(titleA);
    await pick(page, side, 'Last 24 hours');
    const b = await save(titleB);
    expect(b).not.toBe(a);
    await pick(page, side, 'Last 7 days');
    await expect(side.getByTestId('pcu-changed')).toBeVisible();
    await expect.poll(() => entryOf(page.url(), 'side')?.span).toBe(7 * 86_400_000);
    const link = `${page.url().split('#')[0].replace(/\/pair\/.*$/, '/pair')}#side=${/[#&]side=([^&]*)/.exec(new URL(page.url()).hash)![1]}`;

    // The link opens on a page whose side chart has no chartId yet: B with the week on top.
    const other = await context.newPage();
    await other.goto(link);
    const side2 = other.getByTestId('pcu-root').nth(1);
    await expect(side2.getByTestId('pcu-title-text')).toHaveText(titleB, { timeout: 60_000 });
    await expect(side2).toHaveAttribute('data-span', String(7 * 86_400_000));
    await expect(side2.getByTestId('pcu-changed')).toBeVisible();
    // Then its chartId binding comes, asking for A: the link's chart stays, with its state.
    await other.locator('input[placeholder="Saved chart id for the side chart"]').fill(a);
    await other.keyboard.press('Enter');
    await expect(side2).toHaveAttribute('data-chart-id', a);
    await other.waitForTimeout(3000);
    await expect(side2.getByTestId('pcu-title-text')).toHaveText(titleB);
    await expect(side2).toHaveAttribute('data-span', String(7 * 86_400_000));
    expect(entryOf(other.url(), 'side')?.chart).toBe(b);
    // Once the user shows another chart (New), the link no longer counts: a chartId that comes then opens.
    await side2.getByTestId('pcu-chart-menu').click();
    await side2.getByTestId('pcu-new').click();
    await expect(side2.getByTestId('pcu-title-text')).not.toHaveText(titleB);
    await other.locator('input[placeholder="Saved chart id for the side chart"]').fill(b);
    await other.keyboard.press('Enter');
    await expect(side2.getByTestId('pcu-title-text')).toHaveText(titleB, { timeout: 30_000 });
    await expect(side2).toHaveAttribute('data-span', String(86_400_000));
    await other.close();

    for (const id of [a, b]) {
        await page.locator('input[placeholder="Saved chart id for the side chart"]').fill(id);
        await page.keyboard.press('Enter');
        await expect(side.getByTestId('pcu-title-text')).toHaveText(id === a ? titleA : titleB, { timeout: 30_000 });
        await side.getByTestId('pcu-chart-menu').click();
        await side.getByTestId('pcu-delete').click();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-toast').first()).toContainText('Chart deleted');
    }
    await context.close();
});

test('an unsaved second chart\'s link opens as an unsaved chart, never on the recipient\'s chartId, also one they may not read', async ({ browser }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext();
    const page = await context.newPage();
    await openChart(page, '/pair');
    await signIn(page, 'alice');
    await openChart(page, '/pair');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const side = roots.nth(1);
    const chartIdInput = (p: Page) => p.locator('input[placeholder="Saved chart id for the side chart"]');
    const save = async (p: Page, root: typeof side, title: string) => {
        await root.getByTestId('pcu-save').click();
        await p.getByTestId('pcu-dialog-title').fill(title);
        await p.getByTestId('pcu-vis-private').check();
        await p.getByTestId('pcu-dialog-ok').click();
        await expect(root.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
        await expect.poll(() => entryOf(p.url(), 'side')?.chart).toBeTruthy();
        return String(entryOf(p.url(), 'side')!.chart);
    };
    // Alice's own saved side chart over a day: the chart her chartId binding will name.
    await pick(page, side, 'Last 24 hours');
    const titleB = unique('E2E side bound');
    const b = await save(page, side, titleB);
    // Then an unsaved side chart over a week (New), and its link: marked unsaved, no saved chart in it.
    await side.getByTestId('pcu-chart-menu').click();
    await side.getByTestId('pcu-new').click();
    await expect(side.getByTestId('pcu-title-text')).not.toHaveText(titleB);
    await pick(page, side, 'Last 7 days');
    await expect.poll(() => entryOf(page.url(), 'side')?.span).toBe(7 * 86_400_000);
    expect(entryOf(page.url(), 'side')?.new).toBe(1);
    expect(entryOf(page.url(), 'side')?.chart).toBeUndefined();
    const link = `${page.url().split('#')[0].replace(/\/pair\/.*$/, '/pair')}#side=${/[#&]side=([^&]*)/.exec(new URL(page.url()).hash)![1]}`;

    // Alice opens it in another tab, then her side chart's chartId binding names B: the unsaved week stays.
    const other = await context.newPage();
    await other.goto(link);
    const side2 = other.getByTestId('pcu-root').nth(1);
    await expect(side2).toHaveAttribute('data-span', String(7 * 86_400_000), { timeout: 60_000 });
    await chartIdInput(other).fill(b);
    await other.keyboard.press('Enter');
    await expect(side2).toHaveAttribute('data-chart-id', b);
    await other.waitForTimeout(3000);
    await expect(side2).toHaveAttribute('data-span', String(7 * 86_400_000));
    await expect(side2.getByTestId('pcu-title-text')).not.toHaveText(titleB);
    // Save makes a new chart of it; B stays as it was saved.
    const titleC = unique('E2E side from link');
    const c = await save(other, side2, titleC);
    expect(c).not.toBe(b);
    await other.close();
    await chartIdInput(page).fill(b);
    await page.keyboard.press('Enter');
    await expect(side.getByTestId('pcu-title-text')).toHaveText(titleB, { timeout: 30_000 });
    await expect(side).toHaveAttribute('data-span', String(86_400_000));

    // Bob may not read B: with his chartId binding naming it, the link opens all the same, nothing refused.
    const { context: bobs, page: bob } = await sessionAs(browser, 'bob', '/pair');
    await bob.goto(link);
    const side3 = bob.getByTestId('pcu-root').nth(1);
    await expect(side3).toHaveAttribute('data-span', String(7 * 86_400_000), { timeout: 60_000 });
    await chartIdInput(bob).fill(b);
    await bob.keyboard.press('Enter');
    await bob.waitForTimeout(3000);
    await expect(side3).toHaveAttribute('data-span', String(7 * 86_400_000));
    await expect(side3.getByTestId('pcu-notice')).toHaveCount(0);
    await expect(side3).not.toContainText(titleB);
    await bobs.close();

    for (const [id, title] of [[c, titleC], [b, titleB]]) {
        await chartIdInput(page).fill(id);
        await page.keyboard.press('Enter');
        await expect(side.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
        await side.getByTestId('pcu-chart-menu').click();
        await side.getByTestId('pcu-delete').click();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-toast').first()).toContainText('Chart deleted');
    }
    await context.close();
});
