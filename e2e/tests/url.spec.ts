import { encodeStateForTest } from './state';
import { expect, openChart, SESSION, sessionAs, test, toggleTag } from './helpers';

test('an unsaved chart travels as a link', async ({ page, browser }) => {
    await openChart(page);
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await page.getByTestId('pcu-preset-1d').click();
    await page.getByTestId('pcu-stack').click();
    await expect.poll(() => page.url()).toMatch(/#pcu=1\./);
    // Let the debounced URL write settle on the last change.
    await page.waitForTimeout(800);
    const link = page.url();
    const other = await sessionAs(browser, null, '/trends');
    await other.page.goto(link);
    await expect(other.page.getByTestId('pcu-legend')).toContainText('Buffer tank level');
    await expect(other.page.getByTestId('pcu-preset-1d')).toHaveAttribute('aria-pressed', 'true');
    await expect(other.page.getByTestId('pcu-stack')).toHaveAttribute('aria-pressed', 'true');
    await other.context.close();
});

test('a damaged link says so instead of guessing', async ({ page }) => {
    await page.goto('/data/perspective/client/powerchart/trends#pcu=1.notbase64!!');
    await expect(page.getByTestId('pcu-notice')).toContainText('could not be read');
});

test('after New on a missing chart, a pasted link opens as an unsaved chart', async ({ page }) => {
    await openChart(page, '/trends/doesNotExist1234');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
    await page.getByTestId('pcu-new').click();
    await expect(page).toHaveURL(/\/trends(#.*)?$/);
    const state = encodeStateForTest(['[default]PowerChartDemo/Tank/Level']);
    await page.goto(`${SESSION}/trends#pcu=${state}`);
    await expect(page.getByTestId('pcu-legend')).toContainText(/Buffer tank level|Level/);
    await expect(page).toHaveURL(/#pcu=/);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
});

test('browser Back after New shows the chart of the address again', async ({ page }) => {
    await openChart(page, '/trends/doesNotExist1234');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
    await page.getByTestId('pcu-new').click();
    await expect(page).toHaveURL(/\/trends(#.*)?$/);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/trends\/doesNotExist1234/);
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
});
