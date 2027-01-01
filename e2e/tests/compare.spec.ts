import { expect, openChart, setRange, test } from './helpers';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** The chart's start as wall time, `days` back at hh:mm: the text to type and the label it gives. */
function earlier(start: string, days: number, hh: number, mm: number): { text: string; tag: string } {
    const [y, m, d] = start.slice(0, 10).split('-').map(Number);
    const w = new Date(Date.UTC(y, m - 1, d - days));
    return {
        text: `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())} ${pad(hh)}:${pad(mm)}`,
        tag: `${w.getUTCDate()} ${MONTHS[w.getUTCMonth()]}${w.getUTCFullYear() !== y ? ` ${w.getUTCFullYear()}` : ''} ${pad(hh)}:${pad(mm)}`
    };
}

test('comparisons with times of your own: legend, x-trace, a link, and clearing them', async ({ page }) => {
    const root = await openChart(page);
    // A fixed range, so the comparisons' labels do not move with the clock.
    await page.getByTestId('pcu-live').click();
    await expect(page.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
    const start = (await root.getAttribute('data-start'))!;
    const a = earlier(start, 6, 8, 0);
    const b = earlier(start, 3, 14, 30);

    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-other').click();
    const dialog = page.getByTestId('pcu-compare-dialog');
    await expect(dialog).toBeVisible();
    // A time after the chart's start is refused, saying why.
    await dialog.getByTestId('pcu-compare-time').fill(earlier(start, -1, 8, 0).text);
    await dialog.getByTestId('pcu-compare-add').click();
    await expect(dialog.getByTestId('pcu-compare-error')).toContainText("is not before the chart's start");
    await dialog.getByTestId('pcu-compare-time').fill(a.text);
    await dialog.getByTestId('pcu-compare-add').click();
    await dialog.getByTestId('pcu-compare-time').fill(b.text);
    await dialog.getByTestId('pcu-compare-time').press('Enter');
    // Nearest first, each shown as the earlier period it reads.
    await expect(dialog.getByTestId('pcu-compare-row')).toHaveCount(2);
    await expect(dialog.getByTestId('pcu-compare-row').first()).toContainText(`From ${b.tag}`);
    await expect(dialog.getByTestId('pcu-compare-row').last()).toContainText(`From ${a.tag}`);
    await dialog.getByTestId('pcu-dialog-ok').click();
    await expect(dialog).toHaveCount(0);

    const legend = page.getByTestId('pcu-legend-compare');
    const check = async (pin: boolean) => {
        await expect(legend).toHaveCount(2);
        await expect(legend.nth(0)).toHaveText(`From ${b.tag}`);
        await expect(legend.nth(1)).toHaveText(`From ${a.tag}`);
        await expect(page.getByTestId('pcu-compare-chip')).toHaveText('vs 2 periods');
        // A trace box per pen and comparison, each tagged with its period.
        if (pin) {
            const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
            await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.4);
            await page.mouse.move(1, 1);
        }
        // Its tooltip names the comparison as the legend does; the box says the time of the value it shows.
        for (const c of [a, b]) {
            const boxes = page.locator(`.pcu-trace--pinned [data-testid=pcu-trace-box][title^="From ${c.tag}, "]`);
            await expect(boxes).toHaveCount(2);
            const title = (await boxes.first().getAttribute('title'))!;
            const at = /^From [^,]+, (\w{3} \d+ \w{3}(?: \d{4})? \d\d:\d\d)/.exec(title)![1];
            await expect(boxes.first()).toContainText(at);
            expect(at).not.toBe(c.tag);
        }
    };
    await check(true);

    // The link keeps them (and the pinned trace), once the address has caught up with the chart.
    await expect(page).toHaveURL(/#pcu=/);
    await expect.poll(async () => {
        const before = await page.evaluate(() => location.hash);
        await page.waitForTimeout(500);
        return before === await page.evaluate(() => location.hash);
    }).toBe(true);
    await page.reload();
    await expect(page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await check(false);

    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-other').click();
    await page.getByTestId('pcu-compare-clear').click();
    await expect(page.getByTestId('pcu-compare-row')).toHaveCount(0);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(legend).toHaveCount(0);
    await expect(page.getByTestId('pcu-compare-chip')).toHaveCount(0);
    await expect(page.locator(`.pcu-trace--pinned [data-testid=pcu-trace-box][title^="From ${a.tag}, "]`)).toHaveCount(0);
});

test('a preset and a time of your own together, and the preset menu at four', async ({ page }) => {
    const root = await openChart(page);
    await page.getByTestId('pcu-live').click();
    const start = (await root.getAttribute('data-start'))!;
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-week').click();
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-other').click();
    const dialog = page.getByTestId('pcu-compare-dialog');
    await expect(dialog.getByTestId('pcu-compare-row')).toHaveText([/1 week earlier/]);
    for (const days of [2, 3, 4]) {
        await dialog.getByTestId('pcu-compare-time').fill(earlier(start, days, 8, 0).text);
        await dialog.getByTestId('pcu-compare-add').click();
    }
    await expect(dialog.getByTestId('pcu-compare-row')).toHaveCount(4);
    // Four is the most: no fifth.
    await expect(dialog.getByTestId('pcu-compare-time')).toBeDisabled();
    // Taking the preset off from the dialog leaves the others.
    await dialog.getByTestId('pcu-compare-row').first().getByTestId('pcu-compare-remove').click();
    await expect(dialog.getByTestId('pcu-compare-row')).toHaveCount(3);
    await dialog.getByTestId('pcu-dialog-ok').click();
    await page.getByTestId('pcu-view').click();
    await expect(page.getByTestId('pcu-compare-week')).toBeEnabled();
    await page.getByTestId('pcu-compare-none').click();
    await expect(page.getByTestId('pcu-legend-compare')).toHaveCount(0);
});

test('comparisons from the view: compareTo bound to earlier batches', async ({ page }) => {
    await openChart(page, '/batches');
    // Three earlier batches, each from the same point in its batch as the chart's start.
    const legend = page.getByTestId('pcu-legend-compare');
    await expect(legend).toHaveCount(3);
    await expect(legend.first()).toHaveText(/^From \d+ \w{3}(?: \d{4})? \d\d:\d\d/);
    await expect(page.getByTestId('pcu-compare-chip')).toHaveText('vs 3 periods');
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-other').click();
    const rows = page.getByTestId('pcu-compare-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('from the view');
    // The view's comparisons are the binding's to change: no remove, and nothing to clear.
    await expect(page.getByTestId('pcu-compare-remove')).toHaveCount(0);
    await expect(page.getByTestId('pcu-compare-clear')).toBeDisabled();
    await page.keyboard.press('Escape');
    // Narrower: the entries that do not fit fold into "+N" (its tooltip names them); the head stays in the legend.
    // (At 900 px the side panel still sits beside the chart: too little room in the legend for three.)
    await page.setViewportSize({ width: 900, height: 900 });
    const more = page.getByTestId('pcu-legend-compare-more');
    await expect(more).toBeVisible();
    await expect(more).toHaveAttribute('title', /From \d+ \w{3}(?: \d{4})? \d\d:\d\d: the same pens from /);
    const head = (await page.locator('.pcu-legend__head').boundingBox())!;
    const box = (await more.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(head.x + head.width + 1);
});

test('pointing at or tapping an earlier batch in the legend brings it forward on the plot and in the trace', async ({ page }) => {
    await openChart(page, '/batches');
    const keys = page.getByTestId('pcu-legend-compare');
    await expect(keys).toHaveCount(3);
    const plot = page.getByTestId('pcu-plot');
    const drawn = () => page.evaluate(() => {
        const el = document.querySelector('[data-testid=pcu-plot]') as unknown as { pcuEmphasis?: () => { faded: string[]; forward: string[] } } | null;
        return el?.pcuEmphasis ? el.pcuEmphasis() : null;
    });
    // A pinned trace, then the mouse on the second batch's key: its curves forward, the others faded.
    const box = (await plot.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.3);
    await keys.nth(1).hover();
    await expect(plot).toHaveAttribute('data-emphasis', '@cmp1');
    await expect.poll(async () => (await drawn())?.forward.every((id) => /^(lane)?cmp1:/.test(id)) && (await drawn())!.forward.length > 0).toBe(true);
    await expect.poll(async () => (await drawn())?.faded.some((id) => id.startsWith('pen:'))).toBe(true);
    const pinned = page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]');
    await expect(pinned.and(page.locator('.pcu-trace__box--forward')).first()).toHaveAttribute('data-id', /:cmp1$/);
    await expect(page.locator('.pcu-trace--pinned .pcu-trace__box--faded').first()).toBeVisible();
    // Away from the key: all at full strength again.
    // (Off the keys, on the time axis's left end, inside the page.)
    await page.mouse.move(box.x + 4, box.y + box.height - 4);
    await expect(plot).not.toHaveAttribute('data-emphasis');
    await expect(page.locator('.pcu-trace__box--faded')).toHaveCount(0);
    // A click (a tap) keeps it forward, also with the pointer on the plot; a second click lets go.
    await keys.nth(2).click();
    await expect(plot).toHaveAttribute('data-emphasis', '@cmp2');
    await expect(keys.nth(2)).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await expect(plot).toHaveAttribute('data-emphasis', '@cmp2');
    await keys.nth(2).click();
    // (Off the keys, on the time axis's left end, inside the page.)
    await page.mouse.move(box.x + 4, box.y + box.height - 4);
    await expect(plot).not.toHaveAttribute('data-emphasis');
});

test.describe('earlier batches on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('the readout has a row under each pen for every earlier batch: its time and its value', async ({ page }) => {
        await openChart(page, '/batches');
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        await page.touchscreen.tap(plot.x + plot.width * 0.6, plot.y + 100);
        await expect(page.getByTestId('pcu-readout')).toBeVisible();
        const flow = page.getByTestId('pcu-readout-row').filter({ hasText: 'Line1/Flow' });
        await expect(flow.getByTestId('pcu-readout-value')).toHaveText(/[\d,.]+ m³\/h/);
        // Under Line1/Flow: a row per earlier batch, in its dash, with the desktop box's words.
        const pen = (await flow.getAttribute('data-id'))!;
        const earlier = page.locator(`[data-testid=pcu-readout-compare][data-id^="${pen}:"]`);
        await expect.poll(() => earlier.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
        await expect(earlier.first()).toHaveText(/^\w{3} \d+ \w{3}(?: \d{4})? \d\d:\d\d[\d,.]+ m³\/h$/);
        await expect(earlier.first().locator('svg line')).toHaveAttribute('stroke-dasharray', /\d/);
        // Each right under its pen: the rows in order, the pen's first.
        const ids = await page.locator('.pcu-readout__rows > *').evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
        const at = ids.indexOf(pen);
        expect(ids[at + 1]).toBe(`${pen}:cmp`);
        for (const r of await page.locator('.pcu-readout__rows > *').all()) {
            const b = (await r.boundingBox())!;
            expect(b.x + b.width).toBeLessThanOrEqual(390.5);
        }
    });

    test('"+N" in the legend opens every batch, and a tap there brings one forward', async ({ page }) => {
        await openChart(page, '/batches');
        const more = page.getByTestId('pcu-legend-compare-more');
        await expect(more).toBeVisible();
        await more.tap();
        const list = page.getByTestId('pcu-compare-list');
        await expect(list).toBeVisible();
        const rows = list.getByTestId('pcu-compare-list-row');
        await expect(rows).toHaveCount(3);
        await expect(rows.first()).toHaveText(/^From \d+ \w{3}(?: \d{4})? \d\d:\d\d/);
        // Each with its dash.
        await expect(rows.nth(2).locator('svg line')).toHaveAttribute('stroke-dasharray', /\d/);
        // A tap brings that batch forward on the plot; another lets go.
        const plot = page.getByTestId('pcu-plot');
        await rows.nth(2).tap();
        await expect(plot).toHaveAttribute('data-emphasis', '@cmp2');
        await expect(rows.nth(2)).toHaveAttribute('aria-pressed', 'true');
        await rows.nth(2).tap();
        await expect(plot).not.toHaveAttribute('data-emphasis');
        // Closed with ×, or with a tap on the chart.
        await rows.nth(1).tap();
        await list.getByTestId('pcu-compare-list-close').tap();
        await expect(list).toHaveCount(0);
        await expect(plot).toHaveAttribute('data-emphasis', '@cmp1');
        await more.tap();
        await expect(list).toBeVisible();
        const box = (await plot.boundingBox())!;
        await page.touchscreen.tap(box.x + box.width * 0.5, box.y + 60);
        await expect(list).toHaveCount(0);
    });
});

test('a comparison less than a second before the chart\'s start is refused, as a link would not keep it', async ({ page }) => {
    const root = await openChart(page);
    const day = earlier((await root.getAttribute('data-start'))!, 1, 6, 0);
    await setRange(page, day.text, day.text.replace(' 06:00', ' 14:00'));
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-other').click();
    const dialog = page.getByTestId('pcu-compare-dialog');
    await dialog.getByTestId('pcu-compare-time').fill(day.text.replace(' 06:00', ' 05:59:59.500'));
    await dialog.getByTestId('pcu-compare-add').click();
    await expect(dialog.getByTestId('pcu-compare-error')).toContainText("is less than a second before the chart's start");
    await expect(dialog.getByTestId('pcu-compare-row')).toHaveCount(0);
    await dialog.getByTestId('pcu-compare-time').fill(day.text.replace(' 06:00', ' 05:59:59'));
    await dialog.getByTestId('pcu-compare-add').click();
    await expect(dialog.getByTestId('pcu-compare-row')).toHaveCount(1);
});

test('a range wholly after now is empty until it starts, and yesterday\'s comparison of it shows', async ({ page }) => {
    const root = await openChart(page);
    await setRange(page, 'now+2h', 'now+4h');
    await expect(root).toHaveAttribute('data-live', 'false');
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.4);
    // The day before's values at that time, for both pens; nothing failed to load for the range itself.
    await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: '1 day earlier' })).toHaveCount(2);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
    await expect(page.getByTestId('pcu-toast')).toHaveCount(0);
});
