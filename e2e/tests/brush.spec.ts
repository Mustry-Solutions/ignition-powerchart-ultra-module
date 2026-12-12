import { Page } from '@playwright/test';
import { expect, fromText, openChart, preset, spanMs, test } from './helpers';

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

const FLOW = ROOT + 'Line1/Flow';
const LEVEL = ROOT + 'Tank/Level';
const MODE = ROOT + 'Line1/Mode';

/** Drags across the plot from one fraction of its width to another, at mid-height. */
async function dragAcross(page: Page, from: number, to: number, opts: { shift?: boolean } = {}): Promise<void> {
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    if (opts.shift) await page.keyboard.down('Shift');
    await page.mouse.move(plot.x + plot.width * from, plot.y + plot.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(plot.x + plot.width * to, plot.y + plot.height * 0.35, { steps: 8 });
    await page.mouse.up();
    if (opts.shift) await page.keyboard.up('Shift');
}

/** The chart state the address holds now. */
async function inAddress(page: Page): Promise<Record<string, unknown>> {
    const m = /pcu=1\.([A-Za-z0-9_-]+)/.exec(decodeURIComponent(new URL(page.url()).hash));
    return m ? JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')) : {};
}

/** A statistic's text as a number ("1,234.5" reads 1234.5). */
const num = (text: string) => Number(text.replace(/,/g, '').replace(/^\+/, ''));

test('the range brush is a third drag tool: a drag marks a span, the chart keeps its range, a table gives each pen\'s statistics', async ({ page }) => {
    await openChart(page, `/trends#pcu=${stateOf([FLOW, LEVEL, MODE])}`);
    const brushTool = page.getByTestId('pcu-tool-brush');
    await expect(brushTool).toHaveAttribute('aria-checked', 'false');
    await brushTool.click();
    await expect(brushTool).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('pcu-tool-zoom')).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('pcu-brush-table')).toHaveCount(0);
    const span = await spanMs(page);
    await dragAcross(page, 0.3, 0.6);
    // No zoom: still live, the same span, nothing to go back to.
    await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'true');
    expect(await spanMs(page)).toBe(span);
    await expect(page.getByTestId('pcu-back')).toBeDisabled();
    await expect(page.getByTestId('pcu-brush')).toHaveCount(1);
    const table = page.getByTestId('pcu-brush-table');
    await expect(table).toBeVisible();
    await expect(table.locator('thead')).toContainText('MinMaxAvgDeltaFirstLast');
    await expect(page.getByTestId('pcu-brush-group')).toHaveCount(1);
    // A row per visible pen, in the legend's words with the unit beside the name.
    const flow = page.getByTestId('pcu-brush-row').filter({ hasText: 'Line1/Flow' });
    await expect(flow).toContainText('m³/h');
    const cell = (key: string) => flow.locator(`td[data-stat="${key}"]`);
    await expect(cell('avg')).toHaveText(/^-?[\d,.]+$/);
    const [min, max, avg, first, last, delta] = await Promise.all(['min', 'max', 'avg', 'first', 'last', 'delta']
        .map(async (k) => num(await cell(k).innerText())));
    expect(min).toBeLessThanOrEqual(avg);
    expect(avg).toBeLessThanOrEqual(max);
    expect(first).toBeGreaterThanOrEqual(min);
    expect(last).toBeLessThanOrEqual(max);
    expect(delta).toBeCloseTo(last - first, 0);
    // A step lane: its states at the edges and its changes, no arithmetic.
    const mode = page.getByTestId('pcu-brush-row').filter({ hasText: 'Line1/Mode' });
    // No number, a dot and the reason for it.
    await expect(mode.locator('td[data-stat="avg"]')).toHaveAttribute('title', /step lane has no arithmetic/);
    await expect(mode.locator('td[data-stat="avg"] [aria-hidden="true"]')).toHaveText('·');
    await expect(mode.locator('td[data-stat="delta"]')).toHaveText(/^\d+ changes?$/);
    // Kept in the address, never a change to the chart.
    await expect.poll(() => page.url()).toMatch(/#pcu=1\./);
    await expect(page.getByTestId('pcu-changed')).toHaveCount(0);
});

