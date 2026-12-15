import { expect, expressionMode, fromText, openChart, openTab, plots, preset, setRange, spanMs, test, toggleTag } from './helpers';

test.describe('time picker', () => {
    test('quick ranges, relative expressions, a calendar, the arrows and zoom out', async ({ page }) => {
        await openChart(page);
        await expect(page.getByTestId('pcu-range-label')).toHaveText('Last 8 hours');
        // A named day is a fixed range, shown by its name.
        await preset(page, 'Yesterday');
        await expect(page.getByTestId('pcu-range-label')).toHaveText('Yesterday');
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
        await expect.poll(() => fromText(page)).toMatch(/ 00:00:00$/);
        // A To of now follows the clock.
        await setRange(page, 'now-2h', 'now');
        await expect(page.getByTestId('pcu-range-label')).toHaveText('Last 2 hours');
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'true');
        // Back by half the range leaves now; zoom out doubles the span.
        await page.getByTestId('pcu-shift-back').click();
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
        expect(await spanMs(page)).toBe(2 * 3_600_000);
        await page.getByTestId('pcu-zoom-out').click();
        await expect.poll(() => spanMs(page)).toBe(4 * 3_600_000);
        // Two days picked on the calendar: the first day 00:00 to the end of the second, 24:00.
        await page.getByTestId('pcu-range').click();
        const days = page.getByTestId('pcu-tp-day');
        await days.nth(9).click();
        await expect(page.getByTestId('pcu-tp-summary')).toContainText('Now click the last day.');
        await days.nth(10).hover();
        await expect(days.nth(10)).toHaveClass(/pcu-tp__day--end/);
        await days.nth(10).click();
        await expect(page.getByTestId('pcu-tp-from-date')).toHaveValue(/-10$/);
        await expect(page.getByTestId('pcu-tp-from-time')).toHaveValue('00:00');
        await expect(page.getByTestId('pcu-tp-to-date')).toHaveValue(/-11$/);
        await expect(page.getByTestId('pcu-tp-to-time')).toHaveValue('24:00');
        await expect(page.getByTestId('pcu-tp-span')).toHaveText('2 d');
        await page.getByTestId('pcu-tp-apply').click();
        expect(await spanMs(page)).toBe(2 * 86_400_000);
        await expect(page.getByTestId('pcu-range-label')).toHaveText(/^10 \w{3} 00:00 to 12 \w{3} 00:00$/);
        // A time of day typed in the fields, Enter applies.
        await page.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-from-time').fill('06:00');
        await page.getByTestId('pcu-tp-to-time').fill('14:00');
        await page.getByTestId('pcu-tp-to-time').press('Enter');
        await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
        await expect(page.getByTestId('pcu-range-label')).toHaveText(/^10 \w{3} 06:00 to 11 \w{3} 14:00$/);
        // Now on To: the range follows the clock from the From typed.
        await page.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-now').click();
        await expect(page.getByTestId('pcu-tp-now')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('pcu-tp-summary')).toContainText('to now, following the clock');
        await page.getByTestId('pcu-tp-apply').click();
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'true');
        await expect.poll(() => fromText(page)).toMatch(/-10 06:00:00$/);
        // A mistake is explained, not applied.
        await page.getByTestId('pcu-range').click();
        await expressionMode(page);
        await page.getByTestId('pcu-tp-from').fill('yesterday morning');
        // Under its field, with what an expression is made of; the field is marked; To still says what it is.
        await expect(page.getByTestId('pcu-tp-from-error')).toContainText('is not a time');
        await expect(page.getByTestId('pcu-tp-from-error')).toContainText('e.g. now-6h');
        await expect(page.getByTestId('pcu-tp-from')).toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByTestId('pcu-tp-to-resolved')).not.toBeEmpty();
        await expect(page.getByTestId('pcu-tp-apply')).toBeDisabled();
        await page.getByTestId('pcu-tp-from').press('Enter');
        await expect(page.getByTestId('pcu-tp-panel')).toBeVisible();
        // A wrong To is said as well, under its own field, while From is wrong.
        await page.getByTestId('pcu-tp-to').fill('yesterday 25:00');
        await expect(page.getByTestId('pcu-tp-from-error')).toContainText('is not a time');
        await expect(page.getByTestId('pcu-tp-to-error')).toHaveText('"yesterday 25:00" is not a time.');
        await expect(page.getByTestId('pcu-tp-to')).toHaveAttribute('aria-invalid', 'true');
        // In dates and times: a time out of range marks the time, not the date.
        await page.getByTestId('pcu-tp-mode').click();
        await page.getByTestId('pcu-tp-from-time').fill('27:61');
        await expect(page.getByTestId('pcu-tp-from-time')).toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByTestId('pcu-tp-from-date')).not.toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByTestId('pcu-tp-from-error')).toContainText('"27:61" is not a time');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
    });
});

