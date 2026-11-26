import { Page } from '@playwright/test';
import { expect, gatewayLogin, test } from './helpers';

const LIST = '/app/services/powerchart-ultra';

/** Picks an option in one of the platform's select inputs. */
async function pick(page: Page, testId: string, label: string) {
    await page.locator(`[data-testid=${testId}] [role=combobox]`).click();
    await page.getByRole('option', { name: label, exact: true }).click();
}

const field = (page: Page, testId: string) => page.locator(`[data-testid=${testId}] input, textarea[data-testid=${testId}]`).first();

test('gateway page: list, create and edit on their own URLs, test, refuse a bad prefix, delete', async ({ page }) => {
    const name = `e2e-${Date.now().toString(36)}`;
    // Its own tables each run (a run that failed halfway leaves its configuration behind).
    const prefix = `e2e${Date.now().toString(36).slice(-6)}_`;
    await gatewayLogin(page);
    await page.goto(LIST);
    await expect(page.locator('[data-testid=pcu-config-row][data-name=default]')).toBeVisible();
    await expect(page.locator('[data-testid=pcu-config-row][data-name=restricted]')).toContainText('[default]PowerChartDemo/Line1');
    await expect(page.locator('[data-testid=pcu-config-row][data-name=timescale]')).toContainText('Timescale');

    // Create: its own page, with the fields in sections.
    await page.getByTestId('pcu-create').click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/create$`));
    // An empty form shows no errors before anything is typed.
    await expect(page.locator('[data-field=name] [role=alert]')).toHaveCount(0);
    await field(page, 'pcu-f-name').fill(name);
    await field(page, 'pcu-f-description').fill('Made by the e2e test');
    await pick(page, 'pcu-f-db', 'powerchart');
    await field(page, 'pcu-f-prefix').fill('bad prefix;');
    await expect(page.locator('[data-field=tablePrefix] [role=alert]')).toContainText('Letters, digits and underscores');
    // Save with a mistake marked stays on the form.
    await page.getByTestId('pcu-f-save').click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/create$`));
    // The default configuration's table: refused, two configurations never share charts.
    await field(page, 'pcu-f-prefix').fill('pcu_');
    await expect(page.locator('[data-field=tablePrefix] [role=alert]')).toContainText("is used by configuration 'default'");
    await page.getByTestId('pcu-f-save').click();
    await expect(page.getByTestId('pcu-footer-error')).toContainText('correct the marked fields');
    await field(page, 'pcu-f-prefix').fill(prefix);
    await field(page, 'pcu-f-roots').fill('[default]PowerChartDemo/Tank');
    await field(page, 'pcu-f-max-pens').fill('4');
    await pick(page, 'pcu-f-journal', 'Journal');
    await page.getByTestId('pcu-f-save').click();
    await expect(page).toHaveURL(new RegExp(`${LIST}$`));
    const row = page.locator(`[data-testid=pcu-config-row][data-name="${name}"]`);
    await expect(row).toContainText(`Tables ${prefix}*`);
    await expect(row).toContainText('Made by the e2e test');
    await expect(row).toContainText('[default]PowerChartDemo/Tank');

    await row.getByTestId('pcu-row-menu').click();
    await row.getByTestId('pcu-test').click();
    await expect(page.getByText(/Tables are in place/).first()).toBeVisible();

    // Edit: a link to its own URL; Back returns to the list.
    await row.getByTestId('pcu-config-link').click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/edit/${name}$`));
    await expect(field(page, 'pcu-f-max-pens')).toHaveValue('4');
    await expect(page.getByTestId('pcu-f-save')).toBeDisabled();
    await field(page, 'pcu-f-max-pens').fill('6');
    await field(page, 'pcu-f-save-roles').fill('Engineer');
    await page.getByTestId('pcu-f-save').click();
    await expect(page).toHaveURL(new RegExp(`${LIST}$`));
    await expect(row).toContainText('Save: Engineer');
    await page.goto(`${LIST}/edit/${name}`);
    await expect(field(page, 'pcu-f-max-pens')).toHaveValue('6');
    // Unsaved changes: the breadcrumb asks first, with Keep Editing focused; Escape keeps editing.
    await field(page, 'pcu-f-max-pens').fill('7');
    await page.getByTestId('pcu-back-to-list').click();
    await expect(page.getByTestId('pcu-keep-editing')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('pcu-confirm-leave')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${LIST}/edit/${name}$`));
    // The browser's Back asks too, and keeps the edit.
    await page.goBack();
    await expect(page.getByTestId('pcu-confirm-leave')).toBeVisible();
    await page.getByTestId('pcu-keep-editing').click();
    await expect(page).toHaveURL(new RegExp(`${LIST}/edit/${name}$`));
    await expect(field(page, 'pcu-f-max-pens')).toHaveValue('7');
    await field(page, 'pcu-f-max-pens').fill('6');
    await page.getByTestId('pcu-back-to-list').click();
    await expect(page).toHaveURL(new RegExp(`${LIST}$`));

    // A configuration that does not exist says so.
    await page.goto(`${LIST}/edit/no-such-${name}`);
    await expect(page.getByText(`There is no configuration named 'no-such-${name}'.`)).toBeVisible();

    await page.goto(LIST);
    await row.getByTestId('pcu-row-menu').click();
    await row.getByTestId('pcu-delete-config').click();
    await page.getByTestId('pcu-confirm-delete').click();
    await expect(row).toHaveCount(0);
});