test('several brushes, each removable on the chart or in its group, and Clear all', async ({ page }) => {
    await openChart(page, `/trends#pcu=${stateOf([FLOW])}`);
    await page.getByTestId('pcu-tool-brush').click();
    await dragAcross(page, 0.15, 0.3);
    await dragAcross(page, 0.5, 0.7);
    await dragAcross(page, 0.75, 0.9);
    await expect(page.getByTestId('pcu-brush')).toHaveCount(3);
    await expect(page.getByTestId('pcu-brush-group')).toHaveCount(3);
    const spans = await page.getByTestId('pcu-brush-span').allInnerTexts();
    // The × on the chart's second band: the third becomes the second.
    await page.locator('[data-testid=pcu-brush][data-index="2"]').getByTestId('pcu-brush-remove').click();
    await expect(page.getByTestId('pcu-brush-group')).toHaveCount(2);
    expect(await page.getByTestId('pcu-brush-span').allInnerTexts()).toEqual([spans[0], spans[2]]);
    // The × in a group.
    await page.getByTestId('pcu-brush-group').first().getByTestId('pcu-brush-close').click();
    expect(await page.getByTestId('pcu-brush-span').allInnerTexts()).toEqual([spans[2]]);
    await dragAcross(page, 0.2, 0.4);
    await page.getByTestId('pcu-brush-clear').click();
    await expect(page.getByTestId('pcu-brush-table')).toHaveCount(0);
    await expect(page.getByTestId('pcu-brush')).toHaveCount(0);
    // A click with the brush places a trace, as with box zoom; Shift-drag pans.
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.4);
    await expect(page.locator('.pcu-trace--pinned')).toHaveCount(1);
    const before = await fromText(page);
    await dragAcross(page, 0.6, 0.4, { shift: true });
    await expect.poll(() => fromText(page)).not.toBe(before);
    await expect(page.getByTestId('pcu-brush')).toHaveCount(0);
});

