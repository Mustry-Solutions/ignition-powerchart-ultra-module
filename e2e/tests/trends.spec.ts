import { encodeStateForTest } from './state';
import { expect, fromText, openChart, openTab, plots, preset, setRange, signIn, spanMs, test, toggleTag } from './helpers';

test.describe('trend basics', () => {
    test('opens with raw history, units in the legend and a 24-hour time axis', async ({ page }) => {
        await openChart(page);
        const legend = page.getByTestId('pcu-legend');
        await expect(legend.getByText('Line1/Flow')).toBeVisible();
        await expect(legend).toContainText('m³/h');
        await expect(legend).toContainText('bar');
        await openTab(page, 'pens');
        await expect(page.getByTestId('pcu-pen').first()).toContainText(/points?, raw/);
        expect(await fromText(page)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'true');
    });

    test('a reload in the same tab loads the data again', async ({ page }) => {
        await openChart(page);
        for (let i = 0; i < 2; i++) {
            await page.reload();
            await openChart(page, page.url().replace(/^.*\/powerchart/, ''));
            await openTab(page, 'pens');
            await expect(page.getByTestId('pcu-pen').first()).toContainText(/[1-9][\d,]* points?/);
        }
    });

    test('tag browser: search, on-chart mark, add and remove', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-search').fill('tank level');
        const hit = page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Tank/Level"]');
        await expect(hit).toBeVisible();
        await expect(hit).toHaveAttribute('aria-pressed', 'false');
        await hit.click();
        await expect(hit).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
        await page.getByTestId('pcu-search').fill('');
        await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Line1"]').click();
        const flow = page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Line1/Flow"]');
        await expect(flow).toHaveAttribute('aria-pressed', 'true');
        // A click on a tag already on the chart leaves it there; unticking takes it off.
        await flow.click();
        await expect(page.getByTestId('pcu-legend')).toContainText('Line1/Flow');
        await flow.getByTestId('pcu-tag-check').click();
        await expect(page.getByTestId('pcu-legend')).not.toContainText('Line1/Flow');
    });

    test('box zoom, back, reset; presets and live', async ({ page }) => {
        await openChart(page);
        const before = await fromText(page);
        const plot = await page.getByTestId('pcu-plot').boundingBox();
        await page.mouse.move(plot!.x + plot!.width * 0.3, plot!.y + plot!.height * 0.5);
        await page.mouse.down();
        await page.mouse.move(plot!.x + plot!.width * 0.5, plot!.y + plot!.height * 0.5, { steps: 6 });
        await page.mouse.up();
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
        await expect(page.getByTestId('pcu-back')).toBeEnabled();
        expect(await fromText(page)).not.toBe(before);
        await page.getByTestId('pcu-back').click();
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'true');
        await preset(page, '1h');
        await expect(page.getByTestId('pcu-range-label')).toHaveText('Last 1 hour');
        await page.getByTestId('pcu-live').click();
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
        await page.getByTestId('pcu-live').click();
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'true');
    });

    test('the drag tools are one control of three segments, the one in use checked; a middle-button drag pans with either', async ({ page }) => {
        await openChart(page);
        const zoom = page.getByTestId('pcu-tool-zoom');
        const pan = page.getByTestId('pcu-tool-pan');
        await expect(zoom).toHaveAttribute('aria-checked', 'true');
        await expect(pan).toHaveAttribute('aria-checked', 'false');
        await pan.click();
        await expect(pan).toHaveAttribute('aria-checked', 'true');
        await expect(zoom).toHaveAttribute('aria-checked', 'false');
        await zoom.click();
        await expect(zoom).toHaveAttribute('aria-checked', 'true');
        // With box zoom in use, the middle button moves the time, keeps the span and pins no trace.
        const span = await spanMs(page);
        const before = await fromText(page);
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        await page.mouse.move(plot.x + plot.width * 0.4, plot.y + plot.height * 0.5);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5, { steps: 6 });
        await page.mouse.up({ button: 'middle' });
        await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
        await expect.poll(() => fromText(page)).not.toBe(before);
        expect(await spanMs(page)).toBe(span);
        await expect(page.getByTestId('pcu-back')).toBeEnabled();
        await expect(page.locator('.pcu-trace--pinned')).toHaveCount(0);
        // A middle click without a drag changes nothing.
        const after = await fromText(page);
        await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5, { button: 'middle' });
        await page.waitForTimeout(500);
        expect(await fromText(page)).toBe(after);
        await expect(page.locator('.pcu-trace--pinned')).toHaveCount(0);
    });

    test('wheel zoom changes the span, span lock keeps it', async ({ page }) => {
        await openChart(page);
        await page.getByTestId('pcu-live').click();
        const plot = await page.getByTestId('pcu-plot').boundingBox();
        await page.mouse.move(plot!.x + plot!.width * 0.5, plot!.y + plot!.height * 0.5);
        const before = await fromText(page);
        await page.mouse.wheel(0, -300);
        await expect.poll(() => fromText(page)).not.toBe(before);
        await page.getByTestId('pcu-range').click();
        await page.getByTestId('pcu-spanlock').check();
        await page.keyboard.press('Escape');
        const span = await spanMs(page);
        await page.mouse.move(plot!.x + plot!.width * 0.5, plot!.y + plot!.height * 0.5);
        await page.mouse.wheel(0, -300);
        await page.waitForTimeout(500);
        expect(await spanMs(page)).toBe(span);
    });

    test('x-trace shows each pen in its unit and stays at its time', async ({ page }) => {
        await openChart(page);
        const plot = await page.getByTestId('pcu-plot').boundingBox();
        await page.mouse.click(plot!.x + plot!.width * 0.5, plot!.y + plot!.height * 0.4);
        const boxes = page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]');
        await expect(boxes).toHaveCount(2);
        await expect(boxes.filter({ hasText: 'Line1/Flow' })).toContainText('m³/h');
        await expect(boxes.filter({ hasText: 'Line1/Pressure' })).toContainText('bar');
        const time = await page.locator('.pcu-trace--pinned .pcu-trace__label').innerText();
        expect(time).toMatch(/\d{2}:\d{2}:\d{2}/);
        // Panning moves the trace with its timestamp.
        const x0 = (await page.locator('.pcu-trace--pinned .pcu-trace__line').boundingBox())!.x;
        await page.keyboard.down('Shift');
        await page.mouse.move(plot!.x + plot!.width * 0.6, plot!.y + plot!.height * 0.6);
        await page.mouse.down();
        await page.mouse.move(plot!.x + plot!.width * 0.75, plot!.y + plot!.height * 0.6, { steps: 5 });
        await page.mouse.up();
        await page.keyboard.up('Shift');
        await expect.poll(async () => (await page.locator('.pcu-trace--pinned .pcu-trace__line').boundingBox())!.x)
            .toBeGreaterThan(x0 + 50);
        await expect(page.locator('.pcu-trace--pinned .pcu-trace__label')).toHaveText(time);
    });

    test('boolean and string pens are step lanes with text; stack splits units', async ({ page }) => {
        await openChart(page);
        await toggleTag(page, '[default]PowerChartDemo/Line1/Mode');
        await toggleTag(page, '[default]PowerChartDemo/Line1/PumpRunning');
        await expect(page.getByTestId('pcu-legend')).toContainText('Line1/Mode');
        await expect(page.getByTestId('pcu-legend')).toContainText('Line1/PumpRunning');
        const plot = await page.getByTestId('pcu-plot').boundingBox();
        await page.mouse.click(plot!.x + plot!.width * 0.5, plot!.y + plot!.height * 0.3);
        await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: 'Line1/Mode' }))
            .toContainText(/Auto|Manual|Cleaning/);
        await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: 'Line1/PumpRunning' }))
            .toContainText(/True|False/);
        await plots(page, 'unit');
        await expect(page.getByTestId('pcu-plots')).toContainText('2 plots');
    });

    test('a long range is aggregated to the chart width with a band; no data says so', async ({ page }) => {
        await openChart(page);
        await preset(page, '30d');
        await openTab(page, 'pens');
        await expect(page.getByTestId('pcu-pen').first()).toContainText('aggregated to the chart width');
        // Ten years ago there is nothing.
        await page.getByTestId('pcu-live').click();
        await setRange(page, '2016-01-01 00:00:00', '2016-01-02 00:00:00');
        await expect(page.getByTestId('pcu-nodata')).toBeVisible();
    });

    test('mobile width: the panel overlays the chart and closes', async ({ page }) => {
        await page.setViewportSize({ width: 420, height: 800 });
        await openChart(page);
        // A phone opens on the chart; the panel opens over it and closes again.
        await expect(page.locator('.pcu-panel')).toHaveCount(0);
        await page.getByTestId('pcu-panel-toggle').click();
        await expect(page.locator('.pcu-main--narrow')).toBeVisible();
        await page.getByLabel('Close the side panel').click();
        await expect(page.locator('.pcu-panel')).toHaveCount(0);
        await expect(page.getByTestId('pcu-legend')).toContainText('Line1/Flow');
    });
});

