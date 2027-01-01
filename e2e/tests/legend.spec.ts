import { Page } from '@playwright/test';
import { expect, openChart, test } from './helpers';

const ROOT = '[default]PowerChartDemo/';

/** A version-1 URL state with these pens (tag paths, or calculated pens as { expr }). */
function stateOf(pens: Array<string | { expr: string }>, extra: Record<string, unknown> = {}): string {
    const state = {
        pens: pens.map((p, i) => (typeof p === 'string'
            ? { id: `p${i + 1}`, kind: 'tag', color: '#2a78d6', path: p }
            : { id: `p${i + 1}`, kind: 'calc', color: '#e8590c', expr: p.expr })),
        live: true, span: 3_600_000, ...extra
    };
    return `1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`;
}

const TAGS = ['Line1/Flow', 'Line2/Flow', 'Line1/Pressure', 'Line2/Pressure', 'Line1/Temperature', 'Tank/Level'].map((p) => ROOT + p);
const MANY = [...TAGS, { expr: 'derivative({#p1}, 3600)' }, { expr: '{#p1} - {#p2}' }, { expr: 'avg({#p3}, {#p4})' },
    { expr: 'offset({#p5}, -2)' }, { expr: 'sum({#p1}, {#p2})' }, { expr: 'scale({#p6}, 0.5)' }];

/** Every message from the gateway reaches the page `ms` ms later, in order, while set: a read then takes a moment. */
async function slowGateway(page: Page) {
    const slow = { ms: 0 };
    await page.routeWebSocket(/.*/, (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((m) => server.send(m));
        // (Each message no earlier than its delay and never before the one before it, as a websocket
        // keeps them: timers of different lengths could swap two once the delay drops.)
        let chain = Promise.resolve();
        server.onMessage((m) => {
            const at = Date.now() + slow.ms;
            chain = chain.then(() => new Promise<void>((done) => setTimeout(done, Math.max(0, at - Date.now())))).then(() => ws.send(m));
        });
    });
    return slow;
}

async function legendBox(page: Page) {
    const b = (await page.getByTestId('pcu-legend').boundingBox())!;
    return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
}

test('the legend names pens by their tag paths, under the chart, without values', async ({ page }) => {
    await openChart(page);
    const legend = page.getByTestId('pcu-legend');
    // The folders every pen shares, once; each pen by the rest of its path.
    await expect(page.getByTestId('pcu-legend-prefix')).toHaveText('[default]PowerChartDemo/');
    await expect(page.getByTestId('pcu-legend-item').nth(0)).toHaveText(/^Line1\/Flow\s*m³\/h$/);
    await expect(page.getByTestId('pcu-legend-item').nth(1)).toHaveText(/^Line1\/Pressure\s*bar$/);
    await expect(page.getByTestId('pcu-legend-item').first()).toHaveAttribute('title', /^\[default\]PowerChartDemo\/Line1\/Flow\nTag tooltip: Line 1 outlet flow/);
    // Under the time axis.
    const canvas = (await page.getByTestId('pcu-canvas').boundingBox())!;
    expect((await legend.boundingBox())!.y).toBeGreaterThanOrEqual(canvas.y + canvas.height - 1);
    // No value and no time in it, also while hovering, and its size never changes.
    const before = await legendBox(page);
    const text = await legend.textContent();
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    for (const f of [0.2, 0.45, 0.7, 0.85]) {
        await page.mouse.move(plot.x + plot.width * f, plot.y + plot.height * 0.4);
        await expect(page.getByTestId('pcu-trace-box').first()).toBeVisible();
        expect(await legendBox(page)).toEqual(before);
        expect(await legend.textContent()).toBe(text);
    }
    await expect(page.getByTestId('pcu-trace-box').filter({ hasText: 'Line1/Flow' })).toContainText(/[\d,.]+ m³\/h/);
    expect(text).not.toMatch(/\d+\.\d+ (m³\/h|bar)|Latest|At \d/);
});

