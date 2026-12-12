import type { Page } from '@playwright/test';
import { expect, openChart, openTab, setRange, test } from './helpers';

/** Adds the condition "Running" on the line 2 pump's status from the Pens tab of /pump. */
async function addRunning(page: Page): Promise<void> {
    await openChart(page, '/pump');
    await openTab(page, 'pens');
    await page.getByTestId('pcu-add-menu').click();
    await page.getByTestId('pcu-add-cond').click();
    const editor = page.getByTestId('pcu-derived-editor');
    await expect(editor).toContainText('Add a condition');
    const add = editor.getByTestId('pcu-derived-add');
    const status = await add.locator('option', { hasText: 'PumpStatus' }).getAttribute('value');
    await add.selectOption(status!);
    await expect(editor.getByTestId('pcu-derived-ref')).toHaveValue('PumpStatus');
    await editor.getByTestId('pcu-derived-name').fill('Running');
    await editor.getByTestId('pcu-derived-expr').fill('{PumpStatus} = "Running"');
    // What it gives over the chart's data, before it is added.
    await expect(editor.getByTestId('pcu-derived-result')).toContainText(/\d+ periods in this range, true \d+% of the time/);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(editor).toHaveCount(0);
}

test('a condition: its periods counted in the Pens tab, in the legend, and its two views', async ({ page }) => {
    await addRunning(page);
    const row = page.getByTestId('pcu-pen').filter({ hasText: 'Running' });
    await expect(row).toContainText(/\d+ periods in this range/);
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Running' })).toBeVisible();
    // The View menu has no condition's choices without one... and with one, both.
    await page.getByTestId('pcu-view').click();
    await expect(page.getByTestId('pcu-view-capsule')).toHaveText(/Capsule Time: .*Running/);
    await expect(page.getByTestId('pcu-view-chain')).toHaveText(/Chain View: .*Running/);
    await page.getByTestId('pcu-view-chain').click();
    const root = page.getByTestId('pcu-root');
    await expect(root).toHaveAttribute('data-view', 'chain');
    await expect(page.getByTestId('pcu-view-chip')).toContainText('Chain View');
    // The capsules it shows are listed under the condition, the last 10 at first.
    await expect(page.getByTestId('pcu-capsules')).toBeVisible();
    await expect(page.getByTestId('pcu-capsules-last')).toHaveValue('10');
    const listed = await page.getByTestId('pcu-capsule').count();
    expect(listed).toBeGreaterThan(1);
    await expect(root).toHaveAttribute('data-capsules', String(Math.min(10, listed)));
    await page.getByTestId('pcu-capsules-last').selectOption('3');
    await expect(root).toHaveAttribute('data-capsules', '3');
    // The x-trace says the real time of a point in a capsule.
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.3, plot.y + plot.height * 0.5);
    await expect(page.locator('.pcu-trace__label').first()).toContainText(/\d\d:\d\d/);
    // Capsule Time from the condition's row; Chain View goes.
    await row.getByTestId('pcu-cond-capsule').click();
    await expect(root).toHaveAttribute('data-view', 'capsule');
    await expect(page.getByTestId('pcu-view-chip')).toContainText('Capsule Time');
    // The older capsules in the legend's head, as comparisons are.
    await expect(page.getByTestId('pcu-legend-compare').first()).toBeVisible();
    // Each shown capsule has a colour of its own, which a swatch changes and ↺ gives back.
    const colours = page.getByTestId('pcu-capsule-color');
    await expect(colours.first()).toBeVisible();
    const values = await colours.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(new Set(values).size).toBe(values.length);
    await colours.nth(1).evaluate((e) => {
        const input = e as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#123456');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(colours.nth(1)).toHaveValue('#123456');
    await expect(page.getByTestId('pcu-capsule-color-reset')).toHaveCount(1);
    await page.getByTestId('pcu-capsule-color-reset').click();
    await expect(colours.nth(1)).toHaveValue(values[1]);
    // A comparison by the day ends it.
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    await expect(root).not.toHaveAttribute('data-view', /./);
    await expect(page.getByTestId('pcu-view-chip')).toHaveCount(0);
    await expect(page.getByTestId('pcu-capsules')).toHaveCount(0);
});

test('a view is part of the link, and its ✕ ends it', async ({ page }) => {
    await addRunning(page);
    await expect(page).toHaveURL(/#.*pump=/);
    const before = page.url();
    await page.getByTestId('pcu-pen').filter({ hasText: 'Running' }).getByTestId('pcu-cond-chain').click();
    const root = page.getByTestId('pcu-root');
    await expect(root).toHaveAttribute('data-view', 'chain');
    // The address takes the view once it is on.
    await expect.poll(() => page.url()).not.toBe(before);
    // The same link in another tab opens the same view of the same condition.
    const url = page.url();
    const other = await page.context().newPage();
    await other.goto(url);
    await expect(other.getByTestId('pcu-root')).toHaveAttribute('data-view', 'chain', { timeout: 60_000 });
    await expect(other.getByTestId('pcu-legend-item').filter({ hasText: 'Running' })).toBeVisible();
    await other.close();
    await page.getByTestId('pcu-view-off').click();
    await expect(root).not.toHaveAttribute('data-view', /./);
});

test('a hidden input is still read: the condition keeps its periods', async ({ page }) => {
    await addRunning(page);
    const status = page.getByTestId('pcu-pen').filter({ hasText: 'PumpStatus' });
    await status.getByRole('checkbox').first().uncheck();
    const row = page.getByTestId('pcu-pen').filter({ hasText: 'Running' });
    await expect(row).toContainText(/\d+ periods in this range/);
});

test('Capsule Time: a period pinned as a reference, named, in the legend and the link, and removed', async ({ page }) => {
    await addRunning(page);
    const row = page.getByTestId('pcu-pen').filter({ hasText: 'Running' });
    await row.getByTestId('pcu-cond-capsule').click();
    const root = page.getByTestId('pcu-root');
    await expect(root).toHaveAttribute('data-view', 'capsule');
    // The oldest closed period listed, pinned.
    await page.getByTestId('pcu-capsule-pin').last().click();
    const ref = page.getByTestId('pcu-ref');
    await expect(ref).toHaveCount(1);
    await ref.getByTestId('pcu-ref-name').fill('Golden, product A');
    await ref.getByTestId('pcu-ref-name').press('Enter');
    await expect(page.getByTestId('pcu-legend-compare').filter({ hasText: 'Golden, product A' })).toBeVisible();
    const refsInLink = () => page.evaluate(() => {
        // (The pump page's chart keeps its state under its urlKey, "pump".)
        const m = /pump=1\.([A-Za-z0-9_-]+)/.exec(location.hash);
        if (!m) return null;
        const json = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
        const state = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0))));
        return (state.view?.refs ?? []).map((r: { name: string; start: number; end: number }) => [r.name, r.end > r.start]);
    });
    await expect.poll(refsInLink).toEqual([['Golden, product A', true]]);
    // Kept while fewer periods are shown.
    await page.getByTestId('pcu-capsules-last').selectOption('3');
    await expect(ref).toHaveCount(1);
    await expect(page.getByTestId('pcu-legend-compare').filter({ hasText: 'Golden, product A' })).toBeVisible();
    // Outside the demo history there is no pin to take focus when the last reference goes.
    await setRange(page, 'now-400d', 'now-399d');
    await expect(page.getByTestId('pcu-capsule-pin')).toHaveCount(0);
    await ref.getByTestId('pcu-ref-remove').press('Enter');
    await expect(page.getByTestId('pcu-capsules-last')).toBeFocused();
    await expect(ref).toHaveCount(0);
    await expect.poll(refsInLink).toEqual([]);
});

