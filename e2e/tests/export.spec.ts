import * as fs from 'fs';
import { expect, openChart, test } from './helpers';

test('CSV export has pen names with units and real timestamps', async ({ page }) => {
    await openChart(page);
    await page.getByTestId('pcu-preset-1h').click();
    await page.getByTestId('pcu-export').click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('pcu-export-csv').click()]);
    expect(download.suggestedFilename()).toMatch(/^trend \d{4}-\d{2}-\d{2} \d{4}\.csv$/);
    const text = fs.readFileSync((await download.path())!, 'utf8').replace(/^﻿/, '');
    const lines = text.trim().split('\r\n');
    expect(lines[0]).toMatch(/^Timestamp \([^)]+\),Line 1 outlet flow \(m³\/h\),Line 1 discharge pressure \(bar\)/);
    expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2},/);
    // Raw: about one stored point per minute per pen, plus live values.
    expect(lines.length).toBeGreaterThan(55);
});

test('xlsx export is a workbook with Chart and Data sheets', async ({ page }) => {
    await openChart(page);
    await page.getByTestId('pcu-preset-1h').click();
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
    await page.getByTestId('pcu-preset-7d').click();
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
    expect(gap).toBeLessThan(5 * 60_000);
});