test('each pen spins while its data is on its way, and says its load times: in its tooltip, and beside it with View > Load times', async ({ page }) => {
    const slow = await slowGateway(page);
    await openChart(page, `/trends#pcu=${stateOf([TAGS[0], TAGS[2]])}`);
    const items = page.getByTestId('pcu-legend-item');
    await expect(items).toHaveCount(2);
    await expect(page.getByTestId('pcu-legend-loading')).toHaveCount(0);
    // Its tooltip says both times, whether or not the legend does; the legend does not by default.
    await expect(items.first()).toHaveAttribute('title', /\nTotal wait \d+\.\d\d s: from asking the gateway to this pen's data in the browser\.\nQuery \d+\.\d\d s: the historian's read on the gateway\./);
    await expect(page.getByTestId('pcu-legend-time')).toHaveCount(0);
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-load-times').click();
    await page.keyboard.press('Escape');
    const times = page.getByTestId('pcu-legend-time');
    await expect(times).toHaveCount(2);
    await expect(times.first()).toHaveText(/^\d+\.\d\d s · query \d+\.\d\d s$/);
    // (Each in the room kept for the widest, whatever it says: no label beside it moves.)
    const widths = await times.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
    expect(new Set(widths).size).toBe(1);
    // A slow read: each pen spins in its swatch's place, the toolbar says it to a screen reader, and the legend does not move.
    const box = (await page.getByTestId('pcu-legend').boundingBox())!;
    slow.ms = 1500;
    await page.getByTestId('pcu-zoom-out').first().click();
    await expect(page.getByTestId('pcu-legend-loading')).toHaveCount(2);
    await expect(page.getByTestId('pcu-loading')).toHaveText('Loading');
    await expect(page.getByTestId('pcu-loading')).toHaveClass('pcu-sr');
    expect((await page.getByTestId('pcu-legend').boundingBox())!.height).toBe(box.height);
    slow.ms = 0;
    await expect(page.getByTestId('pcu-legend-loading')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId('pcu-loading')).toHaveText('');
    // Its whole wait holds the slow link; the historian's query does not.
    const [total, query] = ((await times.first().textContent()) ?? '').match(/[\d.]+/g)!.map(Number);
    expect(total).toBeGreaterThanOrEqual(1.4);
    expect(query).toBeLessThan(total);
    // Kept in the browser: still on after a reload, and off again from the menu.
    await page.reload();
    await expect(page.getByTestId('pcu-legend-time')).toHaveCount(2);
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-load-times').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pcu-legend-time')).toHaveCount(0);
});

test('more pens than fit: "+N more" opens the legend in place, and folds it again', async ({ page }) => {
    await page.setViewportSize({ width: 760, height: 620 });
    await openChart(page, `/trends#pcu=${stateOf(MANY)}`);
    // (At this width the side panel would cover the chart.)
    if (await page.getByLabel('Close the side panel').isVisible()) await page.getByLabel('Close the side panel').click();
    const legend = page.getByTestId('pcu-legend');
    await expect(page.getByTestId('pcu-legend-item').first()).toBeVisible();
    const cols = Number(await legend.getAttribute('data-cols'));
    const rows = Number(await legend.getAttribute('data-rows'));
    expect(cols * rows).toBeLessThan(MANY.length);
    const more = page.getByTestId('pcu-legend-more');
    await expect(more).toHaveText(`+${MANY.length - (cols * rows - 1)} more`);
    await expect(page.getByTestId('pcu-legend-item')).toHaveCount(cols * rows - 1);
    // A calculated pen names its inputs by their labels.
    await more.click();
    await expect(page.getByTestId('pcu-legend-item')).toHaveCount(MANY.length);
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow - Line2/Flow' })).toHaveCount(1);
    await expect(more).toHaveText('Show fewer');
    await more.click();
    await expect(page.getByTestId('pcu-legend-item')).toHaveCount(cols * rows - 1);
});

