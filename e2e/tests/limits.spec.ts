import { Page } from '@playwright/test';
import { expect, openChart, openTab, preset, sessionAs, test, unique } from './helpers';

// Pen limits: HiHi, Hi, Lo and LoLo per pen, from the tag's alarms and engineering range, from a
// binding, or typed; drawn as lines, a band or both; the line in the limit's colour beyond them;
// kept in the link and with a saved chart. The demo tank level has four alarms (Hi 82, HiHi 88,
// Lo 42, LoLo 36, see pcudemo._limit_tags) and an engineering range of 0 to 100 %.

const LEVEL = '[default]PowerChartDemo/Tank/Level';

/** A link to a chart of the tank level over a day, with these limits on it (none when undefined). */
function link(limits?: Record<string, unknown>): string {
    const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: LEVEL, ...(limits ? { limits } : {}) }], live: true, span: 86_400_000 };
    return `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`;
}

/** A pen's limits in the link the chart keeps: the first pen, or the bound pen of this binding id. */
async function limitsInLink(page: Page, ref?: string): Promise<unknown> {
    return page.evaluate((r) => {
        const m = /pcu=1\.([A-Za-z0-9_-]+)/.exec(location.hash);
        if (!m) return 'no state';
        const json = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
        const pens = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0)))).pens as Array<{ ref?: string; limits?: unknown }>;
        return (r ? pens.find((p) => p.ref === r) : pens[0])?.limits ?? null;
    }, ref);
}

/** What the chart draws of the limits (ChartCanvas.limitsDrawn). */
const drawn = (page: Page) => page.getByTestId('pcu-plot').getAttribute('data-limits');

async function openLevelSettings(page: Page) {
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Tank/Level' }).getByTestId('pcu-pen-edit').click();
    const limits = page.getByTestId('pcu-pen-limits');
    await expect(limits).toBeVisible();
    return limits;
}

/** Canvas pixels near a colour (within a small distance), over the whole chart. */
async function pixelsNear(page: Page, hex: string): Promise<number> {
    return page.evaluate((h) => {
        const want = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
        let n = 0;
        document.querySelectorAll<HTMLCanvasElement>('[data-testid=pcu-root] canvas').forEach((c) => {
            const ctx = c.getContext('2d');
            if (!ctx || !c.width) return;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3] > 200 && Math.abs(d[i] - want[0]) + Math.abs(d[i + 1] - want[1]) + Math.abs(d[i + 2] - want[2]) < 40) n++;
            }
        });
        return n;
    }, hex);
}

test('limits from the tag: off until switched on, then its four alarm setpoints, in the link', async ({ page }) => {
    await openChart(page, link());
    const limits = await openLevelSettings(page);
    // Off at first, saying what the tag offers.
    await expect(limits.getByTestId('pcu-limits-on')).not.toBeChecked();
    await expect(limits.getByTestId('pcu-limits-hint')).toHaveText('Its alarms give HiHi 88.0, Hi 82.0, Lo 42.0, LoLo 36.0 %.');
    expect(await drawn(page)).toBeNull();
    await limits.getByTestId('pcu-limits-on').check();
    // Each level from its alarm, in grey (the field is empty, the tag's value its placeholder).
    const row = (level: string) => limits.locator(`[data-testid=pcu-limit-row][data-level=${level}]`);
    await expect(row('hihi').getByTestId('pcu-limit-value')).toHaveAttribute('placeholder', '88.0');
    await expect(row('hihi').getByTestId('pcu-limit-value')).toHaveValue('');
    await expect(row('hihi').getByTestId('pcu-limit-from')).toHaveText('alarm High high level');
    await expect(row('lo').getByTestId('pcu-limit-from')).toHaveText('alarm Low level');
    await expect.poll(() => drawn(page)).toBe('p1:lines=88/82/42/36;bands=0;coloured');
    await expect.poll(() => limitsInLink(page)).toEqual({});
    // The engineering range as HiHi and LoLo.
    await limits.getByTestId('pcu-limits-eng').check();
    await expect(row('hihi').getByTestId('pcu-limit-from')).toHaveText('engineering high');
    await expect.poll(() => drawn(page)).toBe('p1:lines=100/82/42/0;bands=0;coloured');
    await expect.poll(() => limitsInLink(page)).toEqual({ eng: true });
    // Switched off: nothing drawn, nothing in the link.
    await limits.getByTestId('pcu-limits-on').uncheck();
    await expect.poll(() => drawn(page)).toBeNull();
    await expect.poll(() => limitsInLink(page)).toBeNull();
});