test('a brush keeps its times while the chart pans and zooms, and comes back from a link', async ({ page, browser }) => {
    await openChart(page, `/trends#pcu=${stateOf([FLOW])}`);
    await preset(page, '1h');
    await page.getByTestId('pcu-tool-brush').click();
    await dragAcross(page, 0.4, 0.6);
    const words = await page.getByTestId('pcu-brush-span').innerText();
    const band = page.getByTestId('pcu-brush');
    const x = (await band.boundingBox())!.x;
    const avg = await page.getByTestId('pcu-brush-row').locator('td[data-stat="avg"]').innerText();
    // Pan with the pan tool: the band moves with its times, the words and numbers stay.
    await page.getByTestId('pcu-tool-pan').click();
    await dragAcross(page, 0.5, 0.7);
    await expect.poll(async () => (await band.boundingBox())!.x).toBeGreaterThan(x + 20);
    await expect(page.getByTestId('pcu-brush-span')).toHaveText(words);
    await expect(page.getByTestId('pcu-brush-row').locator('td[data-stat="avg"]')).toHaveText(avg);
    // Zoom to the brush: its edges in view, the table there still.
    await page.getByTestId('pcu-brush-show').click();
    await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
    const zoomed = (await band.boundingBox())!;
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    expect(zoomed.width).toBeGreaterThan(plot.width * 0.6);
    await expect(page.getByTestId('pcu-brush-span')).toHaveText(words);
    // A link opens with the brush.
    await expect.poll(() => page.url()).toMatch(/#pcu=1\./);
    const context = await browser.newContext();
    const other = await context.newPage();
    await openChart(other, new URL(page.url()).pathname.replace('/data/perspective/client/powerchart', '') + new URL(page.url()).hash);
    await expect(other.getByTestId('pcu-brush-span')).toHaveText(words);
    await context.close();
});

test('a brush the data does not reach over says so and shows it on request; aggregated numbers say how they were made', async ({ page }) => {
    const now = Date.now();
    // A brush two days back, on a chart of the last hour.
    const brush = { start: now - 49 * 3_600_000, end: now - 47 * 3_600_000 };
    await openChart(page, `/trends#pcu=${stateOf([FLOW], { brushes: [brush] })}`);
    await expect(page.getByTestId('pcu-brush-outside')).toBeVisible();
    await expect(page.getByTestId('pcu-brush')).toHaveCount(0);
    await page.getByTestId('pcu-brush-show').click();
    await expect(page.getByTestId('pcu-brush-outside')).toHaveCount(0);
    await expect(page.getByTestId('pcu-brush-row').locator('td[data-stat="avg"]')).toHaveText(/^-?[\d,.]+$/);
    // Over seven days the pen is aggregated: the table says so.
    await preset(page, '7d');
    await page.getByTestId('pcu-tool-brush').click();
    await dragAcross(page, 0.5, 0.9);
    const last = page.getByTestId('pcu-brush-group').last();
    await expect(last.getByTestId('pcu-brush-aggregated')).toContainText('zoom in for raw values');
    await expect(last.getByTestId('pcu-brush-row').locator('.pcu-brushes__approx')).toHaveCount(1);
});

test('from the keyboard: with the range brush, Enter marks its start and Enter again its end; Escape cancels', async ({ page }) => {
    await openChart(page, `/trends#pcu=${stateOf([FLOW])}`);
    await page.getByTestId('pcu-tool-brush').click();
    const plot = page.getByTestId('pcu-plot');
    await plot.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(plot).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pcu-brush-drawing')).toHaveCount(0);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('pcu-brush-drawing')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('pcu-brush')).toHaveCount(1);
    await expect(page.getByTestId('pcu-brush-drawing')).toHaveCount(0);
    // Escape takes a brush begun back, and the chart keeps the one it has.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('pcu-brush-drawing')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pcu-brush-drawing')).toHaveCount(0);
    await page.keyboard.press('Shift+ArrowRight');
    await expect(page.getByTestId('pcu-brush-drawing')).toHaveCount(0);
    await expect(page.getByTestId('pcu-brush')).toHaveCount(1);
});

test('the Columns menu adds Median, Std dev, LCL, UCL, Sum and Count and takes columns away; the pick travels in the link', async ({ page }) => {
    await openChart(page, `/trends#pcu=${stateOf([FLOW])}`);
    await page.getByTestId('pcu-tool-brush').click();
    await dragAcross(page, 0.2, 0.7);
    const table = page.getByTestId('pcu-brush-table');
    await expect(table.locator('thead th[data-stat]')).toHaveText(['Min', 'Max', 'Avg', 'Delta', 'First', 'Last']);
    await page.getByTestId('pcu-brush-columns').click();
    const menu = page.getByTestId('pcu-brush-columns-menu');
    await expect(menu).toBeVisible();
    for (const k of ['median', 'stddev', 'lcl', 'ucl', 'sum', 'count']) {
        const item = menu.locator(`[data-stat="${k}"]`);
        await expect(item).toHaveAttribute('aria-checked', 'false');
        await item.click();
        await expect(item).toHaveAttribute('aria-checked', 'true');
    }
    await menu.locator('[data-stat="min"]').click();
    // (The menu stays open while columns are picked; Escape closes it, back on its button.)
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId('pcu-brush-columns')).toBeFocused();
    await expect(table.locator('thead th[data-stat]')).toHaveText(['Max', 'Avg', 'Median', 'Std dev', 'LCL', 'UCL', 'Sum', 'Count', 'Delta', 'First', 'Last']);
    const flow = page.getByTestId('pcu-brush-row').filter({ hasText: 'Line1/Flow' });
    const cell = async (k: string) => num(await flow.locator(`td[data-stat="${k}"]`).innerText());
    await expect(flow.locator('td[data-stat="ucl"]')).toHaveText(/^-?[\d,.]+$/);
    const [max, median, sd, lcl, ucl] = await Promise.all(['max', 'median', 'stddev', 'lcl', 'ucl'].map(cell));
    expect(sd).toBeGreaterThan(0);
    expect(lcl).toBeLessThan(median);
    expect(median).toBeLessThanOrEqual(max);
    expect(ucl).toBeGreaterThan(median);
    // Mean ± 3σ: the limits are six standard deviations apart (as rounded to the pen's format).
    expect(Math.abs(ucl - lcl - 6 * sd)).toBeLessThan(1);
    // How many values are stored in it, grouped by thousands.
    await expect(flow.locator('td[data-stat="count"]')).toHaveText(/^\d{1,3}(,\d{3})*$/);
    expect(await cell('count')).toBeGreaterThan(1);
    // A reading, not a change; a link opens with the same columns.
    await expect(page.getByTestId('pcu-changed')).toHaveCount(0);
    // (The address follows the chart at most every 400 ms.)
    await expect.poll(async () => (await inAddress(page)).brushColumns).toEqual(['max', 'avg', 'median', 'stddev', 'lcl', 'ucl', 'sum', 'count', 'delta', 'first', 'last']);
    const url = page.url();
    await page.goto('about:blank');
    await openChart(page, `/trends${new URL(url).hash}`);
    await expect(page.getByTestId('pcu-brush-table').locator('thead th[data-stat]')).toHaveText(['Max', 'Avg', 'Median', 'Std dev', 'LCL', 'UCL', 'Sum', 'Count', 'Delta', 'First', 'Last']);
    // The view's columns again.
    await page.getByTestId('pcu-brush-columns').click();
    await page.getByTestId('pcu-brush-columns-reset').click();
    await expect(page.getByTestId('pcu-brush-table').locator('thead th[data-stat]')).toHaveText(['Min', 'Max', 'Avg', 'Delta', 'First', 'Last']);
});