test('a click hides a pen, Alt-click shows only it, and again every pen', async ({ page }) => {
    await openChart(page, `/trends#pcu=${stateOf(TAGS.slice(0, 3))}`);
    const items = page.getByTestId('pcu-legend-item');
    await expect(items).toHaveCount(3);
    const before = await legendBox(page);
    await items.nth(1).click();
    await expect(items.nth(1)).toHaveAttribute('aria-pressed', 'false');
    // A hidden pen keeps its place.
    await expect(items.nth(1)).toContainText('Line2/Flow');
    expect(await legendBox(page)).toEqual(before);
    await items.nth(1).click();
    await items.nth(2).click({ modifiers: ['Alt'] });
    await expect(items.nth(0)).toHaveAttribute('aria-pressed', 'false');
    await expect(items.nth(1)).toHaveAttribute('aria-pressed', 'false');
    await expect(items.nth(2)).toHaveAttribute('aria-pressed', 'true');
    await items.nth(2).click({ modifiers: ['Alt'] });
    for (let i = 0; i < 3; i++) await expect(items.nth(i)).toHaveAttribute('aria-pressed', 'true');
});

test('on a phone with one pen, Load times gives the legend a way to its Pens sheet, where the times are', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openChart(page, `/trends#pcu=${stateOf([TAGS[0]])}`);
    await expect(page.getByTestId('pcu-legend-item')).toHaveCount(1);
    await expect(page.getByTestId('pcu-legend-more')).toHaveCount(0);
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-load-times').click();
    await page.keyboard.press('Escape');
    const more = page.getByTestId('pcu-legend-more');
    await expect(more).toHaveText('Load times');
    // From the keyboard: the sheet takes the focus and keeps it, and gives it back as it closes.
    await more.focus();
    await page.keyboard.press('Enter');
    const close = page.getByTestId('pcu-legend-sheet-close');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('pcu-legend-sheet').locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pcu-legend-sheet')).toHaveCount(0);
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    await close.press('Enter');
    await expect(more).toBeFocused();
    // Closed by a click on its backdrop, which takes the focus away first: back on its opener too.
    await page.keyboard.press('Enter');
    await expect(close).toBeFocused();
    await page.locator('.pcu-sheet-scrim').click({ position: { x: 10, y: 10 } });
    await expect(page.getByTestId('pcu-legend-sheet')).toHaveCount(0);
    await expect(more).toBeFocused();
    // Wider than a phone with the sheet open: the sheet goes, the focus stays in the legend.
    await page.keyboard.press('Enter');
    await expect(close).toBeFocused();
    await page.setViewportSize({ width: 1100, height: 844 });
    await expect(page.getByTestId('pcu-legend-sheet')).toHaveCount(0);
    await expect(page.getByTestId('pcu-legend').locator(':focus')).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(more).toHaveText('Load times');
    await more.click();
    await expect(page.getByTestId('pcu-legend-sheet-time')).toHaveText(/\d+\.\d\d s · query \d+\.\d\d s/);
    // Its checkbox keeps its name; the times describe it.
    const box = page.getByTestId('pcu-legend-sheet-row').locator('input');
    await expect(box).toHaveAccessibleDescription(/\d+\.\d\d s · query \d+\.\d\d s/);
    await expect(box).not.toHaveAccessibleName(/query/);
    // A pen whose row has the focus goes from the open sheet (another chart, from a link): the
    // focus stays in the sheet, on its Close.
    await close.click();
    await page.evaluate((h) => { window.location.hash = h; }, `#pcu=${stateOf(TAGS.slice(0, 2))}`);
    await expect(page.getByTestId('pcu-legend-item')).toHaveCount(2);
    await more.click();
    await expect(page.getByTestId('pcu-legend-sheet-row')).toHaveCount(2);
    await page.getByTestId('pcu-legend-sheet-row').nth(1).locator('input').focus();
    await page.evaluate((h) => { window.location.hash = h; }, `#pcu=${stateOf([TAGS[0]])}`);
    await expect(page.getByTestId('pcu-legend-sheet-row')).toHaveCount(1);
    await expect(close).toBeFocused();
    await context.close();
});