test('typed limits, a level switched off, lines, band and both, opened again from the link', async ({ browser, page }) => {
    await openChart(page, link({}));
    const limits = await openLevelSettings(page);
    const row = (level: string) => limits.locator(`[data-testid=pcu-limit-row][data-level=${level}]`);
    await row('hi').getByTestId('pcu-limit-value').fill('75,5');
    await expect(row('hi').getByTestId('pcu-limit-from')).toHaveText('typed');
    await row('lolo').getByTestId('pcu-limit-shown').uncheck();
    await expect(row('lolo').getByTestId('pcu-limit-value')).toBeDisabled();
    await expect.poll(() => drawn(page)).toBe('p1:lines=88/75.5/42;bands=0;coloured');
    // Not a number: said, and not applied.
    await row('lo').getByTestId('pcu-limit-value').fill('4x');
    await expect(row('lo').getByTestId('pcu-limit-from')).toHaveText('not a number');
    await expect(row('lo').getByTestId('pcu-limit-value')).toHaveAttribute('aria-invalid', 'true');
    await row('lo').getByTestId('pcu-limit-value').fill('');
    // Out of order: said beside the field changed, naming its neighbour, and not taken on: the chart
    // and the link keep the last limits.
    await row('hihi').getByTestId('pcu-limit-value').fill('70');
    await expect(limits.getByTestId('pcu-limits-problem')).toContainText('HiHi 70.0 must be above Hi 75.5');
    await expect(row('hihi').getByTestId('pcu-limit-from')).toHaveText('must be above Hi 75.5');
    await expect(row('hihi').getByTestId('pcu-limit-value')).toHaveAttribute('aria-invalid', 'true');
    await expect(row('hi').getByTestId('pcu-limit-from')).toHaveText('typed');
    await expect(row('hi').getByTestId('pcu-limit-value')).not.toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => drawn(page)).toBe('p1:lines=88/75.5/42;bands=0;coloured');
    await expect.poll(() => limitsInLink(page)).toEqual({ hi: 75.5, lolo: null });
    // Restored: back to the limits the chart has.
    await limits.getByTestId('pcu-limits-restore').click();
    await expect(limits.getByTestId('pcu-limits-problem')).toHaveCount(0);
    await expect(row('hihi').getByTestId('pcu-limit-value')).toHaveValue('');
    // Band: no lines, a band beyond each limit; both: the two.
    await limits.getByTestId('pcu-limits-draw-band').click();
    await expect.poll(() => drawn(page)).toMatch(/^p1:lines=;bands=[1-9];coloured$/);
    await limits.getByTestId('pcu-limits-draw-both').click();
    await expect.poll(() => drawn(page)).toMatch(/^p1:lines=88\/75\.5\/42;bands=[1-9];coloured$/);
    await expect(limits.getByTestId('pcu-limits-draw-both')).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => limitsInLink(page)).toEqual({ hi: 75.5, lolo: null, draw: 'both' });
    // The link opens the chart with the same limits.
    const url = page.url();
    const other = await browser.newPage();
    await other.goto(url);
    await expect(other.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 60_000 });
    await expect.poll(() => drawn(other), { timeout: 30_000 }).toMatch(/^p1:lines=88\/75\.5\/42;bands=[1-9];coloured$/);
    await other.close();
});