test('the table takes about a third of the chart\'s height and scrolls; its border drags to another height, kept for the chart', async ({ page }) => {
    await openChart(page, `/trends#pcu=${stateOf([FLOW, LEVEL, MODE], { compareShifts: [86_400_000] })}`);
    await page.getByTestId('pcu-tool-brush').click();
    for (const [a, b] of [[0.1, 0.2], [0.3, 0.4], [0.5, 0.6], [0.7, 0.8]]) await dragAcross(page, a, b);
    const table = page.getByTestId('pcu-brush-table');
    await expect(page.getByTestId('pcu-brush-group')).toHaveCount(4);
    const root = (await page.getByTestId('pcu-root').boundingBox())!;
    const before = (await table.boundingBox())!;
    expect(before.height).toBeLessThanOrEqual(root.height / 3 + 2);
    // Its rows go on below: the table scrolls.
    expect(await table.locator('.pcu-brushes__scroll').evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
    const border = page.getByTestId('pcu-brush-resize');
    const box = (await border.boundingBox())!;
    // A click on the border, no drag: nothing changes.
    await border.click();
    expect(Math.round((await table.boundingBox())!.height)).toBe(Math.round(before.height));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 120, { steps: 6 });
    await page.mouse.up();
    const dragged = (await table.boundingBox())!.height;
    expect(dragged).toBeGreaterThan(before.height + 100);
    // The chart keeps its room.
    expect((await page.getByTestId('pcu-plot').boundingBox())!.height).toBeGreaterThan(60);
    // From the keyboard too.
    await border.focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await table.boundingBox())!.height).toBeLessThan(dragged - 10);
    const kept = (await table.boundingBox())!.height;
    // Kept for this chart: a reload opens the table at that height.
    // (The address follows the chart at most every 400 ms: once it holds all four brushes.)
    await expect.poll(async () => ((await inAddress(page)).brushes as unknown[] | undefined)?.length).toBe(4);
    await page.reload();
    await expect(page.getByTestId('pcu-brush-group')).toHaveCount(4, { timeout: 30_000 });
    await expect.poll(async () => Math.round((await page.getByTestId('pcu-brush-table').boundingBox())!.height)).toBe(Math.round(kept));
    // Enter on the border, or a double click, gives the table its own height again.
    await page.getByTestId('pcu-brush-resize').focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await page.getByTestId('pcu-brush-table').boundingBox())!.height).toBeLessThanOrEqual(root.height / 3 + 2);
    await page.getByTestId('pcu-brush-resize').focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await page.getByTestId('pcu-brush-table').boundingBox())!.height).toBeGreaterThan(root.height / 3 + 10);
    await page.getByTestId('pcu-brush-resize').dblclick();
    await expect.poll(async () => (await page.getByTestId('pcu-brush-table').boundingBox())!.height).toBeLessThanOrEqual(root.height / 3 + 2);
});

