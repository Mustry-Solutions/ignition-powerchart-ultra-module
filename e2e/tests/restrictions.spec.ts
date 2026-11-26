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
    // 7 days is the longest range: no quick range of 30 days or a year.
    await page.getByTestId('pcu-range').click();
    await expect(page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 7 days$/ })).toBeVisible();
    await expect(page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 30 days$/ })).toHaveCount(0);
    // And a longer range typed in is refused with the reason.
    await page.getByTestId('pcu-tp-from').fill('now-30d');
    await page.getByTestId('pcu-tp-apply').click();
    await expect(page.getByTestId('pcu-tp-panel').getByRole('alert')).toContainText('At most 7 days');
});

test('a configuration written from the browser is ignored', async ({ page }) => {
    await openChart(page, '/restricted');
    // What a tampered client could send: a write of the component's configuration prop.
    const wrote = await page.evaluate(() => {
        const client = (window as any).__client;
        const view = [...client.page.views.values()][0];
        const kids = (x: any): any[] => (x?.childComponents ? [...x.childComponents] : []);
        const find = (x: any): any => {
            if (!x) return null;
            if (String(x.def?.type ?? '').includes('powerchartultra')) return x;
            for (const k of kids(x)) {
                const f = find(k);
                if (f) return f;
            }
            return null;
        };
        const chart = find(view.root);
        if (!chart) return false;
        chart.props.write('configuration', 'default');
        return chart.props.read('configuration') === 'default';
    });
    expect(wrote).toBe(true);
    await page.waitForTimeout(1500);
    // The gateway still applies the restricted configuration: Tank is outside its root.
    await page.getByTestId('pcu-search').fill('level');
    await expect(page.getByText('No tags match')).toBeVisible();
    await page.getByTestId('pcu-search').fill('');
    await expect(page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line2"]')).toHaveCount(0);
});
