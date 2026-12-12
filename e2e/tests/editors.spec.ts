import { Page } from '@playwright/test';
import { expect, openChart, openTab, test, toggleTag } from './helpers';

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

    test('typed axis ends apply on a keyboard step or Escape, and an invalid scale says why', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'pens');
        const edit = row(page, 'Line1/Flow').getByTestId('pcu-pen-edit');
        await edit.click();
        const editor = page.getByTestId('pcu-pen-editor');
        const min = editor.getByTestId('pcu-pen-scale-min');
        const max = editor.getByTestId('pcu-pen-scale-max');
        await min.fill('0');
        await max.fill('150');
        await max.press('Alt+ArrowDown');
        await expect(editor.getByTestId('pcu-pen-editor-name')).toContainText('Line1/Pressure');
        await page.keyboard.press('Alt+ArrowUp');
        await expect(min).toHaveValue('0');
        await expect(max).toHaveValue('150');
        await max.fill('160');
        await max.press('Escape');
        await edit.click();
        await expect(max).toHaveValue('160');
        await min.fill('200');
        await min.press('Escape');
        await expect(editor).toHaveCount(0);
        await expect(page.getByTestId('pcu-toast')).toContainText('Min must be below Max.');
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
        await openTab(page, 'pens');
        await page.getByTestId('pcu-add-menu').click();
        await page.getByTestId('pcu-add-calc').click();
        const derived = page.getByTestId('pcu-derived-editor');
        await derived.getByTestId('pcu-derived-name').fill('Derivative');
        await derived.getByTestId('pcu-derived-start-1').click();
        await page.getByTestId('pcu-dialog-ok').click();
        await row(page, 'Derivative').getByTestId('pcu-pen-edit').click();
        const editor = page.getByTestId('pcu-pen-editor');
        // (The expression with its inputs by their reference names.)
        await expect(editor.getByTestId('pcu-pen-editor-expr')).toHaveText('delta(Flow)');
        await editor.getByTestId('pcu-pen-editor-expression').click();
        await expect(derived).toContainText('Calculated pen');
        await expect(derived.getByTestId('pcu-derived-expr')).toHaveValue('delta({Flow})');
        await derived.getByTestId('pcu-derived-expr').fill('{Flow} * 2');
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(derived).toHaveCount(0);
        await expect(editor.getByTestId('pcu-pen-editor-expr')).toHaveText('Flow * 2');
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

    test('the legend has no pencils (its room is the labels\'), and the settings open over everything', async ({ page }) => {
        await openChart(page);
        await expect(page.getByTestId('pcu-legend-item').first()).toBeVisible();
        await expect(page.getByTestId('pcu-legend-edit')).toHaveCount(0);
        // A pen's settings from the Pens tab, back to the chart: nothing stays brought forward.
        await openTab(page, 'pens');
        await row(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        await expect(page.getByTestId('pcu-pen-editor')).toHaveAttribute('data-placement', 'takeover');
        await page.getByTestId('pcu-sheet-back').click();
        await expect(page.getByTestId('pcu-pen-editor')).toHaveCount(0);
        // Chart settings too, from the View menu.
        await page.getByTestId('pcu-view').click();
        await page.getByTestId('pcu-settings-open').click();
        await expect(page.getByTestId('pcu-settings')).toHaveAttribute('data-placement', 'takeover');
        await page.getByTestId('pcu-sheet-back').click();
        await expect(page.getByTestId('pcu-settings')).toHaveCount(0);
    });
});