/** Opens the page again once its address has settled (written 400 ms after a change), and waits until the chart has started. */
async function reloadSettled(page: import('@playwright/test').Page): Promise<void> {
    await expect.poll(async () => {
        const before = await page.evaluate(() => location.hash);
        await page.waitForTimeout(500);
        return before === await page.evaluate(() => location.hash);
    }).toBe(true);
    await page.reload();
    await expect(page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
}

test.describe('plots', () => {
    test('one plot, a plot per unit, a plot per pen, and a pen moved to a plot of its own', async ({ page }) => {
        await openChart(page);
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line2"]').click();
        await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line2/Flow"]').click();
        await openTab(page, 'pens');
        // Three pens, two units: one plot with two axes.
        await expect(page.getByTestId('pcu-plots')).toContainText('Plots');
        await plots(page, 'unit');
        await expect(page.getByTestId('pcu-plots')).toContainText('2 plots');
        await expect(page.getByTestId('pcu-plot-group')).toHaveCount(2);
        await plots(page, 'pen');
        await expect(page.getByTestId('pcu-plots')).toContainText('3 plots');
        await plots(page, 'single');
        await expect(page.getByTestId('pcu-plots')).toContainText('Plots');
        // A pen put in a plot of its own: the others stay together.
        await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Pressure' }).getByTestId('pcu-pen-edit').click();
        await page.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-plot').selectOption({ label: 'New plot below' });
        await page.getByTestId('pcu-pen-editor-done').click();
        await expect(page.getByTestId('pcu-plots')).toContainText('2 plots');
        await expect(page.getByTestId('pcu-plot-group').filter({ hasText: 'Line1/Pressure' })).toHaveAttribute('data-plot', '2');
        await expect(page.getByTestId('pcu-plot-group').filter({ hasText: 'Line2/Flow' })).toHaveAttribute('data-plot', '1');
    });

    test('a plot per pen: the wheel on one plot\'s axis scales that plot only, also once the link opens again', async ({ page }) => {
        await openChart(page);
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line2"]').click();
        await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line2/Flow"]').click();
        await plots(page, 'pen');
        await expect(page.getByTestId('pcu-plots')).toContainText('3 plots');
        // Line1/Flow and Line2/Flow, both m³/h, each on a plot of its own: the third plot's axis scaled.
        const handle = page.locator('.pcu-axis-handle[data-plot="2"]');
        const unit = (await handle.getAttribute('data-axis'))!.split('|').pop()!;
        await expect(page.locator(`.pcu-axis-handle[data-axis$="|${unit}"]`)).toHaveCount(2);
        const hb = (await handle.boundingBox())!;
        const auto = await page.evaluate(() => location.hash);
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -400);
        await expect(page.getByTestId('pcu-axis-auto')).toHaveCount(1);
        await expect(handle.getByTestId('pcu-axis-auto')).toBeVisible();
        // The link keeps it so.
        await expect.poll(() => page.evaluate(() => location.hash)).not.toBe(auto);
        await reloadSettled(page);
        await expect(page.locator('.pcu-axis-handle[data-plot="2"]').getByTestId('pcu-axis-auto')).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('pcu-axis-auto')).toHaveCount(1);
    });

    test('a fourth unit: a plot per unit with Undo; the Plots menu and Chart settings say the same', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Line1/Temperature');
        await expect(page.getByTestId('pcu-toast')).toHaveCount(0);
        await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
        await expect(page.getByTestId('pcu-toast')).toContainText('More than three units: shown a plot per unit.');
        await expect(page.getByTestId('pcu-plots')).toContainText('4 plots');
        // One rule, one note: One plot can be picked in both places.
        await page.getByTestId('pcu-plots').click();
        await expect(page.getByTestId('pcu-plots-single')).toBeEnabled();
        await expect(page.getByTestId('pcu-plots-note')).toContainText('More than three units: shown a plot per unit. Pick One plot to keep them together.');
        await page.keyboard.press('Escape');
        await page.getByTestId('pcu-view').click();
        await page.getByTestId('pcu-settings-open').click();
        await expect(page.getByTestId('pcu-settings-plots-single')).toBeEnabled();
        await expect(page.getByTestId('pcu-settings-plots-note')).toHaveText('More than three units: shown a plot per unit. Pick One plot to keep them together.');
        await page.getByTestId('pcu-settings-done').click();
        // Undo: one plot, and it stays one plot (also in the link).
        const before = await page.evaluate(() => location.hash);
        await page.getByTestId('pcu-toast-action').click();
        await expect(page.getByTestId('pcu-plots')).not.toContainText('plots');
        await expect.poll(() => page.evaluate(() => location.hash)).not.toBe(before);
        await page.reload();
        await expect(page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
        await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
        await expect(page.getByTestId('pcu-plots')).not.toContainText('plots');
    });

    test('the tag tree names a tag as the legend does, its tooltip in grey beside it', async ({ page }) => {
        await openChart(page);
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]').click();
        const flow = page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Flow"]');
        await expect(flow.locator('.pcu-tree__name')).toHaveText(/^Flow Line 1 outlet flow$/);
        await expect(flow.getByTestId('pcu-tag-friendly')).toHaveText(' Line 1 outlet flow');
        await page.getByTestId('pcu-search').fill('outlet');
        const hit = page.locator('.pcu-tree-results [data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Flow"]');
        await expect(hit.locator('.pcu-tree__name')).toContainText('Flow Line 1 outlet flow');
    });

    test('the tag tree and search are as they were after another tab and back', async ({ page }) => {
        await openChart(page);
        const line1 = page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]');
        await line1.click();
        await expect(line1).toHaveAttribute('aria-expanded', 'true');
        const flow = page.locator('.pcu-tree-wrap [data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Flow"]');
        await expect(flow).toBeVisible();
        await page.getByTestId('pcu-search').fill('outlet');
        const hit = page.locator('.pcu-tree-results [data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Flow"]');
        await expect(hit).toBeVisible();
        await openTab(page, 'pens');
        await expect(page.getByTestId('pcu-search')).toHaveCount(0);
        await openTab(page, 'tags');
        await expect(page.getByTestId('pcu-search')).toHaveValue('outlet');
        await expect(hit).toBeVisible();
        await page.getByTestId('pcu-search').fill('');
        await expect(line1).toHaveAttribute('aria-expanded', 'true');
        await expect(flow).toBeVisible();
    });

    test('a tag dragged from the tree onto the chart is added', async ({ page }) => {
        await openChart(page);
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Tank"]').click();
        await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Tank/Level"]').dragTo(page.getByTestId('pcu-plot'));
        await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
    });
});

