import { Locator, Page } from '@playwright/test';
import { chartAction, expect, openChart, openTab, signIn, test, toggleTag, unique } from './helpers';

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

    test('Shift follows the displayed groups and shrinks the range, Escape clears it', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Line1/Mode');
        await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
        await openTab(page, 'pens');
        const flow = pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit');
        const mode = pen(page, 'Line1/Mode').getByTestId('pcu-pen-edit');
        await expect(pen(page, 'Line1/Mode').getByTestId('pcu-pen-states-swatch')).toBeVisible();
        await flow.click({ modifiers: ['ControlOrMeta'] });
        await expect(flow).toHaveAttribute('aria-pressed', 'true');
        await mode.click({ modifiers: ['Shift'] });
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('4 selected');
        await pen(page, 'Tank/Level').getByTestId('pcu-pen-edit').click({ modifiers: ['Shift'] });
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('3 selected');
        await expect(mode).toHaveAttribute('aria-pressed', 'false');
        await page.getByTestId('pcu-pens-edit').click();
        const editor = page.getByTestId('pcu-pens-editor');
        await expect(editor).toContainText('Editing 3 pens');
        await expect(editor.getByTestId('pcu-pens-editor-lanes')).toHaveCount(0);
        await editor.getByTestId('pcu-pens-axis').selectOption('right');
        await editor.getByTestId('pcu-pens-editor-done').click();
        const pens = await settledPens(page);
        expect([pens['Line1/Flow'].axis, pens['Line1/Pressure'].axis, pens['Tank/Level'].axis]).toEqual(['right', 'right', 'right']);
        expect(pens['Line1/Mode'].axis).toBe('auto');

        // Still picked after Done; Escape puts them back.
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('3 selected');
        await expect(page.getByTestId('pcu-pens-edit')).toBeFocused();
        await page.getByTestId('pcu-tab-pens').focus();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-pickbar')).toHaveCount(0);
        // A click beside the pens does too.
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click({ modifiers: ['ControlOrMeta'] });
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('1 selected');
        await expect(page.getByTestId('pcu-pens-edit')).toBeDisabled();
        await expect(page.getByTestId('pcu-pens-edit')).toHaveText('Edit pens');
        const body = (await page.locator('.pcu-panel__body').boundingBox())!;
        await page.mouse.click(body.x + body.width / 2, body.y + body.height - 4);
        await expect(page.getByTestId('pcu-pickbar')).toHaveCount(0);
        // A plain click still opens one pen's settings.
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click();
        await expect(page.getByTestId('pcu-pen-editor')).toBeVisible();
    });

    test('a hidden pen moves out of the range and removing pens ends Select below two', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
        await openTab(page, 'pens');
        const pressure = pen(page, 'Line1/Pressure');
        await pressure.getByRole('checkbox').uncheck();
        await expect(pressure).toHaveAttribute('data-plot', '0');
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click({ modifiers: ['ControlOrMeta'] });
        await pen(page, 'Tank/Level').getByTestId('pcu-pen-edit').click({ modifiers: ['Shift'] });
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('2 selected');
        await expect(pressure.getByTestId('pcu-pen-edit')).toHaveAttribute('aria-pressed', 'false');
        await page.getByTestId('pcu-pick-done').click();
        await page.getByTestId('pcu-pens-select').click();
        await page.getByTestId('pcu-pick-all').click();
        await pressure.getByTestId('pcu-pen-remove').click();
        await expect(page.getByTestId('pcu-pick-count')).toHaveText('2 selected');
        await pen(page, 'Tank/Level').getByTestId('pcu-pen-remove').click();
        await expect(page.getByTestId('pcu-pickbar')).toHaveCount(0);
        await expect(page.getByTestId('pcu-pen-pick')).toHaveCount(0);
        await expect(page.getByRole('checkbox', { name: /Show .*Flow/ })).toBeVisible();
    });

    test('a lane shares Show as and Axis and keeps its state colours', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Line1/Mode');
        await openTab(page, 'pens');
        const mode = pen(page, 'Line1/Mode');
        await expect(mode.getByTestId('pcu-pen-states-swatch')).toBeVisible();
        const before = await settledPens(page);
        await mode.getByTestId('pcu-pen-edit').click({ modifiers: ['ControlOrMeta'] });
        await pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit').click({ modifiers: ['ControlOrMeta'] });
        await page.getByTestId('pcu-pens-edit').click();
        const editor = page.getByTestId('pcu-pens-editor');
        await expect(editor.getByTestId('pcu-pens-editor-lanes')).toBeVisible();
        await expect(editor.getByTestId('pcu-pens-show-as')).toHaveValue('');
        await expect(editor.getByTestId('pcu-pens-editor-color')).toHaveValue(before['Line1/Flow'].color);
        await editor.getByTestId('pcu-pens-editor-color').fill('#116622');
        await editor.getByTestId('pcu-pens-axis').selectOption('left');
        await editor.getByTestId('pcu-pens-show-as').selectOption('lane');
        await expect(editor.getByTestId('pcu-pens-width')).toHaveCount(0);
        await editor.getByTestId('pcu-pens-show-as').selectOption('step');
        await expect(editor.getByTestId('pcu-pens-width')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-pens-edit')).toBeFocused();
        const after = await settledPens(page);
        expect(after['Line1/Mode']).toEqual({ ...before['Line1/Mode'], axis: 'left', line: 'step' });
        expect(after['Line1/Flow']).toEqual({ ...before['Line1/Flow'], axis: 'left', line: 'step', color: '#116622' });
        expect(after['Line1/Pressure']).toEqual(before['Line1/Pressure']);
    });

    test('the view sets Step line and equivalent CSS colours agree', async ({ page }) => {
        await openChart(page, '/switch');
        expect(await showAs(page, 'Line1/Flow')).toBe('step');
        expect(await showAs(page, 'Line2/Flow')).toBe('line');
        await page.getByTestId('pcu-pens-select').press('Enter');
        await expect(page.getByTestId('pcu-pick-done')).toBeFocused();
        await expect(page.getByTestId('pcu-pens-edit')).toHaveText('Edit pens');
        await page.getByTestId('pcu-pick-all').press('Enter');
        await page.getByTestId('pcu-pens-edit').press('Enter');
        await expect(page.getByTestId('pcu-pens-editor-color')).toHaveValue('#ff0000');
        await expect(page.getByTestId('pcu-multi-mixed-color')).toHaveCount(0);
        await expect(page.getByTestId('pcu-pens-show-as')).toHaveValue('');
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-pens-edit')).toBeFocused();
        await page.getByTestId('pcu-pick-done').press('Enter');
        await expect(page.getByTestId('pcu-pens-select')).toBeFocused();
    });

    test('Mac hints use Cmd and a modifier click keeps Escape in this chart', async ({ page }) => {
        await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
        await openChart(page);
        await openTab(page, 'pens');
        const flow = pen(page, 'Line1/Flow').getByTestId('pcu-pen-edit');
        await expect(page.getByTestId('pcu-pens-select')).toHaveAttribute('title', /Cmd-click/);
        await expect(flow).toHaveAttribute('title', /Cmd-click/);
        await flow.click({ modifiers: ['Meta'] });
        await expect(flow).toBeFocused();
        await expect(flow).toHaveAttribute('aria-pressed', 'true');
        await page.keyboard.press('Escape');
        await expect(flow).toHaveAttribute('aria-pressed', 'false');
    });

    test('a private chart opens with the multi-edit without any state in the link', async ({ page }) => {
        await openChart(page);
        await signIn(page, 'alice');
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pens-select').click();
        await page.getByTestId('pcu-pick-all').click();
        await page.getByTestId('pcu-pens-edit').click();
        await page.getByTestId('pcu-pens-show-as').selectOption('step');
        await page.getByTestId('pcu-pens-editor-done').click();
        await page.getByTestId('pcu-save').click();
        const title = unique('Multi-edit');
        await page.getByTestId('pcu-dialog-title').fill(title);
        await page.getByTestId('pcu-vis-private').check();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
        const saved = page.url().split('#')[0];
        await page.goto('about:blank');
        await page.goto(saved);
        await expect(page.getByTestId('pcu-title')).toContainText(title, { timeout: 60_000 });
        await expect(page.getByTestId('pcu-changed')).toHaveCount(0);
        for (const name of ['Line1/Flow', 'Line1/Pressure']) expect(await showAs(page, name)).toBe('step');
        await chartAction(page, 'pcu-delete');
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    });

    test('a read-only chart offers no selection', async ({ page }) => {
        await openChart(page, '/overview');
        await openTab(page, 'pens');
        await expect(page.getByTestId('pcu-pen')).toHaveCount(4);
        await expect(page.getByTestId('pcu-pens-select')).toHaveCount(0);
        await expect(page.getByTestId('pcu-pen-edit')).toHaveCount(0);
        await expect(page.getByTestId('pcu-pickbar')).toHaveCount(0);
    });
});

