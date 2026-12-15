import { Locator, Page } from '@playwright/test';
import { expect, openChart, openTab, test, toggleTag } from './helpers';

/** The pens the link keeps, by path: colour, line, width and axis as the link writes them. */
const pensInLink = (page: Page) => page.evaluate(() => {
    const m = /pcu=1\.([A-Za-z0-9_-]+)/.exec(location.hash);
    if (!m) return {};
    const json = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
    const pens = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0)))).pens as
        Array<{ path?: string; color: string; line?: string; width?: number; axis?: string }>;
    return Object.fromEntries(pens.map((p) => [p.path?.split('/').slice(-2).join('/') ?? '', {
        color: p.color, line: p.line ?? 'linear', width: p.width ?? 2, axis: p.axis ?? 'auto' }]));
});

const pen = (page: Page, text: string): Locator => page.getByTestId('pcu-pen').filter({ hasText: text });

/** Waits until the address has stopped changing: the chart writes a change to it a moment later. */
async function settle(page: Page): Promise<void> {
    await expect.poll(async () => {
        const before = await page.evaluate(() => location.hash);
        await page.waitForTimeout(600);
        return before === await page.evaluate(() => location.hash);
    }).toBe(true);
}

/** The pens the link keeps once the address has stopped changing. */
async function settledPens(page: Page) {
    await settle(page);
    return pensInLink(page);
}