test('a clean dashboard: only charts, no controls, the wheel leaves the range alone', async ({ page }) => {
    // (What the tiles ask the gateway: a clean tile shows no list of saved charts, so reads none.)
    const asked: string[] = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        const text = typeof f.payload === 'string' ? f.payload : f.payload.toString();
        for (const m of text.matchAll(/\\*"op\\*":\\*"(charts\.[a-z]+)/g)) asked.push(m[1]);
    }));
    await page.goto('/data/perspective/client/powerchart/dashboard');
    const charts = page.locator('[data-testid=pcu-root][data-display=clean]');
    await expect(charts).toHaveCount(5, { timeout: 60_000 });
    await expect(charts.first().getByTestId('pcu-legend')).toContainText('Line1/Flow');
    await page.waitForTimeout(1500);
    expect(asked.filter((op) => op === 'charts.list')).toEqual([]);
    // No range controls on the charts: the one time range is the dashboard's own, at the top.
    await expect(charts.getByTestId('pcu-range')).toHaveCount(0);
    await expect(page.getByTestId('pcu-timerange')).toHaveCount(1);
    await expect(page.getByTestId('pcu-panel-toggle')).toHaveCount(0);
    await expect(page.getByTestId('pcu-tab-tags')).toHaveCount(0);
    const first = charts.first();
    await expect(first.getByTestId('pcu-legend')).toContainText('Line1/Flow');
    // Step lanes are named (with their colour key) on the plot, not again in a tile's legend.
    await expect(page.locator('[data-testid=pcu-legend-item]').filter({ hasText: 'Line1/Mode' })).toHaveCount(0);
    const start = await first.getAttribute('data-start');
    const plot = await first.getByTestId('pcu-plot').boundingBox();
    await page.mouse.move(plot!.x + plot!.width / 2, plot!.y + plot!.height / 2);
    await page.mouse.wheel(0, -400);
    await page.mouse.down();
    await page.mouse.move(plot!.x + plot!.width / 2 + 120, plot!.y + plot!.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    expect(await first.getAttribute('data-start')).toBe(start);
    // Hovering still shows the values.
    await page.mouse.move(plot!.x + plot!.width * 0.6, plot!.y + plot!.height / 2);
    await expect(first.locator('[data-testid=pcu-trace-box]').first()).toBeVisible();
});

