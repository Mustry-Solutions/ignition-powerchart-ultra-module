import { expect, needsTimescale, openChart, openTab, test } from './helpers';

// Bars per period: one bar per hour (or day, ...), each the sum, average, ... of the values
// stored in it, read from the historian on the gateway.
test('a pen as bars per hour: the period and what a bar is, kept in the link', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    // The pen's settings: what they change shows on the chart beside them at once.
    const flow = page.getByTestId('pcu-pen-editor');
    await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
    const bars = flow.getByTestId('pcu-pen-bars');
    // Automatic first: a bar per point as the chart reads the pen.
    await expect(bars.getByTestId('pcu-bars-unit')).toHaveValue('auto');
    await expect(bars).toContainText('the average of its slice');
    await bars.getByTestId('pcu-bars-unit').selectOption('hour');
    await bars.getByTestId('pcu-bars-value').selectOption('sum');
    // The default range is 8 hours: 8 or 9 bars (the hour now is still running).
    await expect(flow.getByTestId('pcu-pen-editor-stat')).toHaveText(/^(8|9) bars, sum per hour( \(the last one so far(: [\d,.]+, above the plot)?\))?$/, { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain('pcu=');
    // The legend says what a bar is; the x-trace says it before the value with the bar's period.
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow' })).toContainText(/sum per hour|sum\/h/);
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
    const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Line1/Flow' });
    // A rate added up is no amount in m³/h (nor m³): the box says what it is, with the bar's period
    // in one format for every bar, on a second line under the value and the pen's whole name.
    await expect(box).toHaveAttribute('data-lines', '2');
    await expect(box).toContainText(/^[\d,.]+( \(so far\))?Line1\/Flow/);
    await expect(box.getByTestId('pcu-trace-sub')).toHaveText(/^sum of stored values \w{3} \d+ \w{3}(?: \d{4})? \d\d:\d\d to (\w{3} \d+ \w{3}(?: \d{4})? )?(\d\d:\d\d|now)$/);
    await expect(box).not.toContainText('m³/h');
    await expect(box).not.toContainText('outside the view');
    await expect(box).toHaveAttribute('title', /\nSum of \w{3} \d+ \w{3}(?: \d{4})? \d\d:\d\d to (\w{3} \d+ \w{3}(?: \d{4})? )?(\d\d:\d\d|now, so far: the period has not ended yet)$/);
    await page.mouse.move(1, 1);
    // Every 15 minutes, the median.
    await bars.getByTestId('pcu-bars-every').fill('15');
    await bars.getByTestId('pcu-bars-unit').selectOption('minute');
    await bars.getByTestId('pcu-bars-value').selectOption('median');
    await expect(flow.getByTestId('pcu-pen-editor-stat')).toHaveText(/^(32|33) bars, median per 15 minutes/, { timeout: 30_000 });
    // Back to Automatic.
    await bars.getByTestId('pcu-bars-unit').selectOption('auto');
    await expect(flow.getByTestId('pcu-pen-editor-stat')).toHaveText(/points/, { timeout: 30_000 });
});

test('bars beyond the plot get a cap with their value', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    const flow = page.getByTestId('pcu-pen-editor');
    await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
    const bars = flow.getByTestId('pcu-pen-bars');
    await bars.getByTestId('pcu-bars-unit').selectOption('hour');
    await bars.getByTestId('pcu-bars-value').selectOption('sum');
    await expect(flow.getByTestId('pcu-pen-editor-stat')).toHaveText(/bars, sum per hour/, { timeout: 30_000 });
    await flow.getByTestId('pcu-pen-editor-done').click();
    const plot = page.getByTestId('pcu-plot');
    // The bars' axis scaled by hand far below them (the wheel on the axis): each bar is capped.
    const handle = page.locator('.pcu-axis-handle').first();
    const hb = (await handle.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -400);
    await expect(plot).toHaveAttribute('data-bar-caps', /\S+:\d+/);
    // Back to automatic: the finished bars fit; only a bar still filling may stand out.
    await page.getByTestId('pcu-axis-auto').first().click();
    await expect(plot).not.toHaveAttribute('data-bar-caps', /:([2-9]|\d\d)/);
});

test('a comparison of bars per hour is the bars of the earlier hours, said with their own period', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    const flow = page.getByTestId('pcu-pen-editor');
    await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
    const bars = flow.getByTestId('pcu-pen-bars');
    await bars.getByTestId('pcu-bars-unit').selectOption('hour');
    await bars.getByTestId('pcu-bars-value').selectOption('sum');
    await expect(flow.getByTestId('pcu-pen-editor-stat')).toHaveText(/^(8|9) bars, sum per hour/, { timeout: 30_000 });
    await page.keyboard.press('Escape');
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    await expect(page.getByTestId('pcu-compare-chip')).toContainText('1 day');
    // The x-trace: the bar of the hour a day earlier, in the pen's own words, with that hour in its tooltip.
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.45, plot.y + plot.height * 0.5);
    const box = page.locator('[data-testid=pcu-trace-box][data-id$=":cmp"]').filter({ hasText: 'Line1/Flow' });
    await expect(box).toHaveCount(1, { timeout: 30_000 });
    await expect(box).toHaveAttribute('title', /^1 day earlier, \w{3} \d+ \w{3}(?: \d{4})? \d\d:00 to \d\d:00 · .*Line1\/Flow: [\d,.]+$/);
    await expect(box).not.toContainText('m³/h');
});

