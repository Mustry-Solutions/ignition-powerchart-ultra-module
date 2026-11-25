import { encodeStateForTest } from './state';
import { expect, openChart, openTab, test } from './helpers';

test('the browser starts at the configured root', async ({ page }) => {
    await openChart(page, '/restricted');
    await expect(page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]')).toBeVisible();
    await expect(page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line2"]')).toHaveCount(0);
    await page.getByTestId('pcu-search').fill('level');
    await expect(page.getByText('No tags match')).toBeVisible();
});

test('a typed path outside the root is refused by the gateway', async ({ page }) => {
    const state = encodeStateForTest(['[default]PowerChartDemo/Line1/Flow', '[default]PowerChartDemo/Tank/Level']);
    await openChart(page, `/restricted#pcu=${state}`);
    await openTab(page, 'pens');
    const tank = page.getByTestId('pcu-pen').filter({ hasText: 'Tank/Level' });
    await expect(tank).toContainText('outside the tags this chart may use');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' })).toContainText(/point\(s\)/);
});

test('the pen limit and range limit come from the configuration', async ({ page }) => {
    await openChart(page, '/restricted');
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Pressure"]').click();
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Temperature"]').click();
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Mode"]').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('at most 3 pens');
    // 7 days is the longest range: no 30d or 1y preset.
    await expect(page.getByTestId('pcu-preset-7d')).toBeVisible();
    await expect(page.getByTestId('pcu-preset-30d')).toHaveCount(0);
});