test('closing the settings with limits out of order drops them, and says so', async ({ page }) => {
    await openChart(page, link({ draw: 'both' }));
    const limits = await openLevelSettings(page);
    await expect.poll(() => drawn(page)).toMatch(/^p1:lines=88\/82\/42\/36;/);
    await limits.locator('[data-testid=pcu-limit-row][data-level=hihi]').getByTestId('pcu-limit-value').fill('70');
    await expect(limits.getByTestId('pcu-limits-problem')).toBeVisible();
    await page.getByTestId('pcu-pen-editor-done').click();
    await expect(page.getByText('Limits of Tank/Level not changed: HiHi 70.0 must be above Hi 82.0, so the chart keeps its last limits.')).toBeVisible();
    await expect.poll(() => drawn(page)).toMatch(/^p1:lines=88\/82\/42\/36;/);
    expect(await limitsInLink(page)).toEqual({ draw: 'both' });
    // Opened again: the chart's limits, nothing waiting.
    const again = await openLevelSettings(page);
    await expect(again.getByTestId('pcu-limits-problem')).toHaveCount(0);
    await expect(again.locator('[data-testid=pcu-limit-row][data-level=hihi]').getByTestId('pcu-limit-value')).toHaveValue('');
});

test('beyond a limit the line takes its colour, and the x-trace says so', async ({ page }) => {
    // Only a band (no limit lines in the limits' ink), so the ink on the canvas is the line's own.
    await openChart(page, link({ draw: 'band' }));
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/coloured$/);
    // The demo level runs above Hi (82) and below Lo (42) every few hours: in a day, both inks show.
    await expect.poll(() => pixelsNear(page, '#a66f00'), { timeout: 30_000 }).toBeGreaterThan(100);
    const coloured = await pixelsNear(page, '#a66f00');
    const limits = await openLevelSettings(page);
    await limits.getByTestId('pcu-limits-outside').uncheck();
    await expect.poll(() => drawn(page)).toMatch(/^p1:lines=;bands=\d+$/);
    await expect.poll(() => pixelsNear(page, '#a66f00')).toBeLessThan(coloured / 10);
    await expect.poll(() => limitsInLink(page)).toEqual({ draw: 'band', plain: true });
    // A Hi typed below every value (Lo and LoLo off first, so it is in order): anywhere on the chart is
    // above it, and the trace box says so.
    await limits.getByTestId('pcu-limits-outside').check();
    for (const level of ['lo', 'lolo', 'hihi']) {
        await limits.locator(`[data-testid=pcu-limit-row][data-level=${level}]`).getByTestId('pcu-limit-shown').uncheck();
    }
    await limits.locator('[data-testid=pcu-limit-row][data-level=hi]').getByTestId('pcu-limit-value').fill('1');
    await expect.poll(() => limitsInLink(page)).toEqual({ draw: 'band', lo: null, lolo: null, hihi: null, hi: 1 });
    await page.getByTestId('pcu-pen-editor-done').click();
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
    const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Tank/Level' }).first();
    await expect(box.getByTestId('pcu-trace-limit')).toHaveText('▲Hi');
    await expect(box).toHaveAttribute('title', /, above Hi 1\.0 %/);
});