test('a tile without its legend still says why its saved chart is not there', async ({ page }) => {
    await page.goto('/data/perspective/client/powerchart/dashboard');
    const tile = page.locator('[data-testid=pcu-root][data-display=clean]').first();
    await expect(tile.getByTestId('pcu-legend')).toContainText('Line1/Flow', { timeout: 60_000 });
    // (Written in the browser, as a binding would: no legend, then a saved chart that does not exist.)
    const wrote = await page.evaluate(() => {
        const client = (window as any).__client;
        const view = [...client.page.views.values()][0];
        const find = (x: any): any => {
            if (!x) return null;
            if (x.def?.type === 'mustrysolutions.powerchartultra.chart' && x.def?.meta?.name === 'flow') return x;
            for (const k of x.childComponents ? [...x.childComponents] : []) {
                const f = find(k);
                if (f) return f;
            }
            return null;
        };
        const chart = find(view.root);
        if (!chart) return false;
        chart.props.write('legend', false);
        chart.props.write('chartId', 'no-such-chart');
        return true;
    });
    expect(wrote).toBe(true);
    await expect(tile.getByTestId('pcu-legend')).toContainText('There is no chart at this link');
    await expect(tile.locator('[data-testid=pcu-legend-item]')).toHaveCount(0);
});

test.describe('readings', () => {
    test('a range ending later than now (Today) shows its readings, not a load that never ends', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Today so far$/ }).click();
        // (Its latest value, read at the trace near the end of what has been read.)
        await expect(page.getByTestId('pcu-range-label')).toHaveText(/Today/);
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Line1/Flow' });
        await expect(async () => {
            await page.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
            await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5);
            await expect(box).toContainText(/[\d,.]+ m³\/h/, { timeout: 1000 });
        }).toPass({ timeout: 15_000 });
    });

    test('Today so far, a box zoom, Back: Today so far again, still from midnight as the clock moves', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Today so far$/ }).click();
        await expect(page.getByTestId('pcu-range-label')).toHaveText(/Today/);
        await expect.poll(() => fromText(page)).toMatch(/ 00:00:00$/);
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        await page.mouse.move(plot.x + plot.width * 0.3, plot.y + plot.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5, { steps: 6 });
        await page.mouse.up();
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
        await expect(page.getByTestId('pcu-range-label')).not.toHaveText(/Today/);
        await page.getByTestId('pcu-back').click();
        // (Not a span of hours that moves on with the clock: midnight stays its start.)
        await expect(page.getByTestId('pcu-range-label')).toHaveText(/Today/);
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'true');
        expect(await fromText(page)).toMatch(/ 00:00:00$/);
        await page.waitForTimeout(2500);
        expect(await fromText(page)).toMatch(/ 00:00:00$/);
    });

    test('a fixed start up to now stays where it was put, and reopens as typed', async ({ page }) => {
        await openChart(page);
        // (Yesterday 00:30, from the range's end, which is now: always in the past, whatever the time
        // of day the test runs, where today 00:30 is still to come between midnight and 00:30.)
        const today = ((await page.getByTestId('pcu-root').getAttribute('data-end')) ?? '').slice(0, 10);
        const y = new Date(`${today}T00:00:00Z`);
        y.setUTCDate(y.getUTCDate() - 1);
        const day = y.toISOString().slice(0, 10);
        const words = `${y.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][y.getUTCMonth()]}`;
        await setRange(page, `${day} 00:30`, 'now');
        await expect(page.getByTestId('pcu-range-label')).toHaveText(`Since ${words} 00:30`);
        await expect.poll(() => fromText(page)).toBe(`${day} 00:30:00`);
        // Live moves the end, not the start.
        await page.waitForTimeout(2500);
        expect(await fromText(page)).toBe(`${day} 00:30:00`);
        await page.getByTestId('pcu-range').click();
        await expect(page.getByTestId('pcu-tp-from-date')).toHaveValue(day);
        await expect(page.getByTestId('pcu-tp-from-time')).toHaveValue('00:30');
        await expect(page.getByTestId('pcu-tp-now')).toHaveAttribute('aria-pressed', 'true');
        await page.keyboard.press('Escape');
    });
});

