import { expect, openChart, openTab, test } from './helpers';

// Bars per period: one bar per hour (or day, ...), each the sum, average, ... of the values
// stored in it, read from the historian on the gateway.
test('a pen as bars per hour: the period and what a bar is, kept in the link', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    const flow = page.getByTestId('pcu-pen').filter({ hasText: 'Line 1 outlet flow' });
    await flow.locator('.pcu-pen__name').click();
    await flow.getByTestId('pcu-pen-show-as').selectOption('bar');
    const bars = flow.getByTestId('pcu-pen-bars');
    // Automatic first: a bar per point as the chart reads the pen.
    await expect(bars.getByTestId('pcu-bars-unit')).toHaveValue('auto');
    await expect(bars).toContainText('the average of its slice');
    await bars.getByTestId('pcu-bars-unit').selectOption('hour');
    await bars.getByTestId('pcu-bars-value').selectOption('sum');
    // The default range is 8 hours: 8 or 9 bars (the hour now is still running).
    await expect(flow.locator('.pcu-pen__stat')).toHaveText(/^(8|9) bars, sum per hour( \(the last one so far\))?$/, { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain('pcu=');
    // Every 15 minutes, the median.
    await bars.getByTestId('pcu-bars-every').fill('15');
    await bars.getByTestId('pcu-bars-unit').selectOption('minute');
    await bars.getByTestId('pcu-bars-value').selectOption('median');
    await expect(flow.locator('.pcu-pen__stat')).toHaveText(/^(32|33) bars, median per 15 minutes/, { timeout: 30_000 });
    // Back to Automatic.
    await bars.getByTestId('pcu-bars-unit').selectOption('auto');
    await expect(flow.locator('.pcu-pen__stat')).toHaveText(/points/, { timeout: 30_000 });
});
