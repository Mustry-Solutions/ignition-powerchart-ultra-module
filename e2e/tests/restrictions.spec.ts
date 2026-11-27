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
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' })).toContainText(/points?/);
});

test('the pen limit and range limit come from the configuration', async ({ page }) => {
    await openChart(page, '/restricted');
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Pressure"]').click();
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Temperature"]').click();
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Mode"]').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('at most 3 pens');
    // 7 days is the longest range: a quick range of 30 days is there, but off, and says why.
    await page.getByTestId('pcu-range').click();
    await expect(page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 7 days$/ })).not.toHaveAttribute('aria-disabled', 'true');
    const month = page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 30 days$/ });
    await expect(month).toHaveAttribute('aria-disabled', 'true');
    await expect(month).toHaveAttribute('title', 'Longer than this configuration allows (7 days)');
    await month.click({ force: true });
    await expect(page.getByTestId('pcu-tp-panel')).toBeVisible();
    // On the calendar, after a first day, days more than 7 days away are off.
    // (The 10th to the 16th of this month is 7 days; to the 18th, 9. No clock change falls in them.)
    const days = page.locator('[data-testid=pcu-calendar] [role=grid]').last().getByTestId('pcu-tp-day');
    await days.nth(9).click();
    await expect(days.nth(17)).toHaveClass(/pcu-tp__day--off/);
    await expect(days.nth(17)).toHaveAttribute('title', 'At most 7 days in one chart here');
    await expect(days.nth(15)).not.toHaveClass(/pcu-tp__day--off/);
    // And a longer range typed in is refused with the reason.
    await page.getByTestId('pcu-tp-mode').click();
    await page.getByTestId('pcu-tp-from').fill('now-30d');
    await page.getByTestId('pcu-tp-to').fill('now');
    await expect(page.getByTestId('pcu-tp-panel').getByRole('alert')).toContainText('At most 7 days');
    await expect(page.getByTestId('pcu-tp-apply')).toBeDisabled();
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
