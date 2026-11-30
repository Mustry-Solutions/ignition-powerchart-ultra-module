import { expect, openChart, openTab, preset, test } from './helpers';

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