test.describe('ways to show a pen', () => {
    test('a pen shows as bars, and back as a line; a state lane takes the configuration\'s state colours', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
        const flow = page.getByTestId('pcu-pen-editor');
        await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
        await expect(flow.getByTestId('pcu-pen-show-as')).toHaveValue('bar');
        // Kept in the chart's state (the link), and the legend swatch is a bar.
        await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain('pcu=');
        await flow.getByTestId('pcu-pen-show-as').selectOption('line');
        await expect(flow.getByTestId('pcu-pen-show-as')).toHaveValue('line');
        await page.keyboard.press('Escape');
        // The operating mode as a lane: Auto in the configuration's green, its colour editable per chart.
        await openTab(page, 'tags');
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]').click();
        await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Mode"]').click();
        await openTab(page, 'pens');
        const row = page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Mode' });
        // Its swatch in the list shows its states' colours, not one pen colour; it opens their editor.
        await expect(row.getByTestId('pcu-pen-states-swatch')).toBeVisible();
        await expect(row.locator('input.pcu-pen__color')).toHaveCount(0);
        await row.getByTestId('pcu-pen-states-swatch').click();
        const mode = page.getByTestId('pcu-pen-editor');
        await expect(mode.getByTestId('pcu-pen-show-as')).toHaveValue('lane');
        const auto = mode.getByTestId('pcu-pen-states').locator('.pcu-states__row').filter({ hasText: 'Auto' });
        await expect(auto.getByTestId('pcu-state-color')).toHaveValue('#2e7d32');
        const unset = await page.evaluate(() => location.hash);
        await auto.getByTestId('pcu-state-color').fill('#123456');
        await expect(auto.getByTestId('pcu-state-color')).toHaveValue('#123456');
        await expect(auto.getByRole('button', { name: 'Reset' })).toBeVisible();
        // Kept by the state's value in the link: the colour is the chart's own once it opens again.
        await expect.poll(() => page.evaluate(() => location.hash)).not.toBe(unset);
        await reloadSettled(page);
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Mode' }).getByTestId('pcu-pen-states-swatch').click();
        const again = page.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-states').locator('.pcu-states__row').filter({ hasText: 'Auto' });
        await expect(again.getByTestId('pcu-state-color')).toHaveValue('#123456');
        await expect(again.getByRole('button', { name: 'Reset' })).toBeVisible();
    });
});

test.describe('a bound pen drawn as bars', () => {
    /** The style the link keeps for the pen of a binding. */
    const styleInLink = (page: import('@playwright/test').Page, ref: string) => page.evaluate((r) => {
        const m = /pcu=1\.([A-Za-z0-9_-]+)/.exec(location.hash);
        if (!m) return 'no state';
        const json = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
        const pens = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0)))).pens as
            Array<{ ref?: string; style?: string; line?: string }>;
        const pen = pens.find((p) => p.ref === r);
        return pen ? `${pen.style ?? 'unset'}/${pen.line ?? 'linear'}` : 'no pen';
    }, ref);

    test('Line and Step line override its binding, also once the link is opened again', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'tags');
        await page.locator('[data-testid=pcu-bound][data-id=batch-yield]').click();
        await preset(page, '7d');
        const swatch = page.getByTestId('pcu-legend-item').filter({ hasText: 'Batch yield' }).locator('.pcu-legend__swatch');
        // As its binding asks: bars.
        await expect(swatch.locator('rect')).toHaveCount(2);
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pen').filter({ hasText: 'Batch yield' }).getByTestId('pcu-pen-edit').click();
        const editor = page.getByTestId('pcu-pen-editor');
        await expect(editor.getByTestId('pcu-pen-show-as')).toHaveValue('bar');
        await expect.poll(() => styleInLink(page, 'batch-yield')).toBe('unset/linear');
        await editor.getByTestId('pcu-pen-show-as').selectOption('line');
        await expect(editor.getByTestId('pcu-pen-show-as')).toHaveValue('line');
        await expect(swatch.locator('line')).toHaveCount(1);
        await expect.poll(() => styleInLink(page, 'batch-yield')).toBe('line/linear');
        await editor.getByTestId('pcu-pen-show-as').selectOption('step');
        await expect(editor.getByTestId('pcu-pen-show-as')).toHaveValue('step');
        await expect(swatch.locator('line')).toHaveCount(1);
        await expect.poll(() => styleInLink(page, 'batch-yield')).toBe('line/step');
        // Opened again from the link: still a step line, not the binding's bars.
        await page.reload();
        await expect(page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
        await expect(swatch.locator('line')).toHaveCount(1);
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pen').filter({ hasText: 'Batch yield' }).getByTestId('pcu-pen-edit').click();
        await expect(page.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-show-as')).toHaveValue('step');
    });
});

