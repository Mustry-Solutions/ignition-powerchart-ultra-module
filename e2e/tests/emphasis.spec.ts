import { Page } from '@playwright/test';
import { expect, openChart, openTab, test } from './helpers';

// A pen is brought forward (the others fade) only while its settings are open or while the mouse
// or the legend's arrow keys point at it. Whichever way an editor closes, every pen is drawn at
// full strength again: checked on the canvas itself and on the series ECharts holds as faded.

/** The pen's colour, from its legend swatch. */
async function colourOf(page: Page, name: string): Promise<[number, number, number]> {
    const item = page.getByTestId('pcu-legend-item').filter({ hasText: name }).first();
    const c = await item.locator('svg [stroke]').first().getAttribute('stroke');
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c ?? '');
    if (!m) throw new Error(`No colour for ${name}: ${c}`);
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** How many of the chart's pixels are drawn in that colour at full strength. */
function strongPixels(page: Page, rgb: [number, number, number]): Promise<number> {
    return page.evaluate((c) => {
        let n = 0;
        document.querySelectorAll<HTMLCanvasElement>('.pcu-canvas__chart canvas').forEach((cv) => {
            const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3] > 200 && Math.abs(d[i] - c[0]) + Math.abs(d[i + 1] - c[1]) + Math.abs(d[i + 2] - c[2]) < 60) n++;
            }
        });
        return n;
    }, rgb);
}

/** The series ECharts draws faded now. */
function faded(page: Page): Promise<string[] | null> {
    return page.evaluate(() => {
        const el = document.querySelector('[data-testid=pcu-plot]') as unknown as { pcuEmphasis?: () => { faded: string[] } } | null;
        return el?.pcuEmphasis ? el.pcuEmphasis().faded : null;
    });
}

type Close = 'Done' | 'the close button' | 'Escape';

async function close(page: Page, how: Close): Promise<void> {
    if (how === 'Done') await page.getByTestId('pcu-pen-editor-done').click();
    else if (how === 'Escape') await page.keyboard.press('Escape');
    else {
        const x = page.getByTestId('pcu-sheet-close');
        await ((await x.count()) ? x : page.getByTestId('pcu-sheet-back')).click();
    }
    await expect(page.getByTestId('pcu-pen-editor')).toHaveCount(0);
}

/**
 * Opens Line1/Flow's settings (from the legend's pencil or the Pens tab), keeps them open while
 * live values come in, closes them, takes the pointer off the plot and checks Line1/Pressure is
 * drawn as strongly as before.
 */
async function roundTrip(page: Page, from: 'legend' | 'pens', how: Close, before: number, pressure: [number, number, number]) {
    if (from === 'legend') {
        const cell = page.locator('.pcu-legend__cell').filter({ hasText: 'Line1/Flow' });
        await cell.hover();
        await cell.getByTestId('pcu-legend-edit').click();
    } else {
        await openTab(page, 'pens');
        await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    }
    await expect(page.getByTestId('pcu-pen-editor')).toBeVisible();
    const plot = page.getByTestId('pcu-plot');
    await expect(plot).toHaveAttribute('data-emphasis', /.+/);
    // (Live values redraw the chart a few times while the editor is open.)
    await page.waitForTimeout(3000);
    await close(page, how);
    await page.mouse.move(1, 1);
    await expect(plot).not.toHaveAttribute('data-emphasis');
    await expect.poll(() => strongPixels(page, pressure), { message: `Line1/Pressure at full strength after ${how} from ${from}` })
        .toBeGreaterThan(before * 0.5);
    await expect.poll(() => faded(page), { message: `faded after ${how} from ${from}` }).toEqual([]);
}

async function start(page: Page): Promise<{ before: number; pressure: [number, number, number] }> {
    await openChart(page);
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Pressure' })).toBeVisible();
    await page.waitForTimeout(1500);
    const pressure = await colourOf(page, 'Line1/Pressure');
    const before = await strongPixels(page, pressure);
    expect(before).toBeGreaterThan(200);
    return { before, pressure };
}

test.describe('after a pen\'s settings close, no pen stays brought forward', () => {
    test('on a desktop, from the legend and the Pens tab, closed with Done, × and Escape', async ({ page }) => {
        test.setTimeout(240_000);
        const { before, pressure } = await start(page);
        for (const how of ['Done', 'the close button', 'Escape'] as Close[]) {
            await roundTrip(page, 'legend', how, before, pressure);
            await roundTrip(page, 'pens', how, before, pressure);
        }
    });

    test.describe('on a phone', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        test('from the Pens tab, closed with Done, Back and Escape', async ({ page }) => {
            test.setTimeout(240_000);
            const { before, pressure } = await start(page);
            for (const how of ['Done', 'the close button', 'Escape'] as Close[]) {
                await roundTrip(page, 'pens', how, before, pressure);
            }
        });
    });
});