test('x-trace values stay on screen on a phone, also near the left edge', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const root = '[default]PowerChartDemo/';
    await openChart(page, `/trends#pcu=${encodeStateForTest([root + 'Line1/Flow', root + 'Line1/Pressure'])}`);
    if (await page.getByLabel('Close the side panel').isVisible()) await page.getByLabel('Close the side panel').click();
    const plot = page.getByTestId('pcu-plot');
    const width = (await plot.boundingBox())!.width;
    for (const dx of [0.25, 0.5, 0.92]) {
        await plot.click({ position: { x: width * dx, y: 120 } });
        // (On a phone a pinned trace's values are in the readout under the chart.)
        const boxes = page.getByTestId('pcu-readout-row');
        await expect(boxes).toHaveCount(2);
        await expect(boxes.first().getByTestId('pcu-readout-value')).toHaveText(/[\d,.]+ m³\/h/);
        const rects = await boxes.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right]));
        for (const [left, right] of rects) {
            expect(left).toBeGreaterThanOrEqual(0);
            expect(right).toBeLessThanOrEqual(360);
        }
    }
});

/**
 * Every pinned trace's values and time badge: inside the canvas width, not overlapping
 * another trace's, values not cut, boxes in the plot not beside another trace's line, and
 * every time badge (with its remove button) in view.
 */