test.describe('a tag pen starts as its history is stored', () => {
    const SETPOINT = '[default]PowerChartDemo/Line1/FlowSetpoint';
    /** The Show as of the pen in the Pens tab, from its settings, closed again. */
    const showAs = async (page: import('@playwright/test').Page, pen: import('@playwright/test').Locator) => {
        await openTab(page, 'pens');
        await pen.getByTestId('pcu-pen-edit').click();
        const select = page.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-show-as');
        await expect(select).toBeVisible();
        const value = await select.inputValue();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-pen-editor')).toHaveCount(0);
        return value;
    };
    const penOf = (page: import('@playwright/test').Page, text: string) => page.getByTestId('pcu-pen').filter({ hasText: text });

    test('deadband style Discrete: a step line; analog: a line; a Show as set is kept once the link opens again', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, SETPOINT);
        await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
        await expect(page.getByTestId('pcu-legend')).toContainText('FlowSetpoint');
        await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
        expect(await showAs(page, penOf(page, 'FlowSetpoint'))).toBe('step');
        expect(await showAs(page, penOf(page, 'Tank/Level'))).toBe('line');
        // The view's own pens (initial.pens) follow the same rule: Line1/Flow is a float on Auto.
        expect(await showAs(page, page.locator('[data-testid=pcu-pen][data-id=p1]'))).toBe('line');
        // Set to Line by hand: kept, also when the chart opens again from its link.
        await penOf(page, 'FlowSetpoint').getByTestId('pcu-pen-edit').click();
        await page.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-show-as').selectOption('line');
        await page.keyboard.press('Escape');
        await reloadSettled(page);
        expect(await showAs(page, penOf(page, 'FlowSetpoint'))).toBe('line');
    });

    test('a view\'s own pens: a Discrete tag a step line unless the view gives a line, which is kept', async ({ page }) => {
        await page.goto('/data/perspective/client/powerchart/steps');
        const charts = page.getByTestId('pcu-root');
        await expect(charts).toHaveCount(2, { timeout: 60_000 });
        await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
        /** The Show as of each pen of a chart, in the Pens tab's order. */
        const shown = async (chart: import('@playwright/test').Locator) => {
            if (!(await chart.getByTestId('pcu-tab-pens').isVisible())) await chart.getByTestId('pcu-panel-toggle').click();
            await chart.getByTestId('pcu-tab-pens').click();
            const out: string[] = [];
            const count = await chart.getByTestId('pcu-pen').count();
            for (let i = 0; i < count; i++) {
                const pen = chart.getByTestId('pcu-pen').nth(i);
                const name = (await pen.innerText()).includes('FlowSetpoint') ? 'setpoint' : 'flow';
                await pen.getByTestId('pcu-pen-edit').click();
                const select = chart.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-show-as');
                await expect(select).toBeVisible();
                out.push(`${name}=${await select.inputValue()}`);
                await page.keyboard.press('Escape');
                await expect(chart.getByTestId('pcu-pen-editor')).toHaveCount(0);
                await chart.getByTestId('pcu-tab-pens').click();
            }
            return out.sort().join(' ');
        };
        // No line given: the set point's tag info says step. The flow (Auto, a float) as the view asks: step.
        await expect.poll(() => shown(charts.nth(0))).toBe('flow=step setpoint=step');
        // A straight line asked of the set point: kept once its tag info is in.
        await expect.poll(() => shown(charts.nth(1))).toBe('setpoint=line');
    });

    test('a tag dragged onto the chart, its tag info read after it is added: a step line too', async ({ page }) => {
        await openChart(page);
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]').click();
        await page.locator(`[data-testid=pcu-tag][data-path="${SETPOINT}"]`).dragTo(page.getByTestId('pcu-plot'));
        await expect(page.getByTestId('pcu-legend')).toContainText('FlowSetpoint');
        await expect.poll(() => showAs(page, penOf(page, 'FlowSetpoint'))).toBe('step');
    });
});

test('one time range on the dashboard moves every tile', async ({ page }) => {
    await page.goto('/data/perspective/client/powerchart/dashboard');
    const charts = page.locator('[data-testid=pcu-root][data-display=clean]');
    await expect(charts).toHaveCount(5, { timeout: 60_000 });
    // The first four follow the dashboard's Last 8 hours.
    for (let i = 0; i < 4; i++) await expect.poll(async () => Number(await charts.nth(i).getAttribute('data-span'))).toBe(8 * 3_600_000);
    const range = page.getByTestId('pcu-timerange');
    await range.getByTestId('pcu-range').click();
    await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 24 hours$/ }).click();
    await expect(range.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    for (let i = 0; i < 4; i++) await expect.poll(async () => Number(await charts.nth(i).getAttribute('data-span'))).toBe(24 * 3_600_000);
});