test('on a short phone the Pens sheet keeps the control the keyboard moves to clear of its head', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 340 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openChart(page, `/trends#pcu=${stateOf([...TAGS, ROOT + 'Line1/Mode'])}`);
    const more = page.getByTestId('pcu-legend-more');
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pcu-legend-sheet-close')).toBeFocused();
    // Up from Close, round to the last row and on up through every row.
    for (let i = 0; i < 16; i++) {
        await page.keyboard.press('Shift+Tab');
        const clear = await page.evaluate(() => {
            const a = document.activeElement as HTMLElement;
            const head = document.querySelector('.pcu-legend-sheet__head')!;
            return head.contains(a) || a.getBoundingClientRect().top >= head.getBoundingClientRect().bottom - 1;
        });
        expect(clear, `Shift+Tab ${i + 1}`).toBe(true);
    }
    await context.close();
});

test('on a phone a pinned trace\'s values take the legend\'s place', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openChart(page, `/trends#pcu=${stateOf([...TAGS, ROOT + 'Line1/Mode'])}`);
    const legend = page.getByTestId('pcu-legend');
    // Two columns, three rows, the rest in a sheet with the whole paths.
    await expect(legend).toHaveAttribute('data-cols', '2');
    await expect(legend).toHaveAttribute('data-rows', '3');
    await page.getByTestId('pcu-legend-more').click();
    await expect(page.getByTestId('pcu-legend-sheet-row')).toHaveCount(7);
    await expect(page.getByTestId('pcu-legend-sheet')).toContainText('[default]PowerChartDemo/Line1/Mode');
    await page.getByTestId('pcu-legend-sheet-close').click();
    // No pencils on a phone's legend: the labels get the room, whole folders only ("…" for each run left out).
    await expect(page.getByTestId('pcu-legend-edit')).toHaveCount(0);
    for (const label of await legend.locator('.pcu-legend__label').allTextContents()) expect(label).not.toMatch(/^…[^/]/);
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.touchscreen.tap(plot.x + plot.width * 0.6, plot.y + 100);
    const readout = page.getByTestId('pcu-readout');
    await expect(readout).toBeVisible();
    await expect(legend).toHaveCount(0);
    // The readout takes the legend's room: the plot keeps its height.
    await expect.poll(async () => Math.abs((await page.getByTestId('pcu-plot').boundingBox())!.height - plot.height)).toBeLessThan(2);
    // Every visible pen with its value; no boxes on the plot.
    await expect(page.getByTestId('pcu-readout-row')).toHaveCount(7);
    await expect(page.getByTestId('pcu-readout-row').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-readout-value')).toHaveText(/[\d,.]+ m³\/h/);
    await expect(page.getByTestId('pcu-readout-row').filter({ hasText: 'Line1/Mode' }).getByTestId('pcu-readout-value')).toHaveText(/Auto|Manual|Cleaning/);
    await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]')).toHaveCount(0);
    for (const r of await page.getByTestId('pcu-readout-row').all()) expect((await r.boundingBox())!.x + (await r.boundingBox())!.width).toBeLessThanOrEqual(390.5);
    // A second trace: the readout goes between them; removing both brings the legend back.
    const time = await page.getByTestId('pcu-readout-time').textContent();
    await page.touchscreen.tap(plot.x + plot.width * 0.25, plot.y + 100);
    await expect(page.locator('.pcu-trace--pinned')).toHaveCount(1);
    await expect(page.getByTestId('pcu-readout-time')).not.toHaveText(time ?? '');
    await page.getByTestId('pcu-readout-close').click();
    await expect(readout).toHaveCount(0);
    await expect(legend).toBeVisible();
    await context.close();
});