async function checkTraces(page: import('@playwright/test').Page, width: number) {
    await page.mouse.move(1, 1);
    // (A chart taller than the screen scrolls: its time axis at the end.)
    await page.getByTestId('pcu-canvas').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const traces = await page.locator('.pcu-trace--pinned').evaluateAll((els) => {
        const canvas = document.querySelector('.pcu-canvas')!.getBoundingClientRect();
        const lines = els.map((el) => el.querySelector('.pcu-trace__line')!.getBoundingClientRect().left);
        return els.map((el, i) => ({
            line: lines[i],
            others: lines.filter((_, j) => j !== i),
            canvasBottom: canvas.bottom,
            axisTop: el.querySelector('.pcu-trace__line')!.getBoundingClientRect().top
                + Math.min(...els.map((e) => e.querySelector('.pcu-trace__line')!.getBoundingClientRect().height)),
            badge: el.querySelector('.pcu-trace__time')!.getBoundingClientRect().toJSON(),
            boxes: [...el.querySelectorAll('.pcu-trace__box')].map((b) => {
                const v = b.querySelector('.pcu-trace__value') as HTMLElement;
                return { ...b.getBoundingClientRect().toJSON(), cut: v.scrollWidth > v.clientWidth + 1 };
            })
        }));
    });
    expect(traces.length).toBeGreaterThan(1);
    const rects = (t: typeof traces[number]) => [t.badge, ...t.boxes];
    traces.forEach((t, i) => {
        expect(t.badge.bottom).toBeLessThanOrEqual(t.canvasBottom + 0.5);
        for (const r of rects(t)) {
            expect(r.left).toBeGreaterThanOrEqual(-0.5);
            expect(r.right).toBeLessThanOrEqual(width + 0.5);
        }
        for (const b of t.boxes) {
            expect(b.cut).toBe(false);
            if (b.bottom <= t.axisTop) for (const x of t.others) expect(x > b.left + 0.5 && x < b.right - 0.5).toBe(false);
        }
        traces.forEach((o, j) => {
            if (j === i) return;
            for (const r of rects(t)) for (const q of rects(o)) {
                expect(r.left < q.right - 0.5 && q.left < r.right - 0.5 && r.top < q.bottom - 0.5 && q.top < r.bottom - 0.5).toBe(false);
            }
        });
    });
}