test('a bound pen\'s limits come from its binding, and the chart can switch them off', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.locator('[data-testid=pcu-bound][data-id=lab-ph]').click();
    await preset(page, '7d');
    // The sample's binding passes the pH spec and action limits, drawn as lines and band.
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/^p\d+:lines=7\.4\/7\.3\/6\.9\/6\.8;bands=[1-9];coloured$/);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Lab pH' }).getByTestId('pcu-pen-edit').click();
    const limits = page.getByTestId('pcu-pen-limits');
    await expect(limits.getByTestId('pcu-limits-on')).toBeChecked();
    await expect(limits.getByTestId('pcu-limits-draw-both')).toHaveAttribute('aria-checked', 'true');
    await expect(limits.locator('[data-testid=pcu-limit-row][data-level=hi]').getByTestId('pcu-limit-from')).toHaveText('the binding');
    await expect(limits.locator('[data-testid=pcu-limit-row][data-level=hi]').getByTestId('pcu-limit-value')).toHaveAttribute('placeholder', '7.30');
    await limits.getByTestId('pcu-limits-on').uncheck();
    await expect.poll(() => drawn(page)).toBeNull();
    // (Kept as off in the link: the binding would show them again.)
    await expect.poll(() => limitsInLink(page, 'lab-ph')).toEqual({ off: true });
    await limits.getByTestId('pcu-limits-on').check();
    await expect.poll(() => drawn(page)).toMatch(/lines=7\.4\/7\.3\/6\.9\/6\.8/);
});

test('limits are saved with the chart', async ({ browser }) => {
    const title = unique('E2E limits');
    const alice = await sessionAs(browser, 'alice', link({ hi: 75, draw: 'both' }));
    await expect.poll(() => drawn(alice.page), { timeout: 30_000 }).toMatch(/^p1:lines=88\/75\/42\/36;bands=[1-9];coloured$/);
    await alice.page.getByTestId('pcu-save').click();
    await alice.page.getByTestId('pcu-dialog-title').fill(title);
    await alice.page.getByTestId('pcu-vis-private').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const url = alice.page.url().split('#')[0];
    // Opened again without the link's state: from the saved chart alone.
    await alice.page.goto('about:blank');
    await alice.page.goto(url);
    await expect(alice.page.getByTestId('pcu-title')).toContainText(title, { timeout: 60_000 });
    await expect.poll(() => drawn(alice.page), { timeout: 30_000 }).toMatch(/^p1:lines=88\/75\/42\/36;bands=[1-9];coloured$/);
    await alice.context.close();
});

function freshReads(page: Page) {
    let count = 0;
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        if (/"op":"tagInfo"/.test(String(f.payload)) && /"fresh":true/.test(String(f.payload))) count++;
    }));
    return () => count;
}

// A round trip after advancing the clock also lets any queued requests reach the socket.
async function browseTank(page: Page) {
    await openTab(page, 'tags');
    // (The tank folder: its level has four alarms.)
    await page.locator('[data-testid=pcu-folder][data-path="[default]PowerChartDemo/Tank"]').click();
    await expect(page.locator(`[data-testid=pcu-tag][data-path="${LEVEL}"]`)).toBeVisible({ timeout: 15_000 });
}

test('limits from the tag follow it: its info is read again from the tag every 15 seconds, only while shown', async ({ page }) => {
    test.setTimeout(90_000);
    await page.clock.install();
    const fresh = freshReads(page);
    await openChart(page, link({}));
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe('p1:lines=88/82/42/36;bands=0;coloured');
    // Advance one interval at a time and observe both requests on the real socket.
    for (let i = 0; i < 2; i++) {
        const before = fresh();
        await page.clock.fastForward(16_000);
        await expect.poll(fresh, { timeout: 2000 }).toBeGreaterThan(before);
    }
    // Switched off: no more reads.
    const limits = await openLevelSettings(page);
    await limits.getByTestId('pcu-limits-on').uncheck();
    const off = fresh();
    await page.keyboard.press('Escape');
    await page.clock.fastForward(17_000);
    await browseTank(page);
    expect(fresh()).toBe(off);
});