test('a comparison whose earlier bars could not be read for a pen says so beside it', async ({ page }) => {
    // Bars of a month on a configuration of 7 days: the gateway refuses them for the pen, for its
    // own bars and the earlier period's, in an answer that is otherwise fine.
    await openChart(page, '/restricted');
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    const flow = page.getByTestId('pcu-pen-editor');
    await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
    await flow.getByTestId('pcu-pen-bars').getByTestId('pcu-bars-unit').selectOption('month');
    await page.keyboard.press('Escape');
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    const error = page.getByTestId('pcu-compare-error');
    await expect(error).toHaveCount(1, { timeout: 30_000 });
    await expect(error).toContainText('Flow');
    await expect(error).toHaveAttribute('title', /could not be read for .*Flow: /);
});

// On the TimescaleDB historian, as on any other, bars within the pen's raw-read budget are read value
// by value (a value a minute there): no count or share of good of its own decides what is read.
test('bars on the TimescaleDB historian: every stored value read and counted, nothing said to be missing', async ({ page }) => {
    needsTimescale();
    test.setTimeout(120_000);
    await openChart(page, '/timescale');
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    const flow = page.getByTestId('pcu-pen-editor');
    await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
    const bars = flow.getByTestId('pcu-pen-bars');
    await bars.getByTestId('pcu-bars-unit').selectOption('hour');
    await bars.getByTestId('pcu-bars-value').selectOption('count');
    await expect(flow.getByTestId('pcu-pen-editor-stat')).toHaveText(/^(24|25) bars, count per hour/, { timeout: 30_000 });
    await flow.getByTestId('pcu-pen-editor-done').click();
    const legend = page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow' });
    await expect(legend).toHaveAttribute('title', /One bar per hour: the count of its values/);
    await expect(legend).not.toHaveAttribute('title', /bad-quality|Some periods have no bar/);
    // A finished hour holds its 60 values, one a minute.
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Line1/Flow' });
    await expect(async () => {
        await page.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height * 0.6);
        await page.mouse.move(plot.x + plot.width * 0.42, plot.y + plot.height * 0.6);
        await expect(box).toContainText(/^60Line1\/Flow/, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
});

test('a text tag\'s bars count its stored values, and a sum of them says why not', async ({ page }) => {
    const state = {
        // (A day: the demo's Mode changes at 2, 4, 6, 7, 18 and 19 h UTC and an unchanged text is
        // stored once, so eight hours of a fresh stack can hold a single stored value, one bar.)
        pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: '[default]PowerChartDemo/Line1/Mode' }],
        live: true, span: 24 * 3_600_000
    };
    await openChart(page, `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Mode' }).getByTestId('pcu-pen-edit').click();
    const mode = page.getByTestId('pcu-pen-editor');
    await mode.getByTestId('pcu-pen-show-as').selectOption('bar');
    const bars = mode.getByTestId('pcu-pen-bars');
    await bars.getByTestId('pcu-bars-unit').selectOption('hour');
    await bars.getByTestId('pcu-bars-value').selectOption('count');
    // (Its values are text: each stored one counts.)
    await expect(mode.getByTestId('pcu-pen-editor-stat')).toHaveText(/^\d+ bars, count per hour/, { timeout: 30_000 });
    await bars.getByTestId('pcu-bars-value').selectOption('sum');
    await expect(mode.getByTestId('pcu-pen-editor-stat')).toContainText('holds text', { timeout: 30_000 });
    await expect(mode.getByTestId('pcu-pen-editor-stat')).toContainText('Count');
});

// The TimescaleDB historian answers no Count row for a range with nothing stored (a slice with
// nothing in it has no row): an empty range, no bars, not a failure.
test('bars of a range with nothing stored on the TimescaleDB historian are none, not a failure', async ({ page }) => {
    needsTimescale();
    test.setTimeout(120_000);
    const start = Date.UTC(2024, 0, 10);
    const state = {
        pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: '[default]PowerChartTimescale/Line1/Flow', style: 'bar',
            bars: { every: 1, unit: 'hour', value: 'sum' } }],
        live: false, start, end: start + 86_400_000
    };
    await openChart(page, `/timescale#tc=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
    await openTab(page, 'pens');
    const pen = page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' });
    await expect(pen.locator('.pcu-pen__stat')).toHaveText('0 bars, sum per hour', { timeout: 30_000 });
    await expect(pen).not.toContainText('gives no sums');
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow' }))
        .not.toHaveAttribute('title', /could not|no sums|bad-quality/);
});