test('the view prop opens the latest run in Capsule Time against a golden run, then the last runs in Chain View', async ({ page }) => {
    // The runs page's buttons set the chart's view prop, as an event list would (pcudemo.runView).
    const root = await openChart(page, '/runs');
    await page.getByRole('button', { name: 'Latest run against the golden run' }).click();
    await expect(root).toHaveAttribute('data-view', 'capsule');
    await expect(page.getByTestId('pcu-legend-compare').filter({ hasText: 'Golden run' })).toBeVisible();
    // The condition the prop defines is added, its status tag hidden, and only that run is picked.
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Running' })).toBeVisible();
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'PumpStatus' })).toContainText(/Hidden/);
    await expect(page.getByTestId('pcu-capsule').locator('input[type="checkbox"]:checked')).toHaveCount(1);
    await expect(page.getByTestId('pcu-ref')).toHaveCount(1);
    // A fixed range around that run, not live.
    await expect(root).toHaveAttribute('data-live', 'false');
    await page.getByRole('button', { name: 'Last 5 runs end to end' }).click();
    await expect(root).toHaveAttribute('data-view', 'chain');
    // (The condition of that name taken again, not added twice.)
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Running' })).toHaveCount(1);
    // (The last five runs, though the chart showed one run before: the range moved to them.)
    await expect(page.getByTestId('pcu-capsule').locator('input[type="checkbox"]:checked')).toHaveCount(5);
});
