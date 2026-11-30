import { encodeStateForTest } from './state';
import { SESSION, chartAction, expect, openChart, plots, preset, sessionAs, test, toggleTag } from './helpers';

test('an unsaved chart travels as a link', async ({ page, browser }) => {
    await openChart(page);
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await preset(page, '1d');
    await plots(page, 'unit');
    await expect.poll(() => page.url()).toMatch(/#pcu=1\./);
    // Let the debounced URL write settle on the last change.
    await page.waitForTimeout(800);
    const link = page.url();
    const other = await sessionAs(browser, null, '/trends');
    await other.page.goto(link);
    await expect(other.page.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(other.page.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    await expect(other.page.getByTestId('pcu-plots')).toContainText('3 plots');
    await other.context.close();
});

test('an unsaved chart without pens keeps its range in the address and in a copied link', async ({ browser }) => {
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    await openChart(page);
    await preset(page, '1d');
    // The view's own pens removed: the range picked is still more than the view's empty chart.
    await toggleTag(page, '[default]PowerChartDemo/Line1/Flow');
    await toggleTag(page, '[default]PowerChartDemo/Line1/Pressure');
    await expect(page.getByTestId('pcu-legend')).toHaveCount(0);
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/#pcu=1\./);
    await page.getByTestId('pcu-chart-menu').click();
    await page.getByTestId('pcu-copy-link').click();
    await expect(page.getByTestId('pcu-toast').first()).toContainText('Link copied');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(link).hash).toMatch(/^#pcu=1\./);
    const other = await sessionAs(browser, null, '/trends');
    await other.page.goto(link);
    await expect(other.page.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    await other.context.close();
    await context.close();
});

test('a damaged link says so instead of guessing', async ({ page }) => {
    await page.goto('/data/perspective/client/powerchart/trends#pcu=1.notbase64!!');
    await expect(page.getByTestId('pcu-notice')).toContainText('could not be read');
});

test('after New on a missing chart, a pasted link opens as an unsaved chart', async ({ page }) => {
    await openChart(page, '/trends/doesNotExist1234');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
    await chartAction(page, 'pcu-new');
    await expect(page).toHaveURL(/\/trends(#.*)?$/);
    const state = encodeStateForTest(['[default]PowerChartDemo/Tank/Level']);
    await page.goto(`${SESSION}/trends#pcu=${state}`);
    await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(page).toHaveURL(/#pcu=/);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
});

test('browser Back after New shows the chart of the address again', async ({ page }) => {
    await openChart(page, '/trends/doesNotExist1234');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
    await chartAction(page, 'pcu-new');
    await expect(page).toHaveURL(/\/trends(#.*)?$/);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/trends\/doesNotExist1234/);
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
});

test('a link whose tag path has stray spaces gets the tag\'s unit, and the address holds the path as the gateway reads it', async ({ page }) => {
    await openChart(page, `/trends#pcu=${encodeStateForTest([' [default] PowerChartDemo/Line1/Flow '])}`);
    const legend = page.getByTestId('pcu-legend');
    await expect(legend).toContainText('m³/h', { timeout: 30_000 });
    await page.waitForTimeout(800);
    const m = /[#&]pcu=1\.([^&]*)/.exec(new URL(page.url()).hash);
    const state = m ? JSON.parse(Buffer.from(m[1], 'base64url').toString()) : null;
    expect(state?.pens?.map((p: { path: string }) => p.path)).toEqual(['[default]PowerChartDemo/Line1/Flow']);
});
