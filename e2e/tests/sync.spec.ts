import { Locator, Page } from '@playwright/test';
import { expect, openChart, test } from './helpers';

// The sample's /sync page: two full charts and an embedded tile in group "plant" (the first
// chart follows the Time Range at the top), a tile in group "other" and a tile in no group.

async function charts(page: Page) {
    await openChart(page, '/sync');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(5, { timeout: 60_000 });
    for (let i = 0; i < 5; i++) await expect(roots.nth(i).getByTestId('pcu-plot')).toBeVisible();
    const [line1, tank, plantTile, other, alone] = [0, 1, 2, 3, 4].map((i) => roots.nth(i));
    await expect(plantTile).toHaveAttribute('data-sync-group', 'plant');
    await expect(other).toHaveAttribute('data-sync-group', 'other');
    await expect(alone).not.toHaveAttribute('data-sync-group', /./);
    return { line1, tank, plantTile, other, alone };
}

const hoverBoxes = (root: Locator) => root.locator('.pcu-trace:not(.pcu-trace--pinned) [data-testid=pcu-trace-box]');
const range = async (root: Locator) => [await root.getAttribute('data-start'), await root.getAttribute('data-end'),
    await root.getAttribute('data-live')];

async function boxZoom(page: Page, root: Locator, from: number, to: number) {
    const plot = (await root.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * from, plot.y + plot.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(plot.x + plot.width * to, plot.y + plot.height * 0.5, { steps: 6 });
    await page.mouse.up();
}

test.describe('synchronised charts', () => {
    test('the opt-in clean tile pans the group and only takes the wheel with Alt', async ({ page }) => {
        const { line1, plantTile, alone } = await charts(page);
        await expect(plantTile.getByTestId('pcu-range')).toHaveCount(0);
        await expect(plantTile.getByTestId('pcu-clean-reset')).toHaveCount(0);
        await plantTile.getByTestId('pcu-plot').scrollIntoViewIfNeeded();
        const before = await plantTile.getAttribute('data-start');
        const span = (await plantTile.getAttribute('data-span'))!;
        await boxZoom(page, plantTile, 0.4, 0.6); // plain drag pans on this tile
        await expect(plantTile).toHaveAttribute('data-live', 'false');
        await expect(plantTile).not.toHaveAttribute('data-start', before!);
        await expect(plantTile).toHaveAttribute('data-span', span);
        await expect.poll(() => range(line1)).toEqual(await range(plantTile));

        const scroll = (root: Locator, altKey: boolean) => root.getByTestId('pcu-plot').evaluate((node, alt) => {
            const rect = node.getBoundingClientRect();
            return node.dispatchEvent(new WheelEvent('wheel', {
                clientX: rect.x + rect.width * 0.6, clientY: rect.y + rect.height * 0.5,
                deltaY: -120, altKey: alt, bubbles: true, cancelable: true
            }));
        }, altKey);
        expect(await scroll(plantTile, false)).toBe(true);
        await expect(plantTile).toHaveAttribute('data-span', span);
        expect(await scroll(plantTile, true)).toBe(false);
        await expect.poll(async () => Number(await plantTile.getAttribute('data-span'))).toBeLessThan(Number(span));
        await expect.poll(() => range(line1)).toEqual(await range(plantTile));
        expect(await scroll(alone, true)).toBe(true); // the other clean tile stays locked
        const beforeKey = await range(plantTile);
        const plot = plantTile.getByTestId('pcu-plot');
        await plot.press('Alt+ArrowLeft');
        await expect.poll(() => range(plantTile)).not.toEqual(beforeKey);
        await expect.poll(() => range(line1)).toEqual(await range(plantTile));
        await plot.press('Backspace');
        await expect.poll(() => range(plantTile)).toEqual(beforeKey);
        await plantTile.getByTestId('pcu-clean-reset').click();
        await expect(plantTile.getByTestId('pcu-clean-reset')).toHaveCount(0);
        await expect(plantTile).toHaveAttribute('data-live', 'true');
        await expect(plantTile).toHaveAttribute('data-span', span);
        await expect(line1).toHaveAttribute('data-live', 'true');
    });

    test('pinching an opt-in clean tile zooms the shared time range', async ({ page }) => {
        const { line1, plantTile } = await charts(page);
        const plot = plantTile.getByTestId('pcu-plot');
        await plot.scrollIntoViewIfNeeded();
        const box = (await plot.boundingBox())!;
        const span = Number(await plantTile.getAttribute('data-span'));
        const touchPoints = (x1: number, x2: number) => [x1, x2].map((x, id) => ({
            x: Math.round(box.x + x * box.width), y: Math.round(box.y + box.height * 0.5), id
        }));
        const cdp = await page.context().newCDPSession(page);
        try {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchPoints(0.43, 0.57) });
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchPoints(0.36, 0.64) });
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await expect.poll(async () => Number(await plantTile.getAttribute('data-span'))).toBeLessThan(span);
            await expect.poll(async () => line1.getAttribute('data-span')).toBe(await plantTile.getAttribute('data-span'));
        } finally {
            await cdp.detach();
        }
    });

    test('hovering one chart shows the trace and values on the others of its group', async ({ page }) => {
        const { line1, tank, plantTile, other, alone } = await charts(page);
        const plot = (await tank.getByTestId('pcu-plot').boundingBox())!;
        await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5);
        await expect(hoverBoxes(tank)).toHaveCount(2);
        // The same time, with each chart's own pens in their units.
        await expect(hoverBoxes(line1)).toHaveCount(2);
        await expect(hoverBoxes(line1).filter({ hasText: 'Line1/Flow' })).toContainText('m³/h');
        await expect(hoverBoxes(line1).filter({ hasText: 'Line1/Pressure' })).toContainText('bar');
        await expect(hoverBoxes(plantTile)).toHaveCount(1);
        const time = await tank.locator('.pcu-trace:not(.pcu-trace--pinned) .pcu-trace__label').getAttribute('title');
        await expect(line1.locator('.pcu-trace:not(.pcu-trace--pinned) .pcu-trace__label')).toHaveAttribute('title', time!);
        // Not in another group, nor without one.
        await expect(other).toHaveAttribute('data-hover', 'false');
        await expect(alone).toHaveAttribute('data-hover', 'false');
        // The pointer leaves: the trace goes everywhere.
        await page.mouse.move(2, 2);
        await expect(line1).toHaveAttribute('data-hover', 'false');
        await expect(plantTile).toHaveAttribute('data-hover', 'false');
    });

    test('a box zoom in one chart moves the group; Back and Live follow; other charts stay', async ({ page }) => {
        const { line1, tank, plantTile, other, alone } = await charts(page);
        const otherBefore = await range(other);
        await boxZoom(page, tank, 0.3, 0.6);
        await expect(tank).toHaveAttribute('data-live', 'false');
        const zoomed = await range(tank);
        await expect.poll(() => range(line1)).toEqual(zoomed);
        await expect.poll(() => range(plantTile)).toEqual(zoomed);
        expect(Number(await line1.getAttribute('data-span'))).toBeLessThan(8 * 3600_000);
        // Another group and no group keep following the clock with their own 8 hours.
        for (const r of [other, alone]) {
            await expect(r).toHaveAttribute('data-live', 'true');
            await expect(r).toHaveAttribute('data-span', String(8 * 3600_000));
        }
        expect((await range(other))[0]! >= otherBefore[0]!).toBe(true);
        // Back on another chart of the group undoes the zoom for all of them.
        await line1.getByTestId('pcu-back').click();
        await expect(tank).toHaveAttribute('data-live', 'true');
        await expect(tank).toHaveAttribute('data-span', String(8 * 3600_000));
        // Live off in one chart stops them all where they are; on again goes to now everywhere.
        await line1.getByTestId('pcu-live').click();
        await expect(line1).toHaveAttribute('data-live', 'false');
        await expect(tank).toHaveAttribute('data-live', 'false');
        await expect(plantTile).toHaveAttribute('data-live', 'false');
        await expect(other).toHaveAttribute('data-live', 'true');
        await expect(alone).toHaveAttribute('data-live', 'true');
        await tank.getByTestId('pcu-live').click();
        await expect(line1).toHaveAttribute('data-live', 'true');
        await expect(plantTile).toHaveAttribute('data-live', 'true');
    });

    test('after a box zoom the reading is the time under the pointer, on every chart of the group', async ({ page }) => {
        const { line1, tank } = await charts(page);
        await boxZoom(page, tank, 0.3, 0.6);
        await expect(tank).toHaveAttribute('data-live', 'false');
        // The pointer stays where the drag ended: the trace line is under it, not at the time the drag began.
        const plot = (await tank.getByTestId('pcu-plot').boundingBox())!;
        const line = tank.locator('.pcu-trace:not(.pcu-trace--pinned) .pcu-trace__line');
        await expect.poll(async () => Math.abs(parseFloat((await line.getAttribute('style'))!.match(/left: ([\d.]+)px/)![1]) - plot.width * 0.6))
            .toBeLessThan(3);
        const time = await tank.locator('.pcu-trace:not(.pcu-trace--pinned) .pcu-trace__label').getAttribute('title');
        await expect(line1.locator('.pcu-trace:not(.pcu-trace--pinned) .pcu-trace__label')).toHaveAttribute('title', time!);
    });

    test('Go to now and a pan in one chart move the group', async ({ page }) => {
        const { line1, tank, plantTile, alone } = await charts(page);
        await boxZoom(page, line1, 0.2, 0.4);
        await expect(line1).toHaveAttribute('data-live', 'false');
        await expect.poll(() => range(tank)).toEqual(await range(line1));
        // Shift-drag pans the range; the group goes along.
        const before = await range(tank);
        const plot = (await tank.getByTestId('pcu-plot').boundingBox())!;
        await page.keyboard.down('Shift');
        await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height * 0.5, { steps: 5 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        await expect.poll(() => range(tank)).not.toEqual(before);
        await expect.poll(() => range(line1)).toEqual(await range(tank));
        await expect.poll(() => range(plantTile)).toEqual(await range(tank));
        // Go to now (the Live button on a stopped chart): the group follows the clock again, with the zoomed span.
        const span = await tank.getAttribute('data-span');
        await tank.getByTestId('pcu-live').click();
        for (const r of [line1, tank, plantTile]) {
            await expect(r).toHaveAttribute('data-live', 'true');
            await expect(r).toHaveAttribute('data-span', span!);
        }
        await expect(alone).toHaveAttribute('data-span', String(8 * 3600_000));
    });

    test('a first pan on a fresh load: every range button says the range shown, Live off', async ({ page }) => {
        const { line1, tank } = await charts(page);
        const picker = page.getByTestId('pcu-timerange');
        await expect(picker.getByTestId('pcu-range-label')).toHaveText('Last 8 hours');
        // The pan tool, then the first drag of the page: the range moves 20% back.
        await tank.getByTestId('pcu-tool-pan').click();
        const plot = (await tank.getByTestId('pcu-plot').boundingBox())!;
        await page.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5, { steps: 5 });
        await page.mouse.up();
        await expect(tank).toHaveAttribute('data-live', 'false');
        await expect.poll(() => range(line1)).toEqual(await range(tank));
        const shown = tank.getByTestId('pcu-range-label');
        await expect(shown).not.toHaveText('Last 8 hours');
        await expect(shown).toHaveText(/ to /);
        for (const label of [line1.getByTestId('pcu-range-label'), picker.getByTestId('pcu-range-label')]) {
            await expect(label).toHaveText(await shown.innerText());
        }
        await expect(picker.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
        await expect(line1.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
        // (It stays so: no late echo of the Time Range's first value puts "Last 8 hours" back.)
        await page.waitForTimeout(3000);
        for (const r of [line1, tank, picker]) await expect(r.getByTestId('pcu-range-label')).toHaveText(await shown.innerText());
    });

    test('a pinned x-trace shows on every chart of the group', async ({ page }) => {
        const { line1, tank, plantTile, other } = await charts(page);
        const plot = (await line1.getByTestId('pcu-plot').boundingBox())!;
        await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
        await page.mouse.move(2, 2);
        await expect(line1.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]')).toHaveCount(2);
        await expect(tank.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]')).toHaveCount(2);
        await expect(plantTile.locator('.pcu-trace--pinned')).toHaveCount(1);
        await expect(other.locator('.pcu-trace--pinned')).toHaveCount(0);
        const label = await line1.locator('.pcu-trace--pinned .pcu-trace__label').innerText();
        await expect(tank.locator('.pcu-trace--pinned .pcu-trace__label')).toHaveText(label);
        // Removed in one, gone in all.
        await tank.locator('.pcu-trace--pinned .pcu-trace__close').click();
        await expect(line1.locator('.pcu-trace--pinned')).toHaveCount(0);
        await expect(plantTile.locator('.pcu-trace--pinned')).toHaveCount(0);
    });

    test('the Time Range moves the chart that follows it, and with it the whole group', async ({ page }) => {
        const { line1, tank, plantTile, other, alone } = await charts(page);
        const picker = page.getByTestId('pcu-timerange');
        await picker.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 1 hour$/ }).click();
        for (const r of [line1, tank, plantTile]) {
            await expect(r).toHaveAttribute('data-span', String(3600_000));
            await expect(r).toHaveAttribute('data-live', 'true');
        }
        // A zoom in the group after that moves the chart that follows the Time Range too, and the Time
        // Range says so: the zoomed range, not Live; Back puts "Last 1 hour" back in it. The next pick wins again.
        await boxZoom(page, tank, 0.4, 0.7);
        await expect.poll(() => range(line1)).toEqual(await range(tank));
        await expect(picker.getByTestId('pcu-range-label')).not.toHaveText('Last 1 hour');
        await expect(picker.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
        await expect(picker.getByTestId('pcu-range-label')).toHaveText(await tank.getByTestId('pcu-range-label').innerText());
        await tank.getByTestId('pcu-back').click();
        await expect(picker.getByTestId('pcu-range-label')).toHaveText('Last 1 hour');
        await expect(picker.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'true');
        await picker.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 24 hours$/ }).click();
        for (const r of [line1, tank, plantTile]) await expect(r).toHaveAttribute('data-span', String(24 * 3600_000));
        for (const r of [other, alone]) await expect(r).toHaveAttribute('data-span', String(8 * 3600_000));
    });
    test('an editor open in each of two charts: each keeps the focus in its own chart, and closes back to its pencil', async ({ page }) => {
        const { line1, tank } = await charts(page);
        const open = async (root: Locator) => {
            await root.getByTestId('pcu-legend-item').first().hover();
            const pencil = root.locator('[data-testid=pcu-legend-edit]').first();
            await pencil.click();
            await expect(root.getByTestId('pcu-pen-editor')).toBeVisible();
            return pencil;
        };
        const pencil1 = await open(line1);
        const pencil2 = await open(tank);
        const first = line1.getByTestId('pcu-pen-editor');
        const second = tank.getByTestId('pcu-pen-editor');
        // Both stay open; the newer one has the focus, and Tab goes round in it (no fight over it).
        await expect(first).toBeVisible();
        await expect(second.locator(':focus')).toHaveCount(1);
        for (let i = 0; i < 12; i++) {
            await page.keyboard.press('Tab');
            await expect(second.locator(':focus')).toHaveCount(1);
        }
        await page.keyboard.press('Shift+Tab');
        await expect(second.locator(':focus')).toHaveCount(1);
        // Escape closes it, back to the pencil that opened it; the other chart's editor leaves that be.
        await page.keyboard.press('Escape');
        await expect(second).toHaveCount(0);
        await expect(pencil2).toBeFocused();
        await expect(first).toBeVisible();
        // The first editor still works, and closes back to its own pencil.
        await first.getByTestId('pcu-pen-editor-name-input').click();
        await expect(first.locator(':focus')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(first).toHaveCount(0);
        await expect(pencil1).toBeFocused();
    });
    test('a chart with a shorter maximum range shows the latest part of the group\'s range, also on live ticks', async ({ page }) => {
        test.setTimeout(180_000);
        const DAY = 24 * 3600_000;
        await page.clock.install();
        const { line1, tank, plantTile } = await charts(page);
        const picker = page.getByTestId('pcu-timerange');
        await picker.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 30 days$/ }).click();
        for (const r of [line1, tank]) await expect(r).toHaveAttribute('data-span', String(30 * DAY));
        // The embedded tile's configuration allows 7 days: it shows the latest 7.
        await expect(plantTile).toHaveAttribute('data-span', String(7 * DAY));
        // And says so, not the group's "Last 30 days".
        await expect(plantTile.getByTestId('pcu-range-tag')).toHaveText('Last 7 days, limited by configuration');
        await expect(plantTile).toHaveAttribute('data-live', 'true');
        // Its next live tick (once a minute at this span) keeps to it, and the gateway reads it.
        await expect(tank.getByTestId('pcu-loading')).toHaveText('');
        const end = await plantTile.getAttribute('data-end');
        await page.clock.fastForward(60_000);
        await expect.poll(() => plantTile.getAttribute('data-end')).not.toBe(end);
        await expect(plantTile).toHaveAttribute('data-span', String(7 * DAY));
        await expect(plantTile).not.toContainText('longer than');
        await expect(plantTile.locator('.pcu-legend__error')).toHaveCount(0);
        // A zoom in the group and Back: the others get the 30 days again, the tile its 7.
        await boxZoom(page, tank, 0.85, 0.95);
        await expect.poll(() => range(plantTile)).toEqual(await range(tank));
        await tank.getByTestId('pcu-back').click();
        await expect(tank).toHaveAttribute('data-span', String(30 * DAY));
        await expect(line1).toHaveAttribute('data-span', String(30 * DAY));
        await expect(plantTile).toHaveAttribute('data-span', String(7 * DAY));
    });
});

