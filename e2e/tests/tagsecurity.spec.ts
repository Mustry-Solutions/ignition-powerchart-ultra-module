import { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, openChart, openTab, SESSION, signIn, test } from './helpers';

// [default]PowerChartDemo/Secure/Dose has Ignition read permissions only the Operator role meets:
// alice (Operator) may read it, bob (Engineer) may not. The historian does not ask, so the
// gateway checks the tag's read permissions under the session's security levels itself.
const DOSE = '[default]PowerChartDemo/Secure/Dose';
const FLOW = '[default]PowerChartDemo/Line1/Flow';

/** A live six-hour link with the dose as a line (p1), the flow (p2) and the dose as hourly bars (p3); or only the dose. */
function link(only = false): string {
    const state = {
        pens: only ? [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: DOSE }] : [
            { id: 'p1', kind: 'tag', color: '#2a78d6', path: DOSE },
            { id: 'p2', kind: 'tag', color: '#d62a2a', path: FLOW },
            { id: 'p3', kind: 'tag', color: '#2ad67a', path: DOSE, style: 'bar', bars: { every: 1, unit: 'hour', value: 'avg' } }
        ],
        live: true,
        span: 6 * 3600_000
    };
    return `${SESSION}/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`;
}

interface Seen {
    received: string[];
    ops: string[];
    /** The socket whose frames count: the newest. */
    socket: number;
}

/** Every frame the session's newest socket receives from the gateway, and every request op it sends. */
function frames(page: Page): Seen {
    const out: Seen = { received: [], ops: [], socket: 0 };
    page.on('websocket', (ws) => {
        const id = ++out.socket;
        out.received.length = 0;
        ws.on('framereceived', (f) => {
            if (id === out.socket) out.received.push(String(f.payload));
        });
        ws.on('framesent', (f) => [...String(f.payload).matchAll(/"op":\s*"([a-zA-Z.]+)"/g)].forEach((m) => out.ops.push(m[1])));
    });
    return out;
}

/** A session signed in as the user, every frame it gets recorded from its start. */
async function recorded(browser: Browser, user: string): Promise<{ context: BrowserContext; page: Page; seen: Seen }> {
    const context = await browser.newContext();
    const page = await context.newPage();
    const seen = frames(page);
    await openChart(page);
    await signIn(page, user);
    return { context, page, seen };
}

/**
 * Opens the link in the signed-in session, on a socket of its own (a reload: only its fragment
 * differs from the page), so only what came for the link counts: the page's own chart has pens p1
 * and p2 too.
 */
async function openLink(page: Page, seen: Seen, only = false): Promise<void> {
    const before = seen.socket;
    await page.goto(link(only));
    await page.reload();
    await expect.poll(() => seen.socket).toBeGreaterThan(before);
    await expect(page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
    // The desktop panel starts open. Its tabs appear only once the chart is ready.
    // Toggling it while the root is still starting would close it.
    await page.getByTestId('pcu-tab-pens').click({ timeout: 30_000 });
}

/** Live batches that carry values of this pen. */
const liveValuesOf = (received: string[], key: string): string[] => received.filter((p) =>
    /"eventName":\s*"live"/.test(p) && new RegExp(`"${key}":\\s*\\{`).test(p));

test('a tag the user may not read by its Ignition read permissions shows nothing of it', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page, seen } = await recorded(browser, 'bob');
    // Not in the tag browser, not found by search.
    await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Secure"]').click();
    await page.waitForTimeout(1500);
    await expect(page.locator(`[data-testid=pcu-tag][data-path="${DOSE}"]`)).toHaveCount(0);
    await page.getByTestId('pcu-search').fill('dose');
    await expect(page.getByText('No tags match')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('pcu-search').fill('');

    // A link with it: refused with why, the other pen read; no history, bars, tag info, notes or live values of it.
    await openLink(page, seen);
    const dose = page.getByTestId('pcu-pen').filter({ hasText: 'Secure/Dose' });
    // (The line and the bars of it, both refused.)
    await expect(dose).toHaveCount(2);
    await expect(dose.nth(0)).toContainText('security levels do not allow reading this tag', { timeout: 30_000 });
    await expect(dose.nth(1)).toContainText('security levels do not allow reading this tag', { timeout: 30_000 });
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' })).toContainText(/points?/, { timeout: 30_000 });
    // (Its bars and notes were asked for: the gateway refused them.)
    await expect.poll(() => seen.ops.includes('bars'), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => seen.ops.filter((o) => o === 'notes').length, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => liveValuesOf(seen.received, 'p2').length, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(3000);
    const all = seen.received.join('\n');
    // (Nothing read from the tag reached the browser: its unit, its tooltip, its note.)
    expect(all).not.toContain('mg/l');
    expect(all).not.toContain('operators only');
    expect(all).not.toContain('recalibrated');
    expect(liveValuesOf(seen.received, 'p1')).toEqual([]);
    expect(liveValuesOf(seen.received, 'p3')).toEqual([]);

    // Its export is refused whole, with why.
    await page.getByTestId('pcu-export').click();
    await page.getByTestId('pcu-export-csv').click();
    await expect(page.getByTestId('pcu-notice')).toContainText(/Export failed: .*security levels do not allow reading this tag/, { timeout: 30_000 });
    await context.close();
});

test('a user whose security levels meet a tag\'s read permissions gets all of it', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page, seen } = await recorded(browser, 'alice');
    await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Secure"]').click();
    await expect(page.locator(`[data-testid=pcu-tag][data-path="${DOSE}"]`)).toBeVisible({ timeout: 30_000 });

    await openLink(page, seen);
    const dose = page.getByTestId('pcu-pen').filter({ hasText: 'Secure/Dose' });
    await expect(dose).toHaveCount(2);
    await expect(dose.nth(0)).toContainText(/\d+ points?/, { timeout: 30_000 });
    // (Its bars read too, and nothing of it refused.)
    await expect.poll(() => seen.ops.includes('bars'), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(2000);
    expect(seen.received.join('\n')).not.toContain('security levels');
    await expect.poll(() => seen.received.join('\n').includes('mg/l'), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => seen.received.join('\n').includes('Dosing pump recalibrated'), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => liveValuesOf(seen.received, 'p1').length, { timeout: 30_000 }).toBeGreaterThan(0);
    await context.close();
});

test('a live chart whose every pen the gateway refuses expects no live messages: it does not subscribe again and again', async ({ browser }) => {
    test.setTimeout(150_000);
    const { context, page, seen } = await recorded(browser, 'bob');
    await page.clock.install();
    await openLink(page, seen, true);
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Secure/Dose' })).toContainText('security levels do not allow reading this tag',
        { timeout: 30_000 });
    await expect.poll(() => seen.ops.filter((o) => o === 'live').length, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => seen.received.some((f) => /"subscribed":\s*0/.test(f))).toBe(true);
    const asked = seen.ops.filter((o) => o === 'live').length;
    // The gateway sends nothing for it; before, the silence subscribed again every 20 seconds.
    const socket = seen.socket;
    await page.clock.fastForward(25_000);
    await page.clock.fastForward(25_000);
    // Verify the same session still exchanges messages before counting what it sent.
    await openTab(page, 'tags');
    await page.getByTestId('pcu-search').fill('dose');
    await expect(page.getByText('No tags match')).toBeVisible();
    expect(seen.socket).toBe(socket);
    expect(seen.ops.filter((o) => o === 'live').length).toBe(asked);
    await context.close();
});