test.describe('the pen brought forward', () => {
    test('only while its settings are open or the mouse points at it in the legend', async ({ page }) => {
        await openChart(page);
        const plot = page.getByTestId('pcu-plot');
        const idOf = async (name: string) => (await page.getByTestId('pcu-legend-item').filter({ hasText: name }).getAttribute('data-id'))!;
        const pressure = await idOf('Line1/Pressure');
        await openTab(page, 'pens');
        await row(page, 'Line1/Pressure').getByTestId('pcu-pen-edit').click();
        await expect(plot).toHaveAttribute('data-emphasis', pressure);
        // Chart settings in its place: no pen is brought forward any more, nor after it closes.
        await page.getByTestId('pcu-pen-editor-done').click();
        await expect(plot).not.toHaveAttribute('data-emphasis');
        await row(page, 'Line1/Pressure').getByTestId('pcu-pen-edit').click();
        await expect(plot).toHaveAttribute('data-emphasis', pressure);
        await page.getByTestId('pcu-pen-editor-done').click();
        await page.getByTestId('pcu-view').click();
        await page.getByTestId('pcu-settings-open').click();
        await expect(page.getByTestId('pcu-settings')).toBeVisible();
        await expect(plot).not.toHaveAttribute('data-emphasis');
        await page.getByTestId('pcu-settings-done').click();
        await expect(plot).not.toHaveAttribute('data-emphasis');
        // The mouse on a legend item brings its pen forward; on the plot, no more.
        await page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow' }).hover();
        await expect(plot).toHaveAttribute('data-emphasis', await idOf('Line1/Flow'));
        const box = (await plot.boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4);
        await expect(plot).not.toHaveAttribute('data-emphasis');
    });
});

test.describe('at 760 px wide', () => {
    test.use({ viewport: { width: 760, height: 900 } });

    test('the side panel starts closed, and an open editor leaves the toolbar as it was', async ({ page }) => {
        await openChart(page);
        await expect(page.getByTestId('pcu-tab-tags')).toBeHidden();
        const toolbar = page.locator('.pcu-toolbar');
        await expect(toolbar).not.toHaveClass(/pcu-toolbar--narrow/);
        await openTab(page, 'pens');
        await row(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        await expect(page.getByTestId('pcu-pen-editor')).toBeVisible();
        await expect(toolbar).not.toHaveClass(/pcu-toolbar--narrow/);
        await expect(page.getByTestId('pcu-view')).toContainText('View');
    });

    test('an editor goes under the chart, which keeps its width, plots and axes while it is open', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
        await expect(page.getByTestId('pcu-legend-item')).toHaveCount(3);
        await page.getByTestId('pcu-panel-toggle').click();
        const plots = page.getByTestId('pcu-plots');
        // Three units on one plot, side by side.
        await expect(plots).toHaveText(/^Plots/);
        const before = (await page.getByTestId('pcu-plot').boundingBox())!;
        await openTab(page, 'pens');
        await row(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        const editor = page.getByTestId('pcu-pen-editor');
        await expect(editor).toHaveAttribute('data-placement', 'below');
        // The chart keeps its width and plots above the editor: the edited pen's axis at the left,
        // the start of the time axis and the legend all in view, nothing of it covered.
        await expect(plots).toHaveText(/^Plots/);
        const area = (await page.locator('.pcu-plot-area').boundingBox())!;
        const sheet = (await editor.boundingBox())!;
        expect(area.y + area.height).toBeLessThanOrEqual(sheet.y + 1);
        expect(Math.abs(area.x - before.x)).toBeLessThan(2);
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        expect(Math.abs(plot.width - before.width)).toBeLessThan(2);
        await expect(page.getByTestId('pcu-legend')).toBeInViewport();
        await page.getByTestId('pcu-pen-editor-done').click();
        await expect(plots).toHaveText(/^Plots/);
    });

    test('the side panel goes under the chart, whose time axis and legend stay in view', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'tags');
        const panel = (await page.locator('aside.pcu-panel').boundingBox())!;
        const legend = (await page.getByTestId('pcu-legend').boundingBox())!;
        const area = (await page.locator('.pcu-plot-area').boundingBox())!;
        expect(legend.y + legend.height).toBeLessThanOrEqual(panel.y + 1);
        expect(area.y + area.height).toBeLessThanOrEqual(panel.y + 1);
    });

    test('the toolbar keeps its two rows with a fixed range and a comparison', async ({ page }) => {
        await openChart(page);
        const toolbar = page.locator('.pcu-toolbar');
        const before = (await toolbar.boundingBox())!.height;
        await page.getByTestId('pcu-live').click();
        await expect(page.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
        await page.getByTestId('pcu-view').click();
        await page.getByTestId('pcu-compare-week').click();
        await expect(page.getByTestId('pcu-compare-chip')).toBeVisible();
        expect((await toolbar.boundingBox())!.height).toBe(before);
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        expect(plot.y).toBeGreaterThan(before);
    });
});