test('pinned x-traces close together keep every value readable', async ({ page }) => {
    const root = '[default]PowerChartDemo/';
    const six = ['Line1/Flow', 'Line1/Pressure', 'Line1/Temperature', 'Tank/Level', 'Line1/Mode', 'Line1/PumpRunning'].map((p) => root + p);
    await openChart(page, `/trends#pcu=${encodeStateForTest(six)}`);
    const plot = page.getByTestId('pcu-plot');
    await expect(page.getByTestId('pcu-legend')).toContainText('Line1/Flow');
    const width = (await plot.boundingBox())!.width;
    await plot.click({ position: { x: width * 0.5, y: 150 } });
    await plot.click({ position: { x: width * 0.5 + 30, y: 150 }, modifiers: ['Alt'] });
    await plot.click({ position: { x: width * 0.5 + 60, y: 150 }, modifiers: ['Alt'] });
    await expect(page.locator('.pcu-trace--pinned')).toHaveCount(3);
    await checkTraces(page, (await page.getByTestId('pcu-canvas').boundingBox())!.width + (await page.getByTestId('pcu-canvas').boundingBox())!.x);
    // Moving the pointer over the chart leaves the pinned values where they are. (Live paused first:
    // a live hour moves on a pixel every few seconds, and the pinned values with it.)
    await page.getByTestId('pcu-live').click();
    await expect(page.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.pcu-trace--pinned')).toHaveCount(3);
    const pinnedBoxes = () => page.locator('.pcu-trace--pinned .pcu-trace__box').evaluateAll((els) =>
        els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }));
    await page.mouse.move(1, 1);
    const still = await pinnedBoxes();
    const pb = (await plot.boundingBox())!;
    for (let f = 0.1; f < 0.95; f += 0.05) {
        await page.mouse.move(pb.x + pb.width * f, pb.y + 200);
        expect(await pinnedBoxes()).toEqual(still);
    }

    // On a phone: three spread out, then four close together.
    await page.setViewportSize({ width: 390, height: 800 });
    if (await page.getByLabel('Close the side panel').isVisible()) await page.getByLabel('Close the side panel').click();
    const w2 = (await plot.boundingBox())!.width;
    await plot.click({ position: { x: w2 * 0.2, y: 120 } });
    for (const f of [0.5, 0.8]) await plot.click({ position: { x: w2 * f, y: 120 }, modifiers: ['Alt'] });
    await expect(page.locator('.pcu-trace--pinned')).toHaveCount(3);
    await checkTraces(page, 390);
    await page.setViewportSize({ width: 360, height: 740 });
    const w3 = (await plot.boundingBox())!.width;
    await plot.click({ position: { x: w3 * 0.3, y: 120 } });
    for (const f of [0.45, 0.6, 0.75]) await plot.click({ position: { x: w3 * f, y: 120 }, modifiers: ['Alt'] });
    await expect(page.locator('.pcu-trace--pinned')).toHaveCount(4);
    await checkTraces(page, 360);
});

test('a live chart appends values without querying history again', async ({ page }) => {
    const history: number[] = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        if (String(f.payload).includes('"op":"history"')) history.push(Date.now());
    }));
    await openChart(page, '/restricted');
    await expect(page.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'true');
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').first()).toContainText(/points?/);
    // Once loaded, ticks and live values must not bring a new history read.
    await page.waitForTimeout(2000);
    const before = history.length;
    await page.waitForTimeout(10_000);
    expect(history.length - before).toBe(0);
});

test('many stacked pens on a phone scroll, with the time axis reachable', async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 480 });
    const root = '[default]PowerChartDemo/';
    const state = encodeStateForTest(['Line1/Flow', 'Line1/Pressure', 'Line1/Temperature', 'Line2/Flow', 'Line2/Pressure',
        'Tank/Level', 'Line1/Mode', 'Line1/PumpRunning'].map((p) => root + p));
    await openChart(page, `/trends#pcu=${state}`);
    await plots(page, 'unit');
    const canvas = page.getByTestId('pcu-canvas');
    await expect.poll(() => canvas.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(50);
    // Scrolled to the end, the bottom of the chart (the time axis) is in view.
    await canvas.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const box = await canvas.boundingBox();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    expect(plot!.y + plot!.height).toBeLessThanOrEqual(box!.y + box!.height + 2);
});

