import { expect, openChart, test } from './helpers';

/**
 * "No data in this range." only after the read for the range on screen has answered with nothing:
 * never in the frames between a page's charts starting and their first data.
 */
test.describe('no flash of "No data"', () => {
    test('dashboard tiles opened from the menu show no "No data" before their data', async ({ page }) => {
        await openChart(page, '/trends');
        // Every frame from here on: whether any chart says "No data" or "Loading…", and how many
        // tiles have drawn a line.
        await page.evaluate(() => {
            const w = window as unknown as { pcuFrames: Array<{ t: number; noData: number; loading: number; roots: number }> };
            w.pcuFrames = [];
            const look = () => {
                w.pcuFrames.push({ t: performance.now(),
                    noData: document.querySelectorAll('[data-testid=pcu-nodata]').length,
                    loading: document.querySelectorAll('[data-testid=pcu-starting]').length,
                    roots: document.querySelectorAll('[data-testid=pcu-root]').length });
            };
            new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
            const frame = () => { look(); requestAnimationFrame(frame); };
            requestAnimationFrame(frame);
        });
        await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
        await page.waitForURL(/\/dashboard$/);
        const roots = page.getByTestId('pcu-root');
        await expect(roots).toHaveCount(5);
        // Every tile has drawn its data.
        await expect(page.getByTestId('pcu-starting')).toHaveCount(0);
        await page.waitForTimeout(3000);
        const frames = await page.evaluate(() => (window as unknown as { pcuFrames: Array<{ t: number; noData: number; loading: number; roots: number }> }).pcuFrames);
        const dashboard = frames.filter((f) => f.roots >= 5);
        expect(dashboard.length).toBeGreaterThan(10);
        expect(frames.filter((f) => f.noData > 0), 'frames that said "No data"').toEqual([]);
    });
});
