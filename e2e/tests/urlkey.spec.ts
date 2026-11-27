import { Page } from '@playwright/test';
import { expect, openChart, test } from './helpers';

// The sample's /twocharts page: two full charts that both keep the default urlKey "pcu".

/** The pens and span of the chart state under #pcu=, or null when there is none. */
function stateInUrl(page: Page): { pens: string[]; span: number } | null {
    const m = /[#&]pcu=1\.([^&]*)/.exec(new URL(page.url()).hash);
    if (!m) return null;
    const j = JSON.parse(Buffer.from(m[1], 'base64url').toString());
    return { pens: j.pens.map((p: { path: string }) => p.path), span: j.span ?? j.end - j.start };
}

async function pick(page: Page, root: ReturnType<Page['getByTestId']>, label: string) {
    await root.getByTestId('pcu-range').click();
    await page.getByTestId('pcu-tp-quick-item').filter({ hasText: new RegExp(`^${label}$`) }).click();
    await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
}

test('of two charts with the same urlKey only the first keeps the URL', async ({ page }) => {
    await openChart(page, '/twocharts');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const [first, second] = [roots.nth(0), roots.nth(1)];
    await expect(first).toHaveAttribute('data-url', 'own');
    await expect(second).toHaveAttribute('data-url', 'shared');
    // (The Designer's warning is for the Designer only.)
    await expect(page.getByTestId('pcu-urlkey-warning')).toHaveCount(0);
    await expect.poll(() => stateInUrl(page)?.pens).toEqual(['[default]PowerChartDemo/Line1/Flow']);

    // The second chart's changes never reach the URL; the first chart's do.
    await pick(page, second, 'Last 24 hours');
    await expect(second).toHaveAttribute('data-span', String(24 * 3600_000));
    await page.waitForTimeout(1000);
    expect(stateInUrl(page)).toEqual({ pens: ['[default]PowerChartDemo/Line1/Flow'], span: 8 * 3600_000 });
    await pick(page, first, 'Last 1 hour');
    await expect.poll(() => stateInUrl(page)).toEqual({ pens: ['[default]PowerChartDemo/Line1/Flow'], span: 3600_000 });

    // After a reload each chart opens with its own pens: the first from the URL, the second as the view sets it.
    await page.reload();
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await expect(first).toHaveAttribute('data-span', String(3600_000));
    await expect(first.getByTestId('pcu-legend')).toContainText('Line1/Flow');
    await expect(second).toHaveAttribute('data-span', String(8 * 3600_000));
    await expect(second.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(second.getByTestId('pcu-legend')).not.toContainText('Line1/Flow');

    // Browser Back on the page leaves the second chart as it is (it has nothing in the address to go back to).
    await pick(page, second, 'Last 24 hours');
    await page.evaluate(() => { window.location.hash = `${window.location.hash}&other=1`; });
    await expect.poll(() => new URL(page.url()).hash).toContain('other=1');
    await page.goBack();
    await expect.poll(() => new URL(page.url()).hash).not.toContain('other=1');
    await page.waitForTimeout(1000);
    await expect(second).toHaveAttribute('data-span', String(24 * 3600_000));
    await expect(second.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(first).toHaveAttribute('data-span', String(3600_000));
});