test.describe('time picker by keyboard', () => {
    test('the calendar and the quick ranges are one Tab stop each, the focus stays in the panel, Apply waits for a valid range', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-range').click();
        const panel = page.getByTestId('pcu-tp-panel');
        await expect(page.getByTestId('pcu-tp-from-date')).toBeFocused();
        const at = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '');
        // From the From date to Apply in a dozen Tabs, the calendar one of them.
        let tabs = 0;
        let day = 0;
        while ((await at()) !== 'pcu-tp-apply' && tabs < 20) {
            await page.keyboard.press('Tab');
            tabs++;
            if ((await at()) === 'pcu-tp-day') day++;
        }
        expect(tabs).toBeLessThanOrEqual(12);
        expect(day).toBe(1);
        // The focus stays in the panel: Tab from Apply goes round to the quick ranges.
        await page.keyboard.press('Tab');
        await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="pcu-tp-panel"]'))).toBe(true);
        // The arrows move through the calendar's days; Enter picks.
        await page.locator('[data-testid=pcu-tp-day][tabindex="0"]').focus();
        const from = await page.evaluate(() => document.activeElement?.getAttribute('data-day'));
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowUp');
        const moved = await page.evaluate(() => document.activeElement?.getAttribute('data-day'));
        expect(moved).not.toBe(from);
        await page.keyboard.press('PageUp');
        await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('pcu-tp-day');
        await page.keyboard.press('Enter');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Enter');
        // The quick list's check follows the range being picked: none of them now.
        await expect(panel.locator('[data-testid=pcu-tp-quick-item][aria-checked=true]')).toHaveCount(0);
        await expect(page.getByTestId('pcu-tp-apply')).toBeEnabled();
        await page.keyboard.press('Escape');
        await expect(panel).toHaveCount(0);
    });
});

test.describe('a phone\'s toolbar and readout', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('Plots and View say what they are beside their icons', async ({ page }) => {
        await openChart(page);
        await expect(page.getByTestId('pcu-plots').locator('.pcu-btn__text')).toBeVisible();
        await expect(page.getByTestId('pcu-plots')).toContainText('Plots');
        await expect(page.getByTestId('pcu-view').locator('.pcu-btn__text')).toBeVisible();
        await expect(page.getByTestId('pcu-view')).toContainText('View');
    });

    test('a readout with more readings than fit says how many are below', async ({ page }) => {
        await openChart(page, '/overview');
        await expect(page.getByTestId('pcu-legend-item')).toHaveCount(4);
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        await page.touchscreen.tap(plot.x + plot.width * 0.6, plot.y + plot.height * 0.3);
        await expect(page.getByTestId('pcu-readout-row')).toHaveCount(4);
        const more = page.getByTestId('pcu-readout-more');
        await expect(more).toHaveText(/^\d+ more readings? ↓$/);
        await more.click();
        await expect(more).toHaveCount(0);
        await expect(page.getByTestId('pcu-readout-row').last()).toBeInViewport();
    });
});

test.describe('a phone\'s tag sheet', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('says to tap a tag, with no drag hint', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-panel-toggle').click();
        await page.getByTestId('pcu-tab-tags').click();
        await expect(page.getByTestId('pcu-tree-help')).toHaveText('Tap a tag to put it on the chart. Untick it to take it off.');
    });
});