test('going back to now from yesterday reads the hours in between', async ({ page }) => {
    await openChart(page);
    await page.getByTestId('pcu-live').click();
    await expect(page.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
    // Eight hours ending yesterday at noon.
    const yesterday = new Date(Date.now() - 86_400_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const day = `${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}`;
    await setRange(page, `${day} 04:00:00`, `${day} 12:00:00`);
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').first()).toContainText(/[1-9][\d,]{2,} points?/);
    await page.getByTestId('pcu-live').click();
    // Eight hours of one-minute history, not one value from yesterday drawn across the gap.
    await expect.poll(async () => {
        const text = await page.getByTestId('pcu-pen').first().textContent() ?? '';
        return Number((/([\d,]+) points?/.exec(text)?.[1] ?? '0').replace(/,/g, ''));
    }, { timeout: 20_000 }).toBeGreaterThan(400);
});

test('a live chart refreshes its alarms on their own, without reading history again', async ({ page }) => {
    test.setTimeout(90_000);
    const ops: Array<{ op: string; at: number }> = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        const m = /"op":"(history|alarms)"/.exec(String(f.payload));
        if (m) ops.push({ op: m[1], at: Date.now() });
    }));
    const state = encodeStateForTest(['[default]PowerChartDemo/Tank/Level']);
    await openChart(page, `/trends#pcu=${state}`);
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-alarms').click();
    await expect(page.getByTestId('pcu-alarm-count')).toBeVisible();
    await page.waitForTimeout(2000);
    const from = Date.now();
    await page.waitForTimeout(36_000);
    const later = ops.filter((o) => o.at >= from);
    expect(later.filter((o) => o.op === 'alarms').length).toBeGreaterThanOrEqual(1);
    expect(later.filter((o) => o.op === 'history').length).toBe(0);
});

test('slices without stored values are left out, not drawn as numbers', async ({ page }) => {
    await openChart(page);
    // A year of which only the last month has demo history: about a twelfth of the slices.
    await setRange(page, 'now-1y', 'now');
    await openTab(page, 'pens');
    const pen = page.getByTestId('pcu-pen').first();
    await expect(pen).toContainText('aggregated to the chart width');
    const n = Number((/([\d,]+) points?/.exec(await pen.textContent() ?? '')?.[1] ?? '0').replace(/,/g, ''));
    expect(n).toBeGreaterThan(20);
    expect(n).toBeLessThan(300);
});

test('a sensor fault shows as bad quality in an aggregated month view too', async ({ page }) => {
    const bad: string[] = [];
    page.on('websocket', (ws) => ws.on('framereceived', (f) => {
        const s = String(f.payload).replace(/\s+/g, '');
        // (The pen's own answer: a quick line's slice marked bad is no evidence of the fault.)
        if (s.includes('"mode":"agg"') && !s.includes('"provisional":true') && /"q":\[[^\]]*2/.test(s)) bad.push(s);
    }));
    // Line 2 had a two-hour fault three days ago (demo data), stored as bad quality.
    await openChart(page, `/trends#pcu=${encodeStateForTest(['[default]PowerChartDemo/Line2/Flow'])}`);
    await preset(page, '30d');
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').first()).toContainText('aggregated to the chart width');
    await expect.poll(() => bad.length).toBeGreaterThan(0);
});

/** Whether the gateway under test reads each aggregate of a wide read on its own (before 8.3.3, `HistoryService.aggregatesApart`). */
function aggregatesApart(): boolean {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(process.env.IGNITION_VERSION ?? '8.3.6');
    return !!m && +m[1] === 8 && +m[2] === 3 && +m[3] < 3;
}

test('a long fixed range draws a quick line first, then the line with its quality', async ({ page }) => {
    // The pen's own answer to the read its quick line came for (the same load, read and pen) held
    // back, with everything after it, until the quick line has been looked at.
    const gate = { quick: null as { loadId: string; seq: number } | null, holding: false, held: [] as Array<string | Buffer>,
        final: '', release: () => {} };
    await page.routeWebSocket(/\/system\/pws\//, (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((m) => server.send(m));
        gate.release = () => {
            gate.holding = false;
            for (const m of gate.held.splice(0)) ws.send(m);
        };
        server.onMessage((m) => {
            const s = String(m).replace(/\s+/g, '').replace(/\\/g, '');
            const q = gate.quick;
            if (!gate.holding && q && s.includes(`"loadId":"${q.loadId}"`) && new RegExp(`"seq":${q.seq}[,}]`).test(s) && s.includes('"key":"p1"')
                && s.includes('"t":[') && !s.includes('"provisional":true')) {
                gate.holding = true;
                gate.final = s;
            }
            if (gate.holding) {
                gate.held.push(m);
                return;
            }
            if (!q && s.includes('"provisional":true') && s.includes('"key":"p1"')) {
                gate.quick = { loadId: /"loadId":"([^"]+)"/.exec(s)![1], seq: Number(/"seq":(\d+)/.exec(s)![1]) };
            }
            ws.send(m);
        });
    });
    // Line 2's two-hour fault three days ago (demo data), on a range that is not live.
    await openChart(page, `/trends#pcu=${encodeStateForTest(['[default]PowerChartDemo/Line2/Flow'])}`);
    await setRange(page, 'now-30d', 'now-1d');
    if (aggregatesApart()) {
        // A gateway before 8.3.3 reads each aggregate on its own: no quick line, the line in one step.
        await openTab(page, 'pens');
        await expect(page.getByTestId('pcu-pen').first()).toContainText('aggregated to the chart width');
        expect(gate.quick).toBeNull();
        await expect(page.getByTestId('pcu-plot')).not.toHaveAttribute('data-provisional', /.*/);
        return;
    }
    await expect.poll(() => gate.holding, { timeout: 30_000 }).toBe(true);
    // Drawn lighter at once while the pen still loads.
    const plot = page.getByTestId('pcu-plot');
    await expect(plot).toHaveAttribute('data-provisional', 'p1');
    await expect(page.getByTestId('pcu-legend-loading')).toHaveCount(1);
    // (The quick line carries no share of good: the fault is told by the line after it.)
    expect(gate.final).toMatch(/"q":\[[^\]]*2/);
    gate.release();
    await expect(plot).not.toHaveAttribute('data-provisional', /.*/);
    await expect(page.getByTestId('pcu-legend-loading')).toHaveCount(0);
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').first()).toContainText('aggregated to the chart width');
});

