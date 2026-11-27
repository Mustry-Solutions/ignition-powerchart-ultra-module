import { expect, openChart, openTab, test } from './helpers';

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
    await expect(flow.getByTestId('pcu-pen-editor-stat')).toHaveText(/^(8|9) bars, sum per hour( \(the last one so far\))?$/, { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain('pcu=');
    // The legend says what a bar is; the x-trace says it before the value with the bar's period.
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow' })).toContainText(/sum per hour|sum\/h/);
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
    const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Line1/Flow' });
    // A rate added up is no amount in m³/h (nor m³): the box says what it is, with the bar's period.
    await expect(box).toContainText(/^sum of stored values \d\d:\d\d to (\d\d:\d\d|now)(, partly outside the view)?\s*[\d,.]+/);
    await expect(box).not.toContainText('m³/h');
    await expect(box).toHaveAttribute('title', /\nSum of \d\d:\d\d to (\d\d:\d\d|now, so far)$/);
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
