import { Page } from '@playwright/test';
import { expect, openChart, openTab, test } from './helpers';

// The editors: a pen's settings, chart settings, a calculated pen and comparisons. On a desktop a
// sheet in the side panel's place beside the chart, which shows each change at once; on a phone
// the whole component, with a back button to the chart.

/** The pen's row in the Pens tab. */
const row = (page: Page, name: string) => page.getByTestId('pcu-pen').filter({ hasText: name });

/** Whether the focus is inside the element with this test id. */
const focusIn = (page: Page, testId: string) =>
    page.evaluate((id) => !!document.activeElement?.closest(`[data-testid="${id}"]`), testId);

test.describe('a pen\'s settings', () => {
    test('beside the chart, applied at once, stepping to the next and previous pen', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'pens');
        await row(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        const editor = page.getByTestId('pcu-pen-editor');
        await expect(editor).toBeVisible();
        // In the side panel's place: the chart keeps its room and stays in view.
        await expect(editor).toHaveAttribute('data-placement', 'dock');
        await expect(page.locator('aside.pcu-panel')).toBeHidden();
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        const sheet = (await editor.boundingBox())!;
        expect(plot.x).toBeGreaterThanOrEqual(sheet.x + sheet.width - 1);
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Line1/Flow');
        await expect(editor.getByTestId('pcu-sheet-count')).toHaveText('1 of 2');
        await expect(editor.getByTestId('pcu-sheet-prev')).toBeDisabled();
        // The focus starts in the first field.
        expect(await focusIn(page, 'pcu-pen-editor')).toBe(true);

        // A change shows on the chart while the editor is open.
        await editor.getByTestId('pcu-pen-editor-name-input').fill('Main flow');
        await expect(page.getByTestId('pcu-legend-item').first()).toContainText('Main flow');
        // The pen being edited is marked in the legend.
        await expect(page.locator('.pcu-legend__cell--editing')).toContainText('Main flow');

        // Next with the button, back with Alt+Up, on again with Alt+Down.
        await editor.getByTestId('pcu-sheet-next').click();
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Line1/Pressure');
        await expect(editor.getByTestId('pcu-sheet-count')).toHaveText('2 of 2');
        await expect(editor.getByTestId('pcu-sheet-next')).toBeDisabled();
        // (The focus left the disabled Next for Previous, so keys still reach the editor.)
        expect(await focusIn(page, 'pcu-pen-editor')).toBe(true);
        await page.keyboard.press('Alt+ArrowUp');
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Main flow');
        await page.keyboard.press('Alt+ArrowDown');
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Line1/Pressure');

        // Escape closes; the focus goes to the row of the pen last edited.
        await page.keyboard.press('Escape');
        await expect(editor).toHaveCount(0);
        await expect(page.locator('aside.pcu-panel')).toBeVisible();
        await expect(row(page, 'Line1/Pressure').getByTestId('pcu-pen-edit')).toBeFocused();
    });

    test('the focus stays in the editor, and the toolbar waits', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'pens');
        await row(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        const editor = page.getByTestId('pcu-pen-editor');
        await expect(editor).toBeVisible();
        for (let i = 0; i < 25; i++) {
            await page.keyboard.press('Tab');
            expect(await focusIn(page, 'pcu-pen-editor')).toBe(true);
        }
        for (let i = 0; i < 5; i++) {
            await page.keyboard.press('Shift+Tab');
            expect(await focusIn(page, 'pcu-pen-editor')).toBe(true);
        }
        // A click on the legend or the plot does not take the focus out either.
        await page.getByTestId('pcu-legend-item').last().click();
        expect(await focusIn(page, 'pcu-pen-editor')).toBe(true);
        await expect(page.locator('.pcu-toolbar-slot[inert]')).toHaveCount(1);
        await editor.getByTestId('pcu-pen-editor-done').click();
        await expect(page.locator('.pcu-toolbar-slot[inert]')).toHaveCount(0);
    });

    test('from the legend\'s pencil, and back to it', async ({ page }) => {
        await openChart(page);
        const item = page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Pressure' });
        await item.hover();
        const pencil = page.locator('[data-testid=pcu-legend-edit]').nth(1);
        await expect(pencil).toBeVisible();
        await pencil.click();
        const editor = page.getByTestId('pcu-pen-editor');
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Line1/Pressure');
        await editor.getByTestId('pcu-pen-show-as').selectOption('area');
        await editor.getByTestId('pcu-pen-editor-done').click();
        await expect(editor).toHaveCount(0);
        await expect(pencil).toBeFocused();
        // Also by keyboard: Tab from the legend's focused item reaches its pencil.
        await page.getByTestId('pcu-legend-item').first().focus();
        await page.keyboard.press('Tab');
        await expect(page.locator('[data-testid=pcu-legend-edit]').first()).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Line1/Flow');
        await page.keyboard.press('Escape');
        await expect(page.locator('[data-testid=pcu-legend-edit]').first()).toBeFocused();
    });

    test('a calculated pen\'s expression opens from its settings, and closes back to them', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'tags');
        await page.getByTestId('pcu-add-calc').click();
        await page.getByTestId('pcu-calc-preset-0').click();
        await page.getByTestId('pcu-dialog-ok').click();
        await row(page, 'Derivative').getByTestId('pcu-pen-edit').click();
        const editor = page.getByTestId('pcu-pen-editor');
        // (Its pens by name; the stored expression has their ids.)
        await expect(editor.getByTestId('pcu-pen-editor-expr')).toHaveText(/^derivative\(\{.*outlet flow\}\)$/);
        await editor.getByTestId('pcu-pen-editor-expression').click();
        const calc = page.getByTestId('pcu-calc-dialog');
        await expect(calc).toContainText('Calculated pen');
        await expect(calc.getByTestId('pcu-calc-expr')).toHaveValue(/^derivative\(\{#?p1\}\)$/);
        await calc.getByTestId('pcu-calc-expr').fill('scale({p1}, 2)');
        await calc.getByTestId('pcu-dialog-ok').click();
        await expect(calc).toHaveCount(0);
        await expect(editor.getByTestId('pcu-pen-editor-expr')).toHaveText(/^scale\(\{.*outlet flow\}, 2\)$/);
        await page.keyboard.press('Escape');
        await expect(row(page, 'Derivative').getByTestId('pcu-pen-edit')).toBeFocused();
    });
});

