import { expect, expressionMode, fromText, openChart, openTab, plots, preset, setRange, spanMs, test } from './helpers';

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
        await page.getByTestId('pcu-tp-apply').click();
        await expect(page.getByTestId('pcu-tp-panel').getByRole('alert')).toContainText('is not a time');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
    });
});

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
        const pressure = page.getByTestId('pcu-pen').filter({ hasText: 'discharge pressure' });
        await pressure.locator('.pcu-pen__name').click();
        await pressure.getByTestId('pcu-pen-plot').selectOption({ label: 'New plot below' });
        await expect(page.getByTestId('pcu-plots')).toContainText('2 plots');
        await expect(page.getByTestId('pcu-plot-group').filter({ hasText: 'discharge pressure' })).toHaveAttribute('data-plot', '2');
        await expect(page.getByTestId('pcu-plot-group').filter({ hasText: 'Line 2 outlet flow' })).toHaveAttribute('data-plot', '1');
    });

    test('a tag dragged from the tree onto the chart is added', async ({ page }) => {
        await openChart(page);
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Tank"]').click();
        await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Tank/Level"]').dragTo(page.getByTestId('pcu-plot'));
        await expect(page.getByTestId('pcu-legend')).toContainText('Buffer tank level');
    });
});

test('a clean dashboard: only charts, no controls, the wheel leaves the range alone', async ({ page }) => {
    await page.goto('/data/perspective/client/powerchart/dashboard');
    const charts = page.locator('[data-testid=pcu-root][data-display=clean]');
    await expect(charts).toHaveCount(4, { timeout: 60_000 });
    // No range controls on the charts: the one time range is the dashboard's own, at the top.
    await expect(charts.getByTestId('pcu-range')).toHaveCount(0);
    await expect(page.getByTestId('pcu-timerange')).toHaveCount(1);
    await expect(page.getByTestId('pcu-panel-toggle')).toHaveCount(0);
    await expect(page.getByTestId('pcu-tab-tags')).toHaveCount(0);
    const first = charts.first();
    await expect(first.getByTestId('pcu-legend')).toContainText('Line 1 outlet flow');
    // A state lane's key marks the state now, which stands for its value: the state is not said twice.
    const mode = page.locator('[data-testid=pcu-legend-item]').filter({ hasText: 'Line 1 operating mode' });
    await expect(mode.getByTestId('pcu-state-key')).toBeVisible();
    await expect(mode.getByTestId('pcu-state-now')).toHaveCount(1);
    await expect(mode.locator('.pcu-legend__value')).toHaveCount(0);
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

test.describe('readings', () => {
    test('a range ending later than now (Today) shows its readings, not a load that never ends', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Today$/ }).click();
        await expect(page.getByTestId('pcu-legend')).toContainText(/Line 1 outlet flow\s*[\d,.]+ m³\/h/, { timeout: 15_000 });
        await expect(page.getByTestId('pcu-legend-when')).toContainText('Latest, at');
    });

    test('a fixed start up to now stays where it was put, and reopens as typed', async ({ page }) => {
        await openChart(page);
        // (Today's date from the range's end, which is now.)
        const today = ((await page.getByTestId('pcu-root').getAttribute('data-end')) ?? '').slice(0, 10);
        await setRange(page, `${today} 00:30`, 'now');
        await expect(page.getByTestId('pcu-range-label')).toHaveText('Since 00:30');
        await expect.poll(() => fromText(page)).toBe(`${today} 00:30:00`);
        // Live moves the end, not the start.
        await page.waitForTimeout(2500);
        expect(await fromText(page)).toBe(`${today} 00:30:00`);
        await page.getByTestId('pcu-range').click();
        await expect(page.getByTestId('pcu-tp-from-date')).toHaveValue(today);
        await expect(page.getByTestId('pcu-tp-from-time')).toHaveValue('00:30');
        await expect(page.getByTestId('pcu-tp-now')).toHaveAttribute('aria-pressed', 'true');
        await page.keyboard.press('Escape');
    });
});