test('a tag\'s alarms are read only for pens that show its limits: not to browse, not for other pens', async ({ page }) => {
    const sent: string[] = [];
    const received: string[] = [];
    page.on('websocket', (ws) => {
        ws.on('framesent', (f) => sent.push(String(f.payload)));
        ws.on('framereceived', (f) => received.push(String(f.payload)));
    });
    await openChart(page, link());
    await expect.poll(() => sent.some((f) => /"op":"tagInfo"/.test(f)), { timeout: 30_000 }).toBe(true);
    await browseTank(page);
    await page.waitForTimeout(1000);
    // (No pen shows limits: every tag info request asks for none, and no reply carries any.)
    expect(sent.filter((f) => /"op":"tagInfo"/.test(f)).every((f) => /\\?"limits\\?":\[\]/.test(f))).toBe(true);
    // (Frames with tag info, from tagInfo and browse replies; bound pens' props carry limits of their own.)
    const infos = received.filter((f) => /historyProvider/.test(f));
    expect(infos.length).toBeGreaterThan(1);
    expect(infos.some((f) => /\\?"limits\\?":\{/.test(f))).toBe(false);
});

test('limits typed at every level do not follow the tag: no reads every 15 seconds', async ({ page }) => {
    test.setTimeout(60_000);
    await page.clock.install();
    const fresh = freshReads(page);
    await openChart(page, link({ hihi: 90, hi: 80, lo: 40, lolo: null }));
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toBe('p1:lines=90/80/40;bands=0;coloured');
    await page.clock.fastForward(17_000);
    await browseTank(page);
    expect(fresh()).toBe(0);
});

test('bars of a count per period do not take the pen\'s limits, and its settings say why', async ({ page }) => {
    const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: LEVEL, style: 'bar', bars: { every: 1, unit: 'hour', value: 'count' },
        limits: { hi: 75 } }], live: true, span: 86_400_000 };
    await openChart(page, `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
    await expect(page.getByTestId('pcu-plot')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2000);
    expect(await drawn(page)).toBeNull();
    const limits = await openLevelSettings(page);
    await expect(limits.getByTestId('pcu-limits-notapplied')).toContainText('not in the pen\'s units');
    // (Kept: another value per period shows them again.)
    await expect.poll(() => limitsInLink(page)).toEqual({ hi: 75 });
});

test('on a range in the past, limits from the tag are its setpoints now: said on the plot, in the trace and in the settings', async ({ page }) => {
    // (Yesterday, with Hi typed below every value so the trace names a limit wherever it points.)
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: LEVEL, limits: { draw: 'line' } }], start: end - 86_400_000, end,
        expr: { from: 'now-1d/d', to: 'now-1d/d' } };
    await openChart(page, `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/^p1:lines=88\/82\/42\/36/);
    const limits = await openLevelSettings(page);
    await expect(limits.getByTestId('pcu-limits-current')).toContainText('the chart calls them current');
    await page.getByTestId('pcu-pen-editor-done').click();
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    // The demo level is above HiHi (88) at some time of the day: find a trace that says so.
    let words = '';
    for (let x = 0.01; x < 1 && !/current/.test(words); x += 0.01) {
        await page.mouse.move(plot.x + plot.width * x, plot.y + plot.height * 0.5);
        const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Tank/Level' }).first();
        words = (await box.count()) ? ((await box.getAttribute('title', { timeout: 1000 }).catch(() => '')) ?? '') : '';
    }
    expect(words).toMatch(/, (above|below) current (HiHi|Hi|Lo|LoLo) \d+\.\d %/);
    await expect(page.getByTestId('pcu-trace-limit').first()).toContainText('current');
});

