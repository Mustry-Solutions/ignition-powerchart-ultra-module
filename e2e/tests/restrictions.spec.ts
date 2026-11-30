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

test('a path with a wildcard in it is refused by the gateway, also inside the browse roots', async ({ page }) => {
    // (No tag name holds *, ? or %; the alarm journal would read the path as a pattern.)
    const state = encodeStateForTest(['[default]PowerChartDemo/*', '[default]PowerChartDemo/Line1/Flow']);
    await openChart(page, `/trends#pcu=${state}`);
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'PowerChartDemo/*' }))
        .toContainText('outside the tags this chart may use');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' })).toContainText(/points?/);
});

test('a link with more pens than the configuration allows opens with the first ones and says so', async ({ page }) => {
    const paths = ['Flow', 'Pressure', 'Temperature', 'Mode', 'PumpRunning'].map((x) => `[default]PowerChartDemo/Line1/${x}`);
    await openChart(page, `/restricted#pcu=${encodeStateForTest(paths)}`);
    await expect(page.getByTestId('pcu-notice')).toContainText('This link has 5 pens and a chart here has at most 3: the first 3 are shown.');
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen')).toHaveCount(3);
    // (Read, not refused whole.)
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' })).toContainText(/points?/);
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Temperature' })).toContainText(/points?/);
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Mode' })).toHaveCount(0);
});

test('a link longer than the maximum range opens with its last days, says so, and keeps that span live', async ({ page }) => {
    // A live month with no expression, on a configuration of at most 7 days.
    const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: '[default]PowerChartDemo/Line1/Flow' }], live: true,
        span: 30 * 24 * 3600_000 };
    await openChart(page, `/restricted#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
    await expect(page.getByTestId('pcu-notice')).toContainText('This link covers 30 days and a chart here shows at most 7 days: it shows the last 7 days.');
    await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-span', String(7 * 24 * 3600_000));
    await expect(page.getByTestId('pcu-range-label')).toHaveText('Last 7 days');
    // (The clock moving it on keeps the 7 days.)
    await page.waitForTimeout(6000);
    await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-span', String(7 * 24 * 3600_000));
    await openTab(page, 'pens');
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