test.describe('ways to show a pen', () => {
    test('a pen shows as bars, and back as a line; a state lane takes the configuration\'s state colours', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'pens');
        const flow = page.getByTestId('pcu-pen').filter({ hasText: 'Line 1 outlet flow' });
        await flow.locator('.pcu-pen__name').click();
        await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
        await expect(flow.getByTestId('pcu-pen-show-as')).toHaveValue('bar');
        // Kept in the chart's state (the link), and the legend swatch is a bar.
        await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain('pcu=');
        await flow.getByTestId('pcu-pen-show-as').selectOption('line');
        await expect(flow.getByTestId('pcu-pen-show-as')).toHaveValue('line');
        // The operating mode as a lane: Auto in the configuration's green, its colour editable per chart.
        await openTab(page, 'tags');
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]').click();
        await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Mode"]').click();
        await openTab(page, 'pens');
        const mode = page.getByTestId('pcu-pen').filter({ hasText: 'operating mode' });
        await mode.locator('.pcu-pen__name').click();
        await expect(mode.getByTestId('pcu-pen-show-as')).toHaveValue('lane');
        // Its swatch in the list shows its states' colours, not one pen colour.
        await expect(mode.getByTestId('pcu-pen-states-swatch')).toBeVisible();
        await expect(mode.locator('input.pcu-pen__color')).toHaveCount(0);
        const auto = mode.getByTestId('pcu-pen-states').locator('.pcu-states__row').filter({ hasText: 'Auto' });
        await expect(auto.getByTestId('pcu-state-color')).toHaveValue('#2e7d32');
        await auto.getByTestId('pcu-state-color').fill('#123456');
        await expect(auto.getByTestId('pcu-state-color')).toHaveValue('#123456');
        await expect(auto.getByRole('button', { name: 'Reset' })).toBeVisible();
    });
});

test('a wide tile\'s legend: the time in a narrow column, every pen beside it, also on later rows', async ({ page }) => {
    // (At this width every tile is wide enough for the time's own column.)
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.goto('/data/perspective/client/powerchart/dashboard');
    const legends = page.locator('.pcu-legend--wide');
    await expect(legends.first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    // (Once the tags' names have arrived: until then a lane's key is short enough for one row.)
    await expect(page.getByTestId('pcu-state-key')).toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator('.pcu-legend--wide').filter({ hasText: 'Line 1 operating mode' })).toBeVisible({ timeout: 30_000 });
    // Measured again until the layout has settled (names and values arrive one after another).
    const measure = async (): Promise<{ left: number; rows: number }> => {
        let left = 0;
        let rows = 0;
        for (const legend of await legends.all()) {
            const when = (await legend.getByTestId('pcu-legend-when').boundingBox())!;
            const tops = new Set<number>();
            for (const item of await legend.getByTestId('pcu-legend-item').all()) {
                const b = (await item.boundingBox())!;
                if (b.x < when.x + when.width) left++;
                tops.add(Math.round(b.y));
            }
            rows = Math.max(rows, tops.size);
        }
        return { left, rows };
    };
    // No pen left of the time, also on later rows (the state tile's lanes on two rows: the case that broke).
    await expect.poll(measure, { timeout: 20_000 }).toEqual({ left: 0, rows: 2 });
    // Hovering: a reading may be cut to fit, a pen's name (with room for it) never.
    const cut = () => page.locator('.pcu-legend--wide .pcu-legend__name').evaluateAll((els) =>
        els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));
    for (const plot of await page.getByTestId('pcu-plot').all()) {
        const b = (await plot.boundingBox())!;
        await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5);
        await expect.poll(cut).toEqual([]);
    }
});

test('one time range on the dashboard moves every tile', async ({ page }) => {
    await page.goto('/data/perspective/client/powerchart/dashboard');
    const charts = page.locator('[data-testid=pcu-root][data-display=clean]');
    await expect(charts).toHaveCount(4, { timeout: 60_000 });
    // All four follow the dashboard's Last 8 hours.
    for (let i = 0; i < 4; i++) await expect.poll(async () => Number(await charts.nth(i).getAttribute('data-span'))).toBe(8 * 3_600_000);
    const range = page.getByTestId('pcu-timerange');
    await range.getByTestId('pcu-range').click();
    await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 24 hours$/ }).click();
    await expect(range.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    for (let i = 0; i < 4; i++) await expect.poll(async () => Number(await charts.nth(i).getAttribute('data-span'))).toBe(24 * 3_600_000);
});
