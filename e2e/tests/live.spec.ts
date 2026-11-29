import { expect, openChart, test } from './helpers';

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
    await page.waitForTimeout(8000);
    expect(sent.filter((s) => s.at >= back && s.op === 'history').length).toBe(1);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
});