test('a Time Range longer than its chart allows: the chart shows its last 7 days, its group the whole range', async ({ page }) => {
    // /limited: a 7-day chart follows the Time Range, the only one of its group that does.
    await openChart(page, '/limited');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const [week, free] = [roots.nth(0), roots.nth(1)];
    await expect(week).toHaveAttribute('data-span', String(8 * 3600_000));
    const picker = page.getByTestId('pcu-timerange');
    await picker.getByTestId('pcu-range').click();
    await page.getByTestId('pcu-tp-quick-item').filter({ hasText: /^Last 30 days$/ }).click();
    await expect(week).toHaveAttribute('data-span', String(7 * 86_400_000));
    await expect(week).toHaveAttribute('data-live', 'true');
    await expect(free).toHaveAttribute('data-span', String(30 * 86_400_000));
    await expect(free).toHaveAttribute('data-live', 'true');
    // The Time Range keeps what was picked.
    await expect(picker.getByTestId('pcu-range-label')).toHaveText('Last 30 days');
});

test('a chart with a range of its own that says the Time Range\'s From and To does not move the Time Range', async ({ page }) => {
    // The sample's /ownrange page: a Time Range above a chart bound to it and a chart whose own
    // range is "now-8h" to "now" too.
    await openChart(page, '/ownrange');
    const roots = page.getByTestId('pcu-root');
    await expect(roots).toHaveCount(2, { timeout: 60_000 });
    const [bound, own] = [roots.nth(0), roots.nth(1)];
    for (const r of [bound, own]) await expect(r.getByTestId('pcu-plot')).toBeVisible();
    const picker = page.getByTestId('pcu-timerange');
    await expect(picker.getByTestId('pcu-range-label')).toHaveText('Last 8 hours');
    await boxZoom(page, own, 0.4, 0.7);
    await expect(own).toHaveAttribute('data-live', 'false');
    // (Given time to write back, were it to: the Time Range and the bound chart stay.)
    await page.waitForTimeout(1500);
    await expect(picker.getByTestId('pcu-range-label')).toHaveText('Last 8 hours');
    await expect(bound).toHaveAttribute('data-live', 'true');
    await expect(bound).toHaveAttribute('data-span', String(8 * 3600_000));
    // A zoom in the bound chart is written back to its Time Range; the other chart keeps its own zoom.
    const ownZoom = await range(own);
    await boxZoom(page, bound, 0.2, 0.5);
    await expect(picker.getByTestId('pcu-range-label')).toHaveText(await bound.getByTestId('pcu-range-label').innerText());
    await expect(picker.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
    expect(await range(own)).toEqual(ownZoom);
});

test.describe('a group whose Time Range is in another zone than its charts', () => {
    test.use({ timezoneId: 'UTC' });

    test('a fixed range given in UTC, its zone changed to Brussels alone: From and To read again there, the value written in it', async ({ page }) => {
        const { line1 } = await charts(page);
        const timeRange = (write: Record<string, string>) => page.evaluate((w) => {
            const client = (window as any).__client;
            const find = (x: any): any => {
                if (!x) return null;
                if (String(x.def?.type ?? '') === 'mustrysolutions.powerchartultra.timerange') return x;
                for (const k of x.childComponents ? [...x.childComponents] : []) {
                    const f = find(k);
                    if (f) return f;
                }
                return null;
            };
            const tr = [...client.page.views.values()].map((v: any) => find(v.root)).find((x: any) => !!x);
            for (const [k, v] of Object.entries(w)) tr.props.write(k, v);
            const v = JSON.parse(JSON.stringify(tr.props.read('value') ?? {}));
            return { from: v.from as string, timeZone: v.timeZone as string, start: v.start as number, end: v.end as number };
        }, write);
        const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
        await timeRange({ timeZone: 'UTC', from: `${day} 08:00:00`, to: `${day} 16:00:00` });
        await expect.poll(async () => (await timeRange({})).start).toBe(Date.parse(`${day}T08:00:00Z`));
        await expect(line1).toHaveAttribute('data-start', new RegExp(`^${day}[ T]08:00`));
        // Only the zone: 08:00 in Brussels (UTC+1 in winter) is 07:00 UTC; the value says the zone and the chart follows.
        await timeRange({ timeZone: 'Europe/Brussels' });
        await expect.poll(async () => timeRange({})).toEqual({ from: `${day} 08:00:00`, timeZone: 'Europe/Brussels',
            start: Date.parse(`${day}T07:00:00Z`), end: Date.parse(`${day}T15:00:00Z`) });
        await expect(line1).toHaveAttribute('data-start', new RegExp(`^${day}[ T]07:00`));
    });

    test('an expression from a Time Range in India starts at the same instant on the bound chart and the unbound one, also as the clock moves', async ({ page }) => {
        const { line1, tank } = await charts(page);
        // The Time Range in Kolkata (UTC+5:30), whose hours start at half past in UTC; the charts in UTC.
        const wrote = await page.evaluate(() => {
            const client = (window as any).__client;
            const kids = (x: any): any[] => (x?.childComponents ? [...x.childComponents] : []);
            const find = (x: any): any => {
                if (!x) return null;
                if (String(x.def?.type ?? '') === 'mustrysolutions.powerchartultra.timerange') return x;
                for (const k of kids(x)) {
                    const f = find(k);
                    if (f) return f;
                }
                return null;
            };
            const tr = [...client.page.views.values()].map((v: any) => find(v.root)).find((x: any) => !!x);
            if (!tr) return false;
            tr.props.write('timeZone', 'Asia/Kolkata');
            return tr.props.read('timeZone') === 'Asia/Kolkata';
        });
        expect(wrote).toBe(true);
        const picker = page.getByTestId('pcu-timerange');
        await picker.getByTestId('pcu-range').click();
        if (!(await page.getByTestId('pcu-tp-from').isVisible())) await page.getByTestId('pcu-tp-mode').click();
        await page.getByTestId('pcu-tp-from').fill('now/h');
        await page.getByTestId('pcu-tp-to').fill('now');
        await page.getByTestId('pcu-tp-apply').click();
        await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
        await expect(line1).toHaveAttribute('data-start', /:30:00$/);
        await expect(tank).toHaveAttribute('data-start', await line1.getAttribute('data-start') ?? '');
        // (A span under an hour moves on every few seconds: the unbound chart keeps Kolkata's hour.)
        const start = await tank.getAttribute('data-start');
        const end = await tank.getAttribute('data-end');
        await expect.poll(() => tank.getAttribute('data-end'), { timeout: 20_000 }).not.toBe(end);
        await expect(tank).toHaveAttribute('data-start', start ?? '');
        expect(await tank.getAttribute('data-start')).toBe(await line1.getAttribute('data-start'));
    });

    test('an expression from a UTC chart keeps its zone on a Time Range in India: as reflected, as it ticks and in its value', async ({ page }) => {
        const { line1, tank } = await charts(page);
        // The Time Range in Kolkata (UTC+5:30), whose hours start at half past in UTC; the charts in UTC.
        const timeRange = (zone?: string) => page.evaluate((z) => {
            const client = (window as any).__client;
            const find = (x: any): any => {
                if (!x) return null;
                if (String(x.def?.type ?? '') === 'mustrysolutions.powerchartultra.timerange') return x;
                for (const k of x.childComponents ? [...x.childComponents] : []) {
                    const f = find(k);
                    if (f) return f;
                }
                return null;
            };
            const tr = [...client.page.views.values()].map((v: any) => find(v.root)).find((x: any) => !!x);
            if (z) tr.props.write('timeZone', z);
            const v = JSON.parse(JSON.stringify(tr.props.read('value') ?? {}));
            return { from: v.from as string, timeZone: v.timeZone as string, start: v.start as number };
        }, zone);
        await timeRange('Asia/Kolkata');
        await expect.poll(async () => (await timeRange()).timeZone).toBe('Asia/Kolkata');
        // "This hour so far" picked in the unbound chart: UTC's hour, on the hour.
        await tank.getByTestId('pcu-range').click();
        if (!(await page.getByTestId('pcu-tp-from').isVisible())) await page.getByTestId('pcu-tp-mode').click();
        await page.getByTestId('pcu-tp-from').fill('now/h');
        await page.getByTestId('pcu-tp-to').fill('now');
        await page.getByTestId('pcu-tp-apply').click();
        await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
        await expect(tank).toHaveAttribute('data-start', /:00:00$/);
        await expect(line1).toHaveAttribute('data-start', await tank.getAttribute('data-start') ?? '');
        // The Time Range takes it on in UTC, and keeps UTC's hour after its next ticks (every 10 s),
        // not Kolkata's, which starts at half past.
        await expect.poll(async () => (await timeRange()).timeZone, { timeout: 15_000 }).toBe('UTC');
        const first = await timeRange();
        expect(first.from).toBe('now/h');
        expect(new Date(first.start).getUTCMinutes()).toBe(0);
        await page.waitForTimeout(21_000);
        const later = await timeRange();
        expect(later.timeZone).toBe('UTC');
        // (The same hour; the reflected start may carry the chart's milliseconds.)
        expect(Math.abs(later.start - first.start)).toBeLessThan(1000);
        await expect(line1).toHaveAttribute('data-start', /:00:00$/);
        // (Both labels tick with the time, each on its own clock: compared together until they agree.
        // In the first hour of a UTC day the UTC chart names this hour "Today so far", which a Time
        // Range in Kolkata, whose day started at half past six the evening before, does not: not compared then.)
        if (new Date().getUTCHours() !== 0) await expect(async () => {
            expect(await page.getByTestId('pcu-timerange').getByTestId('pcu-range-label').innerText())
                .toBe(await line1.getByTestId('pcu-range-label').innerText());
        }).toPass({ timeout: 15_000 });
    });
});

test.describe('what a Time Range writes for its bindings', () => {
    test.use({ timezoneId: 'UTC' });

    test('a fixed range to the millisecond, then Live on its 90 s: now-90s, never rounded to minutes, and the bound chart shows 90 s', async ({ page }) => {
        const { line1 } = await charts(page);
        const value = () => page.evaluate(() => {
            const client = (window as any).__client;
            const find = (x: any): any => {
                if (!x) return null;
                if (String(x.def?.type ?? '') === 'mustrysolutions.powerchartultra.timerange') return x;
                for (const k of x.childComponents ? [...x.childComponents] : []) {
                    const f = find(k);
                    if (f) return f;
                }
                return null;
            };
            const tr = [...client.page.views.values()].map((v: any) => find(v.root)).find((x: any) => !!x);
            const v = JSON.parse(JSON.stringify(tr.props.read('value') ?? {}));
            return { from: v.from as string, to: v.to as string, live: v.live as boolean };
        });
        const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
        const picker = page.getByTestId('pcu-timerange');
        await picker.getByTestId('pcu-range').click();
        if (!(await page.getByTestId('pcu-tp-from').isVisible())) await page.getByTestId('pcu-tp-mode').click();
        await page.getByTestId('pcu-tp-from').fill(`${day} 08:00:00.250`);
        await page.getByTestId('pcu-tp-to').fill(`${day} 08:01:30.250`);
        await page.getByTestId('pcu-tp-apply').click();
        await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
        await expect.poll(value).toEqual({ from: `${day} 08:00:00.250`, to: `${day} 08:01:30.250`, live: false });
        await expect(line1).toHaveAttribute('data-span', '90000');
        await picker.getByTestId('pcu-live').click();
        await expect.poll(value).toEqual({ from: 'now-90s', to: 'now', live: true });
        await expect(line1).toHaveAttribute('data-live', 'true');
        await expect(line1).toHaveAttribute('data-span', '90000');
    });
});