test('on a phone a read on its way is seen in the toolbar while a pinned trace\'s values take the legend\'s place', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const slow = await slowGateway(page);
    await openChart(page, `/trends#pcu=${stateOf([TAGS[0], TAGS[2]])}`);
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.touchscreen.tap(plot.x + plot.width * 0.6, plot.y + 100);
    await expect(page.getByTestId('pcu-readout')).toBeVisible();
    const loading = page.getByTestId('pcu-loading');
    await expect(loading).toHaveText('');
    slow.ms = 1500;
    // (Zoom out on the toolbar, or in its chart menu where the toolbar has no room for it.)
    const zoomOut = page.getByTestId('pcu-zoom-out').filter({ visible: true });
    if (!(await zoomOut.count())) await page.getByTestId('pcu-chart-menu').click();
    await zoomOut.first().click();
    await expect(loading).toHaveText('Loading');
    await expect(loading).toHaveClass('pcu-loading');
    await expect(loading).toBeVisible();
    slow.ms = 0;
    await expect(loading).toHaveText('', { timeout: 15_000 });
    await context.close();
});

test('a phone readout: a bar\'s whole value, with what it is, its period and its edge on a line under it', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const state = {
        pens: [
            { id: 'p1', kind: 'tag', color: '#2a78d6', path: ROOT + 'Line1/Flow', style: 'bar', bars: { every: 1, unit: 'hour', value: 'sum' } },
            { id: 'p2', kind: 'tag', color: '#e8590c', path: ROOT + 'Line1/Pressure' }
        ],
        live: true, span: 5 * 3_600_000 + 20 * 60_000
    };
    await openChart(page, `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.touchscreen.tap(plot.x + plot.width * 0.55, plot.y + 100);
    const flow = page.getByTestId('pcu-readout-row').filter({ hasText: 'Line1/Flow' });
    // The whole value, never cut: a sum of an hour of flow has thousands.
    const value = flow.getByTestId('pcu-readout-value');
    await expect(value).toHaveText(/^\d{1,3}(,\d{3})+\.\d$/, { timeout: 30_000 });
    expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    // What the bar is and its period under it (a touch screen has no tooltip).
    await expect(flow.getByTestId('pcu-readout-detail')).toHaveText(/^sum of stored values \w{3} \d+ \w{3}(?: \d{4})? \d\d:\d\d to (\d\d:\d\d|now)/);
    // The line pen has no second line.
    await expect(page.getByTestId('pcu-readout-row').filter({ hasText: 'Line1/Pressure' }).getByTestId('pcu-readout-detail')).toHaveCount(0);
    for (const r of await page.getByTestId('pcu-readout-row').all()) expect((await r.boundingBox())!.x + (await r.boundingBox())!.width).toBeLessThanOrEqual(390.5);
    await context.close();
});

test('a new trace on a phone opens its readout at the first reading; rows scrolled above have a cue', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openChart(page, `/trends#pcu=${stateOf([...TAGS, ROOT + 'Line1/Mode'])}`);
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.touchscreen.tap(plot.x + plot.width * 0.6, plot.y + 100);
    const rows = page.getByTestId('pcu-readout-row');
    await expect(rows).toHaveCount(7);
    await expect(page.getByTestId('pcu-readout-above')).toHaveCount(0);
    // Down to the last reading: the first ones are above now, and a cue at the top says how many.
    await page.getByTestId('pcu-readout-more').click();
    await expect(rows.last()).toBeInViewport();
    const above = page.getByTestId('pcu-readout-above');
    await expect(above).toHaveText(/^\d+ more readings? ↑$/);
    // Another time: its readout starts at the top again.
    const time = await page.getByTestId('pcu-readout-time').textContent();
    await page.touchscreen.tap(plot.x + plot.width * 0.3, plot.y + 100);
    await expect(page.getByTestId('pcu-readout-time')).not.toHaveText(time ?? '');
    await expect(rows.first()).toBeInViewport();
    await expect(above).toHaveCount(0);
    // (Right at its top, also when the tap came while the glide to the last reading was still on its way.)
    await page.waitForTimeout(500);
    expect(await page.locator('.pcu-readout__rows').evaluate((el) => el.scrollTop)).toBe(0);
    // The cue at the top scrolls back up.
    await page.getByTestId('pcu-readout-more').click();
    await expect(above).toBeVisible();
    await above.click();
    await expect(above).toHaveCount(0);
    await expect(rows.first()).toBeInViewport();
    await context.close();
});