test('a bad value stored once and held shows as bad in an aggregated month view', async ({ page }) => {
    const bad: string[] = [];
    page.on('websocket', (ws) => ws.on('framereceived', (f) => {
        const s = String(f.payload).replace(/\s+/g, '');
        // (The pen's own answer: a quick line's slice marked bad is no evidence of the fault.)
        if (s.includes('"mode":"agg"') && !s.includes('"provisional":true') && /"q":\[[^\]]*2/.test(s)) bad.push(s);
    }));
    // Line 2 pressure stored one bad sample when its fault began, then nothing for two hours.
    await openChart(page, `/trends#pcu=${encodeStateForTest(['[default]PowerChartDemo/Line2/Pressure'])}`);
    await preset(page, '30d');
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').first()).toContainText('aggregated to the chart width');
    await expect.poll(() => bad.length).toBeGreaterThan(0);
});

test('a range that ends during a held fault ends on bad quality, at the fault', async ({ browser }) => {
    test.setTimeout(90_000);
    const path = '[default]PowerChartDemo/Line2/Pressure';
    const link = (start: number, end: number) => '1.' + Buffer.from(JSON.stringify({
        pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path }], live: false, start, end
    })).toString('base64url');
    const read = async (start: number, end: number) => {
        const page = await browser.newPage();
        const frames: string[] = [];
        page.on('websocket', (ws) => ws.on('framereceived', (f) => {
            const s = String(f.payload).replace(/\s+/g, '');
            // (The pen's own answer: not the quick line a long range draws first, which carries no quality.)
            if (s.includes('"key":"p1"') && s.includes('"t":[') && !s.includes('"provisional":true')) frames.push(s);
        }));
        await openChart(page, `/trends#pcu=${link(start, end)}`);
        await expect.poll(() => frames.length, { timeout: 20_000 }).toBeGreaterThan(0);
        const s = frames[frames.length - 1];
        const t = /"t":\[([^\]]*)\]/.exec(s)![1].split(',').map(Number);
        const q = /"q":\[([^\]]*)\]/.exec(s)?.[1].split(',').map(Number) ?? t.map(() => 0);
        await page.close();
        return { t, q, agg: s.includes('"mode":"agg"') };
    };
    // The demo fault began three days before the demo was set up: find it in raw history.
    const now = Date.now();
    const raw = await read(now - 3 * 86_400_000 - 4 * 3_600_000, now - 3 * 86_400_000 + 4 * 3_600_000);
    const fault = raw.t[raw.q.indexOf(2)];
    expect(fault).toBeGreaterThan(0);
    // Three weeks ending five minutes into it: aggregated, and its last point is the fault.
    const agg = await read(fault + 300_000 - 21 * 86_400_000, fault + 300_000);
    expect(agg.agg).toBe(true);
    expect(agg.q[agg.q.length - 1]).toBe(2);
    expect(agg.t[agg.t.length - 1]).toBe(fault);
});

