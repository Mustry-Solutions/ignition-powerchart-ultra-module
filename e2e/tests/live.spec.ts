import { expect, needsTimescale, openChart, test } from './helpers';

/** Every request op a frame carries (Perspective puts several messages in one frame). */
const opsIn = (payload: string): string[] => [...payload.matchAll(/"op":\s*"([a-zA-Z.]+)"/g)].map((m) => m[1]);

test('after the network drops for a while, the live chart reads the missed time once and goes on live', async ({ page, context }) => {
    test.setTimeout(120_000);
    const sent: Array<{ op: string; at: number }> = [];
    const live: Array<{ n: number; at: number }> = [];
    page.on('websocket', (ws) => {
        ws.on('framesent', (f) => opsIn(String(f.payload)).forEach((op) => sent.push({ op, at: Date.now() })));
        ws.on('framereceived', (f) => {
            const p = String(f.payload);
            if (!p.includes('"eventName": "live"') && !p.includes('"eventName":"live"')) return;
            const m = /"n":\s*(\d+)/.exec(p);
            if (m) live.push({ n: Number(m[1]), at: Date.now() });
        });
    });
    await openChart(page, '/trends');
    // Live messages are numbered, one after the other, at least every few seconds.
    await expect.poll(() => live.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    expect(live[1].n).toBe(live[0].n + 1);
    await context.setOffline(true);
    await page.waitForTimeout(25_000);
    const back = Date.now();
    await context.setOffline(false);
    // Messages come again, and the history of the range is read again once.
    await expect.poll(() => live.filter((l) => l.at >= back).length, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => sent.filter((s) => s.at >= back && s.op === 'history').length, { timeout: 10_000 }).toBe(1);
    // Observe another real live batch beyond the duplicate-read window.
    const until = Date.now() + 8000;
    await expect.poll(() => live.some((l) => l.at >= until)).toBe(true);
    expect(sent.filter((s) => s.at >= back && s.op === 'history').length).toBe(1);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
});

test('the responsive sample subscribes for delivery on changes and receives live points', async ({ page }) => {
    needsTimescale();
    const intervals: number[] = [];
    const arrivalMs: number[] = [];
    page.on('websocket', (ws) => {
        ws.on('framesent', ({ payload }) => {
            const text = String(payload);
            if (opsIn(text).includes('live')) {
                for (const match of text.matchAll(/"interval":\s*(\d+)/g)) intervals.push(Number(match[1]));
            }
        });
        ws.on('framereceived', ({ payload }) => {
            const text = String(payload);
            if (!/"eventName":\s*"live"/.test(text)) return;
            const timestamps = [...text.matchAll(/"t":\s*\[\s*(\d{13})/g)].map((match) => Number(match[1]));
            if (timestamps.length) arrivalMs.push(Date.now() - Math.max(...timestamps));
        });
    });
    await openChart(page, '/timescale');
    await expect.poll(() => intervals).toContain(0);
    await expect.poll(() => arrivalMs.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(5);
    // Drop the first snapshot. Even the day-wide chart receives changes promptly.
    const ages = arrivalMs.slice(1).sort((a, b) => a - b);
    expect(ages[Math.floor(ages.length / 2)]).toBeLessThan(400);
});
