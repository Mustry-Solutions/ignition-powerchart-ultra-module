import { expect, openChart, test } from './helpers';

test.use({ locale: 'fr-FR' });

test('the chart uses Perspective terms for controls, leaving pen data and missing terms alone', async ({ page }) => {
    // Serve this session a short list without writing global translations to the test gateway.
    const terms = {
        '1 day earlier': 'Un jour plus tôt', Pens: 'Courbes', Plots: 'Tracés', 'One plot': 'Un tracé', 'Chart settings': 'Paramètres du graphique',
        'A plot per pen': 'Un tracé par courbe', '{0} plots': '{0} tracés', 'Line1/Flow': 'Should not replace a pen name'
    };
    await page.route('**/data/perspective/translations/*', (route) => {
        const locale = new URL(route.request().url()).pathname.split('/').pop()!;
        return locale.startsWith('fr') ? route.fulfill({ json: { locale, terms } }) : route.continue();
    });

    const chart = await openChart(page);
    await expect(chart.getByTestId('pcu-tab-pens')).toHaveText(/^Courbes \(\d+\)$/);
    await expect(chart.getByTestId('pcu-tab-charts')).toHaveText('Charts');
    await expect(chart.locator('.pcu-legend__label').filter({ hasText: 'Line1/Flow' }).first()).toBeVisible();
    const plots = chart.getByTestId('pcu-plots');
    await expect(plots).toHaveAccessibleName('Tracés: Un tracé');
    await plots.click();
    await expect(chart.getByTestId('pcu-plots-unit')).toHaveText('A plot per unit');
    await expect(chart.getByTestId('pcu-plots-pen')).toContainText('Un tracé par courbe');
    await chart.getByTestId('pcu-plots-pen').click();
    await expect(plots).toContainText(/\d+ tracés/);

    await chart.getByTestId('pcu-view').click();
    await chart.getByTestId('pcu-compare-day').click();
    await expect(chart.getByTestId('pcu-legend-compare')).toHaveText('Un jour plus tôt');

    await chart.getByTestId('pcu-view').click();
    await chart.getByTestId('pcu-settings-open').click();
    await expect(chart.getByTestId('pcu-settings')).toHaveAccessibleName('Paramètres du graphique');
    await expect(chart.getByTestId('pcu-settings-plots-pen')).toBeChecked();
});