test('alarms are read again when Back widens the range, without a history read', async ({ page }) => {
    const ops: Array<{ op: string; at: number }> = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        const m = /"op":"(history|alarms)"/.exec(String(f.payload));
        if (m) ops.push({ op: m[1], at: Date.now() });
    }));
    await openChart(page, `/trends#pcu=${encodeStateForTest(['[default]PowerChartDemo/Tank/Level'])}`);
    // A fixed range (going back to live reads the gap by design).
    await page.getByTestId('pcu-live').click();
    await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
    await page.waitForTimeout(1000);
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.move(plot!.x + plot!.width * 0.4, plot!.y + plot!.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(plot!.x + plot!.width * 0.6, plot!.y + plot!.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-alarms').click();
    await expect(page.getByTestId('pcu-alarm-count')).toBeVisible();
    await page.waitForTimeout(1500);
    const from = Date.now();
    await page.getByTestId('pcu-back').click();
    await expect.poll(() => ops.filter((o) => o.at >= from && o.op === 'alarms').length).toBeGreaterThan(0);
    expect(ops.filter((o) => o.at >= from && o.op === 'history').length).toBe(0);
});

test('zooming in after the alarm range error reads alarms again', async ({ page }) => {
    const ops: Array<{ op: string; at: number }> = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        const m = /"op":"(history|alarms)"/.exec(String(f.payload));
        if (m) ops.push({ op: m[1], at: Date.now() });
    }));
    const end = Date.now() - 3_600_000;
    const state = '1.' + Buffer.from(JSON.stringify({ pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6',
        path: '[default]PowerChartDemo/Tank/Level' }], live: false, start: end - 44 * 86_400_000, end, alarms: true }))
        .toString('base64url');
    await openChart(page, `/trends#pcu=${state}`);
    await expect(page.getByTestId('pcu-legend')).toContainText('up to 31 days');
    const from = Date.now();
    // Zoom to about 30 days, as the message asks (not so far that history is read again).
    const g = await page.getByTestId('pcu-plot').boundingBox();
    const left = g!.x + 110;
    const width = g!.width - 170;
    await page.mouse.move(left + width * 0.31, g!.y + g!.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(left + width * 0.985, g!.y + g!.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => ops.filter((o) => o.at >= from && o.op === 'alarms').length).toBeGreaterThan(0);
    await expect(page.getByTestId('pcu-legend')).not.toContainText('up to 31 days');
    await expect(page.getByTestId('pcu-alarm-count')).toBeVisible();
    expect(ops.filter((o) => o.at >= from && o.op === 'history').length).toBe(0);
});

test('switching live off keeps what is on screen, without a history read', async ({ page }) => {
    const ops: Array<{ op: string; at: number }> = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        const m = /"op":"(history)"/.exec(String(f.payload));
        if (m) ops.push({ op: m[1], at: Date.now() });
    }));
    await openChart(page, `/trends#pcu=${encodeStateForTest(['[default]PowerChartDemo/Line1/Flow'])}`);
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').first()).toContainText(/points?/);
    await page.waitForTimeout(5000);
    const count = async () => Number((/([\d,]+) points?/.exec(await page.getByTestId('pcu-pen').first().textContent() ?? '')?.[1] ?? '0').replace(/,/g, ''));
    const before = await count();
    const from = Date.now();
    await page.getByTestId('pcu-live').click();
    await expect(page.getByTestId('pcu-root')).toHaveAttribute('data-live', 'false');
    await page.waitForTimeout(2000);
    expect(ops.filter((o) => o.at >= from).length).toBe(0);
    expect(await count()).toBeGreaterThanOrEqual(before);
});

test('Save says its name in white, in the light and the dark theme', async ({ page }) => {
    await openChart(page);
    await signIn(page, 'alice');
    if (!page.url().includes('/trends')) await openChart(page);
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    const save = page.getByTestId('pcu-save');
    await expect(save).toHaveClass(/pcu-btn--primary/);
    await expect(save).toHaveCSS('color', 'rgb(255, 255, 255)');
    // (Perspective's dark theme, loaded as a session's theme change loads it.)
    await page.evaluate(() => {
        const theme = document.querySelector<HTMLLinkElement>('link[href$="/themes/light.css"]');
        if (theme) theme.href = theme.href.replace('/themes/light.css', '/themes/dark.css');
    });
    await expect(page.locator('link[href$="/themes/dark.css"]')).toHaveCount(1);
    await expect(save).toHaveCSS('color', 'rgb(255, 255, 255)');
});