test('a wrong limit marks only its own field, and every message follows what is in the fields', async ({ page }) => {
    await openChart(page, link({}));
    const limits = await openLevelSettings(page);
    const field = (level: string) => limits.locator(`[data-testid=pcu-limit-row][data-level=${level}]`);
    await field('hi').getByTestId('pcu-limit-value').fill('30');
    await expect(field('hi').getByTestId('pcu-limit-from')).toHaveText('must be above Lo 42.0');
    await expect(field('lo').getByTestId('pcu-limit-from')).toHaveText('alarm Low level');
    await expect(limits.locator('[aria-invalid=true]')).toHaveCount(1);
    await expect(limits.getByTestId('pcu-limits-problem')).toContainText('Out of order: Hi 30.0 must be above Lo 42.0.');
    await field('hi').getByTestId('pcu-limit-value').fill('abc');
    await expect(field('hi').getByTestId('pcu-limit-from')).toHaveText('not a number');
    await expect(limits.getByTestId('pcu-limits-problem')).toHaveCount(0);
    await expect(limits).not.toContainText('must be');
    await field('hi').getByTestId('pcu-limit-value').fill('1e20');
    await expect(field('hi').getByTestId('pcu-limit-from')).toHaveText('too large: at most 1e15');
});

/** Canvas pixels in a limit's ink (its line, the halo and shade beyond it), at any opacity. */
async function inkPixels(page: Page): Promise<number> {
    return page.evaluate(() => {
        let n = 0;
        document.querySelectorAll<HTMLCanvasElement>('[data-testid=pcu-root] canvas').forEach((c) => {
            const ctx = c.getContext('2d');
            if (!ctx || !c.width) return;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3] < 40) continue;
                const near = (r: number, g: number, b: number) => Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 40;
                if (near(166, 111, 0) || near(194, 90, 43)) n++;
            }
        });
        return n;
    });
}

test('round 3: limits changed on a range in the past so the line is no longer beyond them: the old shading goes at once', async ({ page }) => {
    // (A fixed day, three to two days ago: no live update draws the chart again after Done.)
    const hour = 3_600_000;
    const end = Math.floor(Date.now() / hour) * hour - 2 * 24 * hour;
    const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: LEVEL, limits: { draw: 'both' } }], start: end - 24 * hour, end };
    const url = `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`;
    await openChart(page, url);
    // The tag's Lo 42 and LoLo 36: the level dips below both every few hours.
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/^p1:lines=88\/82\/42\/36;/);
    const limits = await openLevelSettings(page);
    const field = (level: string) => limits.locator(`[data-testid=pcu-limit-row][data-level=${level}]`).getByTestId('pcu-limit-value');
    await field('hi').fill('95');
    await field('hihi').fill('99');
    // (Lo 30 under the tag's LoLo 36 waits; LoLo 20 puts them in order.)
    await field('lo').fill('30');
    await field('lolo').fill('20');
    await page.getByTestId('pcu-pen-editor-done').click();
    await expect.poll(() => drawn(page)).toMatch(/^p1:lines=99\/95\/30\/20;/);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(1500);
    const after = await inkPixels(page);
    // The same chart opened afresh from its link draws what it should: the same ink, no shading of old limits.
    const link = page.url();
    const fresh = await page.context().newPage();
    await openChart(fresh, link.slice(link.indexOf('/trends')));
    await expect.poll(() => drawn(fresh), { timeout: 30_000 }).toMatch(/^p1:lines=99\/95\/30\/20;/);
    await fresh.mouse.move(0, 0);
    await fresh.waitForTimeout(1500);
    const expected = await inkPixels(fresh);
    expect(Math.abs(after - expected)).toBeLessThan(Math.max(200, expected * 0.1));
});

