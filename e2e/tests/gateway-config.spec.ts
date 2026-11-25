import { expect, gatewayLogin, test } from './helpers';

test('gateway page: list, create, edit, test, refuse a bad prefix, delete', async ({ page }) => {
    const name = `e2e-${Date.now().toString(36)}`;
    page.on('dialog', (d) => d.accept());
    await gatewayLogin(page);
    await page.goto('/app/powerchart-ultra');
    await expect(page.locator('[data-testid=pcu-config-row][data-name=default]')).toBeVisible();
    await expect(page.locator('[data-testid=pcu-config-row][data-name=restricted]')).toContainText('[default]PowerChartDemo/Line1');

    await page.getByText('Create configuration').click();
    await page.getByTestId('pcu-f-name').fill(name);
    await page.getByTestId('pcu-f-db').selectOption('powerchart');
    await page.getByTestId('pcu-f-prefix').fill('bad prefix;');
    await page.getByTestId('pcu-f-save').click();
    await expect(page.getByText(/Table prefix must start with a letter/)).toBeVisible();
    // The default configuration's table: refused, two configurations never share charts.
    await page.getByTestId('pcu-f-prefix').fill('pcu_');
    await page.getByTestId('pcu-f-save').click();
    await expect(page.getByText(/already stores its charts in database 'powerchart' with table prefix 'pcu_'/)).toBeVisible();
    await page.getByTestId('pcu-f-prefix').fill('e2e_');
    await page.getByTestId('pcu-f-roots').fill('[default]PowerChartDemo/Tank');
    await page.getByTestId('pcu-f-max-pens').fill('4');
    await page.getByTestId('pcu-f-journal').selectOption('Journal');
    await page.getByTestId('pcu-f-save').click();
    const row = page.locator(`[data-testid=pcu-config-row][data-name="${name}"]`);
    await expect(row).toContainText('e2e_chart');
    await expect(row).toContainText('4 pens');

    await row.getByTestId('pcu-test').click();
    await expect(row.getByTestId('pcu-test-result')).toContainText('Tables are in place');

    await row.getByTestId('pcu-edit').click();
    await page.getByTestId('pcu-f-max-pens').fill('6');
    await page.getByTestId('pcu-f-save-roles').fill('Engineer');
    await page.getByTestId('pcu-f-save').click();
    await expect(row).toContainText('6 pens');
    await expect(row).toContainText('save: Engineer');

    await row.getByTestId('pcu-delete-config').click();
    await expect(row).toHaveCount(0);
});