test('an unsaved chart built before signing in is still there after it', async ({ page }) => {
    await openChart(page);
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
    // (Perspective's sign-in loads the page again without the address's fragment.)
    await signIn(page, 'alice');
    await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(page.getByTestId('pcu-legend')).toContainText('Line1/Flow');
    await expect(page.getByTestId('pcu-save')).toHaveClass(/pcu-btn--primary/);
});

/** The chart writes its link after editing pauses. The initial link already contains pcu. */
function linkedSettings(url: string): { axes?: Record<string, { min: number; max: number }>; pens?: { width?: number; dash?: string }[] } {
    const m = /pcu=1\.([A-Za-z0-9_-]+)/.exec(decodeURIComponent(new URL(url).hash));
    return m ? JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')) : {};
}

test('an axis scaled by typing its Min and Max in the pen\'s settings, kept in the link, and back to automatic', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    const flow = page.getByTestId('pcu-pen-editor');
    // Automatic: the fields empty, the axis's range now in grey.
    await expect(flow.getByTestId('pcu-pen-scale-min')).toHaveValue('');
    await expect(flow.getByTestId('pcu-pen-scale-min')).toHaveAttribute('placeholder', /^-?[\d.]+$/);
    await expect(flow.getByTestId('pcu-pen-scale-help')).toContainText('Automatic');
    // Min above Max is refused with why, and nothing changes.
    await flow.getByTestId('pcu-pen-scale-min').fill('500');
    await flow.getByTestId('pcu-pen-scale-min').press('Enter');
    await expect(flow.getByTestId('pcu-pen-scale-refusal')).toHaveText('Min must be below Max.');
    await expect(page.getByTestId('pcu-axis-auto')).toHaveCount(0);
    await flow.getByTestId('pcu-pen-scale-min').fill('0');
    await flow.getByTestId('pcu-pen-scale-max').fill('300');
    await flow.getByTestId('pcu-pen-scale-max').press('Enter');
    await expect(flow.getByTestId('pcu-pen-scale-refusal')).toHaveCount(0);
    await expect(flow.getByTestId('pcu-pen-scale-help')).toContainText('Set by hand');
    // The axis is scaled by hand, as a drag on it would: its own Automatic on the chart too.
    await expect(page.getByTestId('pcu-axis-auto')).toHaveCount(1);
    await expect(flow.getByTestId('pcu-pen-scale-max')).toHaveValue('300');
    // A link opens with the same scale.
    await expect.poll(() => Object.values(linkedSettings(page.url()).axes ?? {})).toContainEqual({ min: 0, max: 300 });
    const url = page.url();
    await page.goto('about:blank');
    await openChart(page, `/trends${new URL(url).hash}`);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    await expect(flow.getByTestId('pcu-pen-scale-min')).toHaveValue('0');
    await expect(flow.getByTestId('pcu-pen-scale-max')).toHaveValue('300');
    await flow.getByTestId('pcu-pen-scale-auto').click();
    await expect(flow.getByTestId('pcu-pen-scale-min')).toHaveValue('');
    await expect(page.getByTestId('pcu-axis-auto')).toHaveCount(0);
});

test('a pen\'s line width and dash, set in its settings, drawn in the legend and kept in the link', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    const flow = page.getByTestId('pcu-pen-editor');
    await expect(flow.getByTestId('pcu-pen-width')).toHaveValue('2');
    await expect(flow.getByTestId('pcu-pen-dash')).toHaveValue('auto');
    await flow.getByTestId('pcu-pen-width').selectOption('4');
    await flow.getByTestId('pcu-pen-dash').selectOption('dotted');
    const swatch = page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow' }).locator('svg line');
    await expect(swatch).toHaveAttribute('stroke-width', '5');
    await expect(swatch).toHaveAttribute('stroke-dasharray', /\S/);
    // A setting: the chart is changed, and a link opens with it.
    await expect.poll(() => linkedSettings(page.url()).pens?.[0]).toMatchObject({ width: 4, dash: 'dotted' });
    const url = page.url();
    await page.goto('about:blank');
    await openChart(page, `/trends${new URL(url).hash}`);
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Line1/Flow' }).locator('svg line')).toHaveAttribute('stroke-width', '5');
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' }).getByTestId('pcu-pen-edit').click();
    await expect(flow.getByTestId('pcu-pen-dash')).toHaveValue('dotted');
    // Steps of a lane have no line: no width or dash there.
    await flow.getByTestId('pcu-pen-show-as').selectOption('lane');
    await expect(flow.getByTestId('pcu-pen-line')).toHaveCount(0);
});