test('a brush drawn on one chart of a sync group shows on the others, each with its own table; Clear all clears it everywhere', async ({ page }) => {
    await openChart(page, '/sync');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(5, { timeout: 60_000 });
    const [line1, tank, , other] = [0, 1, 2, 3].map((i) => roots.nth(i));
    for (const r of [line1, tank]) await expect(r.getByTestId('pcu-plot')).toBeVisible();
    await line1.getByTestId('pcu-tool-brush').click();
    const plot = (await line1.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.3, plot.y + plot.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.4, { steps: 8 });
    await page.mouse.up();
    await expect(line1.getByTestId('pcu-brush')).toHaveCount(1);
    await expect(tank.getByTestId('pcu-brush')).toHaveCount(1);
    await expect(other.getByTestId('pcu-brush')).toHaveCount(0);
    await expect(tank.getByTestId('pcu-brush-span')).toHaveText(await line1.getByTestId('pcu-brush-span').innerText());
    // Each chart's table has its own pens.
    await expect(tank.getByTestId('pcu-brush-row').first()).toBeVisible();
    await tank.getByTestId('pcu-brush-clear').click();
    await expect(tank.getByTestId('pcu-brush')).toHaveCount(0);
    await expect(line1.getByTestId('pcu-brush')).toHaveCount(0);
    await expect(line1.getByTestId('pcu-brush-table')).toHaveCount(0);
});

test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('the range brush from the chart menu; a brush\'s statistics take the legend\'s place, one at a time', async ({ page }) => {
        await openChart(page, `/trends#pcu=${stateOf([FLOW, LEVEL])}`);
        await page.getByTestId('pcu-chart-menu').click();
        await page.getByTestId('pcu-tool-brush').click();
        await expect(page.getByTestId('pcu-brush-hint')).toBeVisible();
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        // A finger draws the brush (with the tool picked; else it pans).
        const y = plot.y + plot.height * 0.3;
        const touch = async (from: number, to: number) => {
            const cdp = await page.context().newCDPSession(page);
            const at = (f: number) => [{ x: plot.x + plot.width * f, y }];
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
            for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from + ((to - from) * k) / 8) });
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await cdp.detach();
        };
        const span = await spanMs(page);
        await touch(0.2, 0.5);
        await expect(page.getByTestId('pcu-brush')).toHaveCount(1);
        expect(await spanMs(page)).toBe(span);
        const readout = page.getByTestId('pcu-brush-readout');
        await expect(readout).toBeVisible();
        await expect(page.getByTestId('pcu-legend')).toHaveCount(0);
        await expect(page.getByTestId('pcu-brush-table')).toHaveCount(0);
        await expect(readout.getByTestId('pcu-brush-row')).toHaveCount(2);
        await expect(readout.getByTestId('pcu-brush-row').first().locator('[data-stat="avg"] dd')).toHaveText(/^-?[\d,.]+$/);
        await touch(0.6, 0.8);
        await expect(readout).toContainText('2 of 2');
        await page.getByTestId('pcu-brush-prev').click();
        await expect(readout).toContainText('1 of 2');
        await page.getByTestId('pcu-brush-done').click();
        await expect(page.getByTestId('pcu-brush-hint')).toHaveCount(0);
        await page.getByTestId('pcu-brush-clear').click();
        await expect(readout).toHaveCount(0);
        await expect(page.getByTestId('pcu-legend')).toBeVisible();
    });
});