test.describe('chart settings', () => {
    test('plots, markers and what is shown in one place, comparisons one step further', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-view').click();
        await page.getByTestId('pcu-settings-open').click();
        const settings = page.getByTestId('pcu-settings');
        await expect(settings).toBeVisible();
        await settings.getByTestId('pcu-settings-plots-pen').check();
        await expect(page.getByTestId('pcu-plots')).toContainText('2 plots');
        await settings.getByTestId('pcu-settings-band').uncheck();
        await settings.getByTestId('pcu-settings-markers-on').check();
        await settings.getByTestId('pcu-settings-compare-day').check();
        await expect(page.getByTestId('pcu-compare-chip')).toHaveText('vs 1 day');
        // Other times: the comparison editor, which closes back to the settings.
        await settings.getByTestId('pcu-settings-other').click();
        await expect(page.getByTestId('pcu-compare-dialog')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-compare-dialog')).toHaveCount(0);
        await expect(settings).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(settings).toHaveCount(0);
        await expect(page.getByTestId('pcu-view')).toBeFocused();
        // Kept by the chart: the View menu says the same.
        await page.getByTestId('pcu-view').click();
        await expect(page.getByRole('menuitemcheckbox', { name: 'Min/max band' })).toHaveAttribute('aria-checked', 'false');
        await expect(page.getByRole('menuitemradio', { name: 'Always markers' })).toHaveAttribute('aria-checked', 'true');
    });
});

test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('the editor takes the whole component, with a back button to the chart', async ({ page }) => {
        const root = await openChart(page);
        await openTab(page, 'pens');
        await row(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        const editor = page.getByTestId('pcu-pen-editor');
        await expect(editor).toHaveAttribute('data-placement', 'takeover');
        const r = (await root.boundingBox())!;
        const e = (await editor.boundingBox())!;
        expect(Math.abs(e.x - r.x)).toBeLessThan(2);
        expect(Math.abs(e.y - r.y)).toBeLessThan(2);
        expect(Math.abs(e.width - r.width)).toBeLessThan(2);
        expect(Math.abs(e.height - r.height)).toBeLessThan(2);
        await expect(editor.getByTestId('pcu-sheet-close')).toHaveCount(0);
        await editor.getByTestId('pcu-sheet-next').click();
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Line1/Pressure');
        await editor.getByTestId('pcu-sheet-back').click();
        await expect(editor).toHaveCount(0);
        await expect(page.getByTestId('pcu-plot')).toBeVisible();
        await expect(row(page, 'Line1/Pressure').getByTestId('pcu-pen-edit')).toBeFocused();
    });

    test('the legend\'s pencil shows on every item, and the settings open over everything', async ({ page }) => {
        await openChart(page);
        const pencils = page.getByTestId('pcu-legend-edit');
        await expect(pencils.first()).toBeVisible();
        await pencils.first().click();
        await expect(page.getByTestId('pcu-pen-editor')).toHaveAttribute('data-placement', 'takeover');
        await page.getByTestId('pcu-sheet-back').click();
        await expect(page.getByTestId('pcu-pen-editor')).toHaveCount(0);
        await expect(pencils.first()).toBeFocused();
        // Chart settings too, from the View menu.
        await page.getByTestId('pcu-view').click();
        await page.getByTestId('pcu-settings-open').click();
        await expect(page.getByTestId('pcu-settings')).toHaveAttribute('data-placement', 'takeover');
        await page.getByTestId('pcu-sheet-back').click();
        await expect(page.getByTestId('pcu-settings')).toHaveCount(0);
    });
});
