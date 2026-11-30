import * as fs from 'fs';
import { expect, openChart, preset, setRange, test } from './helpers';

test('CSV export has tag paths with units and real timestamps', async ({ page }) => {
    await openChart(page);
    await preset(page, '1h');
    await page.getByTestId('pcu-export').click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('pcu-export-csv').click()]);
    expect(download.suggestedFilename()).toMatch(/^trend \d{4}-\d{2}-\d{2} \d{4}\.csv$/);
    const text = fs.readFileSync((await download.path())!, 'utf8').replace(/^﻿/, '');
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toMatch(/^Timestamp \([^)]+\),\[default\]PowerChartDemo\/Line1\/Flow \(m³\/h\),\[default\]PowerChartDemo\/Line1\/Pressure \(bar\)/);
    expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2},/);
    // Raw: about one stored point per minute per pen, plus live values.
    expect(lines.length).toBeGreaterThan(55);
});

test('xlsx export is a workbook with Chart and Data sheets', async ({ page }) => {
    await openChart(page);
    await preset(page, '1h');
    await page.getByTestId('pcu-export').click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('pcu-export-xlsx').click()]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
    const bytes = fs.readFileSync((await download.path())!);
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    const text = bytes.toString('latin1');
    expect(text).toContain('xl/worksheets/sheet1.xml');
    expect(text).toContain('xl/worksheets/sheet2.xml');
    await expect(page.getByTestId('pcu-toast')).toContainText('Exported');
});

test('a long export is read page by page with every stored point, each once', async ({ page }) => {
    test.setTimeout(180_000);
    await openChart(page);
    await preset(page, '7d');
    await page.getByTestId('pcu-export').click();
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 150_000 }),
        page.getByTestId('pcu-export-csv').click()]);
    const lines = fs.readFileSync((await download.path())!, 'utf8').replace(/^﻿/, '').trim().split('\r\n').slice(1);
    // Two pens at one point a minute for 7 days: over 20,000 points each, so several pages.
    expect(lines.length).toBeGreaterThan(7 * 1440 - 10);
    const stamps = lines.map((l) => l.split(',')[0]);
    expect(new Set(stamps).size).toBe(stamps.length);
    // In time order, and no page lost: the demo history has a point at least every minute.
    const flow = lines.filter((l) => l.split(',')[1] !== '').map((l) => Date.parse(l.split(',')[0]));
    expect(flow.length).toBeGreaterThan(7 * 1440 - 10);
    let gap = 0;
    for (let i = 1; i < flow.length; i++) {
        expect(flow[i]).toBeGreaterThan(flow[i - 1]);
        gap = Math.max(gap, flow[i] - flow[i - 1]);
    }
    expect(gap).toBeLessThan(150_000);
});

test('an export of a range that starts after now says nothing is stored yet', async ({ page }) => {
    await openChart(page);
    await setRange(page, 'now+1d', 'now+2d');
    await page.getByTestId('pcu-export').click();
    await page.getByTestId('pcu-export-csv').click();
    await expect(page.getByTestId('pcu-toast')).toHaveText('Nothing to export: this range starts after now, so nothing is stored for it yet.');
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
});

test('a bound pen\'s long text: cut on the chart as the gateway cuts a tag\'s, whole in a CSV, an Excel file refused', async ({ page }) => {
    await openChart(page, '/longtext');
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Shift report' })).toBeVisible({ timeout: 30_000 });
    // Hovered where each long value holds: its first characters, its length and a checksum of the whole.
    // (The pen's step lane, the only thing on the chart, is in the middle of its height.)
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    const at = (t: number) => plot.x + plot.width * (1 - (Date.now() - t) / (8 * 3_600_000));
    const said: string[] = [];
    for (const t of [hour - 5 * 3_600_000, hour - 3 * 3_600_000]) {
        await page.mouse.move(at(t), plot.y + plot.height * 0.5);
        const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Shift report' });
        await expect(box).toContainText(/Line stopped: Line stopped: .*\u2026 \(4200[34] characters, #[0-9a-f]{8}\)/);
        said.push((await box.textContent())!);
    }
    // (Two values that differ only past the cut: two texts, two states.)
    // (The CRC-32 of each whole value, as the gateway's Series.chartText writes it.)
    expect(said[0]).toContain('(42003 characters, #59061d39)');
    expect(said[1]).toContain('(42004 characters, #eb224933)');
    expect(said[0].replace(/^.*#/, '')).not.toBe(said[1].replace(/^.*#/, ''));
    await page.mouse.move(plot.x - 20, plot.y - 20);

    await page.getByTestId('pcu-export').click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('pcu-export-csv').click()]);
    const csv = fs.readFileSync((await download.path())!, 'utf8');
    expect(csv).toContain(`"${'Line stopped: '.repeat(3000)}jam"`);
    expect(csv).toContain(`"${'Line stopped: '.repeat(3000)}door"`);

    await page.getByTestId('pcu-export').click();
    let downloaded = false;
    page.once('download', () => { downloaded = true; });
    await page.getByTestId('pcu-export-xlsx').click();
    await expect(page.getByTestId('pcu-notice')).toContainText(
        /Export too large\. Shift report has a value of 42,003 characters at \d{4}-\d\d-\d\dT\d\d:00:00\.000[+-]\d\d:\d\d, more than the 32,767 an Excel cell holds: export CSV to keep the whole value\./);
    await page.waitForTimeout(1000);
    expect(downloaded).toBe(false);
});