/** Reloads once the address has stopped changing, and waits for the chart. */
async function reloadSettled(page: Page): Promise<void> {
    await settle(page);
    await page.reload();
    await expect(page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
}

/** The Show as of one pen, from its own settings, closed again. */
async function showAs(page: Page, text: string): Promise<string> {
    await openTab(page, 'pens');
    await pen(page, text).getByTestId('pcu-pen-edit').click();
    const select = page.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-show-as');
    await expect(select).toBeVisible();
    const value = await select.inputValue();
    await page.getByTestId('pcu-pen-editor-done').click();
    await expect(page.getByTestId('pcu-pen-editor')).toHaveCount(0);
    return value;
}

test.describe('editing several pens at once', () => {
    test('Ctrl-click three pens, Step line for all: the rest stays per pen, also once the link opens again', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
        await toggleTag(page, '[default]PowerChartDemo/Line1/Mode');
        await openTab(page, 'pens');
        // One pen with a width of its own, which the multi-edit must leave alone.
        await pen(page, 'Line1/Pressure').getByTestId('pcu-pen-edit').click();
        await page.getByTestId('pcu-pen-editor').getByTestId('pcu-pen-width').selectOption('3');
        await page.getByTestId('pcu-pen-editor-done').click();
        const before = await settledPens(page);

        for (const name of ['Line1/Flow', 'Line1/Pressure', 'Tank/Level']) {
            await pen(page, name).getByTestId('pcu-pen-edit').click({ modifiers: ['ControlOrMeta'] });
        }
        await expect(page.getByTestId('pcu-pen-editor')).toHaveCount(0);
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('3 selected');
        await expect(page.locator('[data-testid=pcu-pen][data-picked]')).toHaveCount(3);
        await page.getByTestId('pcu-pens-edit').click();

        const editor = page.getByTestId('pcu-pens-editor');
        await expect(editor).toContainText('Editing 3 pens');
        await expect(editor.getByTestId('pcu-pens-editor-pen')).toHaveCount(3);
        // Three colours and two widths: Mixed. All three are lines: Line.
        await expect(editor.getByTestId('pcu-multi-mixed-color')).toBeVisible();
        await expect(editor.getByTestId('pcu-pens-width')).toHaveValue('');
        await expect(editor.getByTestId('pcu-pens-show-as')).toHaveValue('line');
        // The legend marks the three pens edited.
        await expect(page.locator('.pcu-legend__cell--editing')).toHaveCount(3);
        await editor.getByTestId('pcu-pens-show-as').selectOption('step');
        await expect(editor.getByTestId('pcu-pens-show-as')).toHaveValue('step');
        await editor.getByTestId('pcu-pens-editor-done').click();

        const after = await settledPens(page);
        for (const name of ['Line1/Flow', 'Line1/Pressure', 'Tank/Level']) {
            expect(after[name], name).toEqual({ ...before[name], line: 'step' });
        }
        // The lane that was not picked is as it was.
        expect(after['Line1/Mode']).toEqual(before['Line1/Mode']);

        await reloadSettled(page);
        expect(await pensInLink(page)).toEqual(after);
        for (const name of ['Line1/Flow', 'Line1/Pressure', 'Tank/Level']) expect(await showAs(page, name), name).toBe('step');
        expect(await showAs(page, 'Line1/Mode')).toBe('lane');
    });

    test('Shift-click picks a range; a state lane keeps its own; Escape and a click beside the pens put them back', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Line1/Mode');
        await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
        await openTab(page, 'pens');
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click({ modifiers: ['ControlOrMeta'] });
        await pen(page, 'Tank/Level').getByTestId('pcu-pen-edit').click({ modifiers: ['Shift'] });
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('4 selected');
        await page.getByTestId('pcu-pens-edit').click();
        const editor = page.getByTestId('pcu-pens-editor');
        await expect(editor).toContainText('Editing 4 pens');
        await expect(editor.getByTestId('pcu-pens-editor-lanes')).toBeVisible();
        await editor.getByTestId('pcu-pens-axis').selectOption('right');
        await editor.getByTestId('pcu-pens-editor-done').click();
        const pens = await settledPens(page);
        expect([pens['Line1/Flow'].axis, pens['Line1/Pressure'].axis, pens['Tank/Level'].axis]).toEqual(['right', 'right', 'right']);
        expect(pens['Line1/Mode'].axis).toBe('auto');

        // Still picked after Done; Escape puts them back.
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('4 selected');
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').focus();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-pickbar')).toHaveCount(0);
        // A click beside the pens does too.
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click({ modifiers: ['ControlOrMeta'] });
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('1 selected');
        await expect(page.getByTestId('pcu-pens-edit')).toBeDisabled();
        const body = (await page.locator('.pcu-panel__body').boundingBox())!;
        await page.mouse.click(body.x + body.width / 2, body.y + body.height - 4);
        await expect(page.getByTestId('pcu-pickbar')).toHaveCount(0);
        // A plain click still opens one pen's settings.
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        await expect(page.getByTestId('pcu-pen-editor')).toBeVisible();
    });

    test('a read-only chart offers no selection', async ({ page }) => {
        await openChart(page, '/overview');
        await openTab(page, 'pens');
        await expect(page.getByTestId('pcu-pen')).toHaveCount(4);
        await expect(page.getByTestId('pcu-pens-select')).toHaveCount(0);
        await expect(page.getByTestId('pcu-pickbar')).toHaveCount(0);
    });
});

test.describe('editing several pens at once on a touch screen', () => {
    test.use({ viewport: { width: 820, height: 1000 }, hasTouch: true, isMobile: true });

    test('Select, then a tap picks each pen; Edit 2 pens sets Step line on both', async ({ page }) => {
        await openChart(page);
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pens-select').tap();
        await expect(page.getByTestId('pcu-pen-pick')).toHaveCount(2);
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').tap();
        await pen(page, 'Line1/Pressure').getByTestId('pcu-pen-pick').tap();
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('2 selected');
        await expect(page.getByTestId('pcu-pen-editor')).toHaveCount(0);
        await page.getByTestId('pcu-pens-edit').tap();
        const editor = page.getByTestId('pcu-pens-editor');
        await expect(editor).toContainText('Editing 2 pens');
        await editor.getByTestId('pcu-pens-show-as').selectOption('step');
        await editor.getByTestId('pcu-pens-editor-done').tap();
        const pens = await settledPens(page);
        expect([pens['Line1/Flow'].line, pens['Line1/Pressure'].line]).toEqual(['step', 'step']);
        // Done ends Select and puts the pens back.
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pick-done').tap();
        await expect(page.getByTestId('pcu-pen-pick')).toHaveCount(0);
        await expect(page.getByTestId('pcu-pens-select')).toBeVisible();
    });
});