test('dashboard tiles: path labels, step lanes named on the plot, a range chip only on a tile with its own range', async ({ page }) => {
    await page.setViewportSize({ width: 452, height: 1660 });
    await page.goto('/data/perspective/client/powerchart/dashboard');
    const charts = page.locator('[data-testid=pcu-root][data-display=clean]');
    await expect(charts).toHaveCount(5, { timeout: 60_000 });
    await expect(charts.first().getByTestId('pcu-legend')).toContainText('Line1/Flow');
    // A tile of step lanes only has no legend: each lane's header names it.
    await expect(charts.nth(3).getByTestId('pcu-legend')).toHaveCount(0);
    // The tiles that follow the dashboard's range do not repeat it; the one with its own says it.
    for (let i = 0; i < 4; i++) await expect(charts.nth(i).getByTestId('pcu-range-tag')).toHaveCount(0);
    await expect(charts.nth(4).getByTestId('pcu-range-tag')).toHaveText('Last 24 hours');
    // A small tile: one row, the rest in a popover over the tile, which keeps its size.
    const tile = charts.nth(4);
    await tile.scrollIntoViewIfNeeded();
    await expect(tile.getByTestId('pcu-legend')).toHaveAttribute('data-rows', '1');
    const canvas = await tile.getByTestId('pcu-canvas').boundingBox();
    await tile.getByTestId('pcu-legend-more').click();
    const pop = tile.getByTestId('pcu-legend-pop');
    await expect(pop).toContainText('4 pens, in [default]PowerChartDemo/');
    await expect(pop.getByTestId('pcu-legend-item')).toHaveCount(4);
    expect(await tile.getByTestId('pcu-canvas').boundingBox()).toEqual(canvas);
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
});

// A chart as narrow as a phone's with a sidebar beside it (the view lets it below its usual 280 px):
// a label loses whole folders only, and a name too wide for its cell takes more lines, never cut.
for (const width of [140, 200, 390]) {
    test(`a ${width} px chart keeps every tag name whole in its legend`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const page = await context.newPage();
        const named = 'Buffer tank level before the filler';
        const state = {
            pens: [
                { id: 'p1', kind: 'tag', color: '#2a78d6', path: ROOT + 'Line1/Temperature' },
                { id: 'p2', kind: 'tag', color: '#e8590c', path: ROOT + 'Line2/Pressure' },
                { id: 'p3', kind: 'tag', color: '#1f7a8c', path: ROOT + 'Tank/Level', name: named }
            ],
            live: true, span: 3_600_000
        };
        await openChart(page, `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
        await page.addStyleTag({ content: `[data-component="mustrysolutions.powerchartultra.chart"] { width: ${width}px !important;`
            + ` min-width: 0 !important; max-width: ${width}px !important; align-self: flex-start !important; }` });
        const legend = page.getByTestId('pcu-legend');
        await expect.poll(async () => Math.round((await legend.boundingBox())!.width)).toBeLessThanOrEqual(width);
        const labels = legend.locator('.pcu-legend__label');
        await expect(labels).toHaveCount(3);
        // The whole names, each once, nothing cut inside one.
        const texts = await labels.allTextContents();
        expect(texts[0]).toContain('Temperature');
        expect(texts[1]).toContain('Pressure');
        expect(texts[2]).toContain(named);
        for (const t of texts) expect(t).not.toMatch(/…[^/]/);
        // Nothing hidden: every label shows all its lines in its row, inside the legend.
        const box = (await legend.boundingBox())!;
        for (const label of await labels.all()) {
            const clipped = await label.evaluate((el) => {
                const item = el.closest('.pcu-legend__item') as HTMLElement;
                return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 || item.scrollHeight > item.clientHeight + 1;
            });
            expect(clipped).toBe(false);
            const b = (await label.boundingBox())!;
            expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
        }
        if (width >= 390) await expect(labels.nth(0)).toHaveText('Line1/Temperature');
        await page.screenshot({ path: test.info().outputPath(`legend-${width}.png`) });
        await context.close();
    });
}