test.describe('at 640 px wide', () => {
    test.use({ viewport: { width: 640, height: 900 } });

    test('the chart\'s title has room: Note and Export show their icons', async ({ page }) => {
        await openChart(page);
        const title = page.getByTestId('pcu-title-text');
        await expect(title).toHaveText('Unsaved chart');
        await expect(page.getByTestId('pcu-note')).toHaveAttribute('aria-label', 'Note');
        await expect(page.getByTestId('pcu-note')).not.toContainText('Note');
        await expect(page.getByTestId('pcu-export')).not.toContainText('Export');
        // (Once the toolbar has its width: the title whole, not "Unsaved ch…".)
        await expect.poll(() => title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
});

test('a toast sits at the top of the plots: never over the time axis, a trace\'s time or the legend', async ({ page }) => {
    await openChart(page);
    const at = (await page.getByTestId('pcu-plot').boundingBox())!;
    // A pinned trace, whose time is under the time axis.
    await page.mouse.click(at.x + at.width * 0.5, at.y + at.height * 0.5);
    // (A fourth unit gives a plot per unit, and says so with Undo, as a toast.)
    await toggleTag(page, '[default]PowerChartDemo/Line1/Temperature');
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await expect(page.getByTestId('pcu-toast')).toContainText('More than three units');
    const toast = (await page.getByTestId('pcu-toast').boundingBox())!;
    const legend = (await page.getByTestId('pcu-legend').boundingBox())!;
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    const time = (await page.locator('.pcu-trace__time').first().boundingBox())!;
    const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    expect(toast.y).toBeGreaterThanOrEqual(plot.y);
    expect(toast.y + toast.height).toBeLessThan(plot.y + plot.height / 3);
    expect(toast.y + toast.height).toBeLessThanOrEqual(legend.y + 1);
    expect(overlaps(toast, time)).toBe(false);
    // The trace's time is still where it was, under the time axis, and in view.
    await expect(page.locator('.pcu-trace__time').first()).toBeInViewport();
});

test.describe('time picker on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('quick ranges and a range of your own, one section open at a time', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-range').click();
        const panel = page.getByTestId('pcu-tp-panel');
        await expect(panel).toHaveAttribute('data-layout', 'sheet');
        // Last 8 hours is a quick range: those are open.
        await expect(page.getByTestId('pcu-tp-section-quick')).toHaveAttribute('aria-expanded', 'true');
        await expect(page.getByTestId('pcu-tp-quick-item').first()).toBeVisible();
        await expect(page.getByTestId('pcu-calendar')).toHaveCount(0);
        await page.getByTestId('pcu-tp-section-custom').click();
        await expect(page.getByTestId('pcu-tp-section-custom')).toHaveAttribute('aria-expanded', 'true');
        await expect(page.getByTestId('pcu-tp-quick-item')).toHaveCount(0);
        await expect(page.getByTestId('pcu-calendar')).toBeVisible();
        // The range's days are scrolled into view.
        await expect(panel.locator('.pcu-tp__day--end, .pcu-tp__day--start').last()).toBeInViewport();
    });

    test('a fixed range across two days is said whole in the range button, on two lines', async ({ page }) => {
        // (21:50 two days ago to 02:10 yesterday: the end has its own date.)
        const end = new Date();
        end.setDate(end.getDate() - 1);
        end.setHours(2, 10, 0, 0);
        const start = end.getTime() - (4 * 60 + 20) * 60_000;
        const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: '[default]PowerChartDemo/Line1/Flow' }],
            live: false, start, end: end.getTime() };
        await openChart(page, `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
        const label = page.getByTestId('pcu-range-label');
        await expect(label).toHaveText(/^\d+ \w{3} 21:50 to \d+ \w{3} 02:10$/);
        const parts = label.locator('> span');
        await expect(parts).toHaveCount(2);
        // Neither line is cut, and the end is under the start.
        for (const part of await parts.all()) expect(await part.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        const [a, b] = [(await parts.nth(0).boundingBox())!, (await parts.nth(1).boundingBox())!];
        expect(b.y).toBeGreaterThan(a.y + a.height / 2);
        const button = (await page.getByTestId('pcu-range').boundingBox())!;
        expect(b.y + b.height).toBeLessThanOrEqual(button.y + button.height);
    });

    test('a quick range longer than the configuration allows says why in the sheet', async ({ page }) => {
        await openChart(page, '/restricted');
        await page.getByTestId('pcu-range').click();
        const off = page.getByTestId('pcu-tp-quick-item').filter({ hasText: 'Last 30 days' });
        await expect(off).toHaveAttribute('aria-disabled', 'true');
        await expect(page.getByTestId('pcu-tp-quick-off')).toHaveText('Maximum range here is 7 days: Last 30 days is off.');
        await expect(page.getByTestId('pcu-tp-quick-off')).toBeInViewport();
    });
});

test.describe('a phone with something floating over the page', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    /** A fixed box at the bottom right, as Perspective's app bar toggle is when a project keeps it. */
    const float = (page: import('@playwright/test').Page) => page.evaluate(() => {
        const d = document.createElement('div');
        d.id = 'e2e-float';
        d.style.cssText = 'position:fixed;right:14px;bottom:8px;width:70px;height:48px;background:#222;z-index:9999';
        document.body.appendChild(d);
    });

    /** Taps the middle of an element with a finger, as a person does; what is on top gets it. */
    async function tap(page: import('@playwright/test').Page, el: import('@playwright/test').Locator) {
        const b = (await el.boundingBox())!;
        await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    }

    test('the sample hides the app bar toggle; a pen editor\'s Done and the panel\'s last rows stay clear of an overlay', async ({ page }) => {
        await openChart(page);
        await expect(page.locator('.bar-reveal')).toHaveCount(0);
        await float(page);
        // (A phone's legend has no pencils: a pen's settings from the Pens tab.)
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pen-edit').first().click();
        const editor = page.getByTestId('pcu-pen-editor');
        await expect(editor).toBeVisible();
        await expect(editor.getByTestId('pcu-pen-editor-cue')).toHaveText('Changes show on the chart at once.');
        // The footer has risen above the overlay: a finger on Done closes the editor.
        await expect.poll(async () => (await editor.getByTestId('pcu-pen-editor-done').boundingBox())!.y + 40)
            .toBeLessThanOrEqual(await page.locator('#e2e-float').evaluate((e) => e.getBoundingClientRect().top));
        await tap(page, editor.getByTestId('pcu-pen-editor-done'));
        await expect(editor).toHaveCount(0);
        // The Charts list scrolls its last row above the overlay too.
        await openTab(page, 'charts');
        const body = page.locator('.pcu-panel__body');
        await expect.poll(() => body.evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom))).toBeGreaterThan(48);
    });
});