test('round 3: limits from the tag are current on a live week, not on a live quarter of an hour', async ({ page }) => {
    const live = (span: number) => {
        const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: LEVEL, limits: { draw: 'line' } }], live: true, span };
        return `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`;
    };
    await openChart(page, live(7 * 86_400_000));
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/^p1:lines=88\/82\/42\/36/);
    let limits = await openLevelSettings(page);
    await expect(limits.getByTestId('pcu-limits-current')).toContainText('reaches back more than an hour');
    await page.getByTestId('pcu-pen-editor-done').click();
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    let words = '';
    for (let x = 0.01; x < 1 && !/current/.test(words); x += 0.01) {
        await page.mouse.move(plot.x + plot.width * x, plot.y + plot.height * 0.5);
        const box = page.getByTestId('pcu-trace-box').filter({ hasText: 'Tank/Level' }).first();
        words = (await box.count()) ? ((await box.getAttribute('title', { timeout: 1000 }).catch(() => '')) ?? '') : '';
    }
    expect(words).toMatch(/, (above|below) current (HiHi|Hi|Lo|LoLo) \d+\.\d %/);

    // (A quarter of an hour holds a short stretch of the level: the limits far from it are not in view.)
    await openChart(page, live(15 * 60_000));
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/^p1:lines=/);
    limits = await openLevelSettings(page);
    await expect(limits.locator('[data-testid=pcu-limit-row][data-level=hi]').getByTestId('pcu-limit-value')).toHaveAttribute('placeholder', '82.0');
    await expect(limits.getByTestId('pcu-limits-on')).toBeChecked();
    await expect(limits.getByTestId('pcu-limits-current')).toHaveCount(0);
});

test('a level from another pen: picked or dragged, it steps with that pen, which is hidden; the × stops it', async ({ page }) => {
    const TEMP = '[default]PowerChartDemo/Line1/Temperature';
    const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: LEVEL, limits: {} },
        { id: 'p2', kind: 'calc', color: '#c0392b', name: 'Level target', unit: '%',
            expr: '{Level} * 0.1 + 60', inputs: [{ pen: 'p1', name: 'Level' }] },
        { id: 'p3', kind: 'tag', color: '#306e10', path: TEMP }], live: true, span: 86_400_000 };
    await openChart(page, `/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`);
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/^p1:lines=88\/82\/42\/36;/);
    const limits = await openLevelSettings(page);
    const hi = limits.locator('[data-testid=pcu-limit-row][data-level=hi]');
    // The target shares the tank's unit. The temperature does not.
    await expect(limits.locator('[data-testid=pcu-limits-penchip][data-pen=p3]')).toHaveCount(0);
    await limits.locator('[data-testid=pcu-limits-penchip][data-pen=p2]').click();
    await limits.getByTestId('pcu-limits-pick-hi').click();
    await expect(hi).toHaveAttribute('data-follows', 'p2');
    await expect(hi.getByTestId('pcu-limit-pen')).toContainText('Level target');
    await expect(hi.getByTestId('pcu-limit-from')).toContainText('Follows it over time');
    await expect.poll(() => limitsInLink(page)).toEqual({ pens: { hi: 'p2' } });
    // (Drawn as steps, the target itself hidden so it is not shown twice.)
    await expect.poll(() => drawn(page), { timeout: 30_000 }).toMatch(/^p1:lines=88\/[\d.]+\/42\/36;bands=\d+;stepped=1/);
    const hidden = await page.evaluate(() => {
        const m = /pcu=1\.([A-Za-z0-9_-]+)/.exec(location.hash)!;
        const json = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
        const pens = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0)))).pens as Array<{ id: string; visible?: boolean }>;
        return pens.find((p) => p.id === 'p2')?.visible;
    });
    expect(hidden).toBe(false);
    // Stopped: back to the tag's Hi.
    await hi.getByTestId('pcu-limit-unfollow').click();
    await expect(hi).not.toHaveAttribute('data-follows', /.*/);
    await expect.poll(() => limitsInLink(page)).toEqual({});
    await expect.poll(() => drawn(page)).toMatch(/^p1:lines=88\/82\/42\/36;bands=\d+(;coloured)?$/);
    // Dragged onto Lo from the list.
    const lo = limits.locator('[data-testid=pcu-limit-row][data-level=lo]');
    await limits.locator('[data-testid=pcu-limits-penchip][data-pen=p2]').dragTo(lo);
    await expect(lo).toHaveAttribute('data-follows', 'p2');
    await expect.poll(() => limitsInLink(page)).toEqual({ pens: { lo: 'p2' } });
});
