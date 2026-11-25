import { expect, openChart, sessionAs, test, toggleTag } from './helpers';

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
