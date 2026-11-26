import { expect, openChart, openTab, test } from './helpers';

test('calculated pen: derivative of a tag pen', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.getByTestId('pcu-add-calc').click();
    await page.getByTestId('pcu-calc-preset-0').click();
    await expect(page.getByTestId('pcu-calc-expr')).toHaveValue('derivative({p1})');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-legend')).toContainText('Derivative of Line 1 outlet flow');
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Derivative' })).toContainText(/point\(s\)/);
});

test('calculated pen: a bad expression is refused with the reason', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.getByTestId('pcu-add-calc').click();
    await page.getByTestId('pcu-calc-expr').fill('{p1} + {nope}');
    await expect(page.getByRole('alert')).toContainText('No pen {nope}');
    await expect(page.getByTestId('pcu-dialog-ok')).toBeDisabled();
});

test('bound pen from the database with its unit', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.locator('[data-testid=pcu-bound][data-id=lab-ph]').click();
    await expect(page.getByTestId('pcu-legend')).toContainText(/Lab pH\s*\d+\.\d\d/);
    await page.getByTestId('pcu-preset-7d').click();
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Lab pH' })).toContainText(/\d+ point\(s\)/);
});

test('bound pen from a dataset', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.locator('[data-testid=pcu-bound][data-id=lab-turbidity]').click();
    await page.getByTestId('pcu-preset-7d').click();
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Lab turbidity' })).toContainText(/[1-9]\d* point\(s\)/);
    await expect(page.getByTestId('pcu-legend')).toContainText(/Lab turbidity\s*\d+\.\d\d NTU/);
});

test('period comparison draws the same pens a week earlier', async ({ page }) => {
    await openChart(page);
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-week').click();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.click(plot!.x + plot!.width * 0.5, plot!.y + plot!.height * 0.4);
    await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: '1 week earlier' }))
        .toHaveCount(2);
});

test('zooming into an aggregated comparison reads it again at the finer resolution', async ({ page }) => {
    const compares: string[] = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        const text = String(f.payload);
        if (text.includes('"stream":"compare"')) compares.push(text);
    }));
    await openChart(page);
    await page.getByTestId('pcu-preset-30d').click();
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    await expect.poll(() => compares.length).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    const before = compares.length;
    await page.getByTestId('pcu-preset-8h').click();
    await expect.poll(() => compares.length, { timeout: 10_000 }).toBeGreaterThan(before);
});

test('a sparse bound pen reads the same with a comparison on or off', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.locator('[data-testid=pcu-bound][data-id=lab-ph]').click();
    await page.getByTestId('pcu-preset-15m').click();
    await page.getByTestId('pcu-live').click();
    await expect(page.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
    const plot = page.getByTestId('pcu-plot');
    const box = (await plot.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    const ph = page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: 'Lab pH' }).filter({ hasNotText: 'earlier' }).first();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(1500);
    const off = (await ph.count()) ? await ph.locator('.pcu-trace__value').textContent() : 'none';
    expect(off).not.toBe('none');
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    await page.keyboard.press('Escape');
    await page.mouse.move(1, 1);
    // Once the binding has read the earlier day too (its comparison value shows).
    await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: 'earlier' })
        .filter({ hasText: 'Lab pH' })).toHaveCount(1, { timeout: 15_000 });
    const on = (await ph.count()) ? await ph.locator('.pcu-trace__value').textContent() : 'none';
    expect(on).toBe(off);
});

test('alarm overlay and notes', async ({ page }) => {
    await openChart(page);
    await page.getByTestId('pcu-search').fill('tank');
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Tank/Level"]').click();
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-alarms').click();
    await expect(page.getByTestId('pcu-legend')).not.toContainText('Alarms:');
    // The demo tank runs above its 82 % high-level alarm: the journal has its periods.
    await page.getByTestId('pcu-preset-1d').click();
    await expect(page.getByTestId('pcu-alarm-count')).toContainText(/\d+ alarm period/);
    await page.getByTestId('pcu-note').click();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.click(plot!.x + plot!.width * 0.4, plot!.y + plot!.height * 0.5);
    await page.getByTestId('pcu-note-text').fill('Filter changed');
    await page.getByTestId('pcu-dialog-ok').click();
    await openTab(page, 'pens');
    await expect(page.locator('.pcu-notes')).toContainText('Filter changed');
});