test.describe('editing several pens at once on a touch screen', () => {
    test.use({ viewport: { width: 820, height: 1000 }, hasTouch: true, isMobile: true });

    test('a phone keeps the settings reachable with many pens and mixed visibility', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 680 });
        const pens = Array.from({ length: 20 }, (_, i) => ({
            id: 'c' + i, kind: 'calc', name: 'Calculated reading ' + i, expr: String(i), visible: i !== 0
        }));
        const state = Buffer.from(JSON.stringify({ pens, live: true, span: 3_600_000 })).toString('base64url');
        await openChart(page, '/trends#pcu=1.' + state);
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pens-select').tap();
        await page.getByTestId('pcu-pick-all').tap();
        await page.getByTestId('pcu-pens-edit').tap();
        const editor = page.getByTestId('pcu-pens-editor');
        await expect(editor).toHaveAttribute('data-placement', 'takeover');
        await expect(editor.getByTestId('pcu-pens-editor-pen')).toHaveCount(20);
        await expect(editor.getByTestId('pcu-multi-mixed-visible')).toBeVisible();
        await expect(editor.getByTestId('pcu-pens-editor-visible')).toHaveJSProperty('indeterminate', true);
        await editor.getByTestId('pcu-pens-editor-visible').tap();
        await expect(editor.getByTestId('pcu-multi-mixed-visible')).toHaveCount(0);
        await editor.getByTestId('pcu-pens-show-as').selectOption('step');
        await editor.getByTestId('pcu-pens-axis').selectOption('right');
        await expect(editor.getByTestId('pcu-pens-editor-done')).toBeInViewport();
        await editor.getByTestId('pcu-pens-editor-done').tap();
    });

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
