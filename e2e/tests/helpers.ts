import { Browser, BrowserContext, expect, Locator, Page, test as base } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const SESSION = '/data/perspective/client/powerchart';
export const PASSWORD = 'Trend-Demo-2026';

/** Fails a test on any uncaught page error; Perspective is quiet in a healthy session. */
export const test = base.extend<{ pageErrors: string[] }>({
    pageErrors: [
        async ({ page }, use) => {
            const errors: string[] = [];
            page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
            await use(errors);
            expect(errors, 'the session must not throw').toEqual([]);
        },
        { auto: true }
    ]
});

export { expect };

/** Opens a page of the sample project and waits until the chart has started. */
export async function openChart(page: Page, route = '/trends'): Promise<Locator> {
    await page.goto(`${SESSION}${route}`);
    const root = page.getByTestId('pcu-root');
    const trial = page.getByText('Trial Expired');
    await expect(root.or(trial).first()).toBeVisible({ timeout: 60_000 });
    if (await trial.isVisible().catch(() => false)) {
        throw new Error('Perspective trial expired: run ops/e2e.sh --fresh for a fresh 2 h trial.');
    }
    await expect(page.locator('.connection-banner.banner-active')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    return root;
}

/** Signs in through the gateway's identity provider from the sample project's header. */
export async function signIn(page: Page, user: string, password = user === 'admin' ? 'password' : PASSWORD,
    shownAs = user): Promise<void> {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await finishSignIn(page, user, password, shownAs);
}

/** Complete a sign-in started by the project itself or by its Sign in button. */
export async function finishSignIn(page: Page, user: string, password = PASSWORD, shownAs = user): Promise<void> {
    await page.waitForURL(/\/idp\//, { timeout: 30_000 });
    await page.locator('input').first().fill(user);
    await page.getByText(/^continue$/i).first().click();
    await page.locator('input[name="password"]').fill(password);
    await page.getByText(/^(continue|log in|sign in)$/i).last().click();
    await page.waitForURL(/\/data\/perspective\/client\//, { timeout: 30_000 });
    await expect(page.getByText(`Signed in as ${shownAs}`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
}

/** A new browser context signed in as the user (or anonymous), on a chart page. */
export async function sessionAs(browser: Browser, user: string | null, route = '/trends'):
    Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext();
    const page = await context.newPage();
    await openChart(page, route);
    if (user) {
        await signIn(page, user);
        if (!page.url().includes(route)) {
            await openChart(page, route);
        }
    }
    return { context, page };
}

export async function openTab(page: Page, tab: 'tags' | 'pens' | 'charts'): Promise<void> {
    // On a phone the panel starts closed.
    if (!(await page.getByTestId(`pcu-tab-${tab}`).isVisible())) await page.getByTestId('pcu-panel-toggle').click();
    await page.getByTestId(`pcu-tab-${tab}`).click();
}

/** Expands the demo folders on the way to a tag and clicks it. */
export async function toggleTag(page: Page, path: string): Promise<void> {
    await openTab(page, 'tags');
    const parts = path.replace('[default]', '').split('/');
    for (let i = 1; i < parts.length; i++) {
        const folder = `[default]${parts.slice(0, i).join('/')}`;
        const f = page.locator(`[data-testid=pcu-folder][data-path="${folder}"]`);
        await expect(f).toBeVisible();
        if ((await f.getAttribute('aria-expanded')) !== 'true') {
            await f.click();
        }
        await expect(f).toHaveAttribute('aria-expanded', 'true');
    }
    await page.locator(`[data-testid=pcu-tag][data-path="${path}"]`).getByTestId("pcu-tag-check").click();
}

/**
 * Runs `body` while no other test on this gateway runs one under the same name, in any worker: for
 * tests whose state belongs to a user rather than to the test, such as Bob's removed stars, which
 * Clear removed takes off all at once, also those of a copy of the test running beside it
 * (`--repeat-each` with more than one worker). A holder that has gone frees it at once.
 */
export async function exclusive<T>(name: string, body: () => Promise<T>): Promise<T> {
    const gateway = (process.env.E2E_BASE_URL ?? 'http://localhost:9188').replace(/[^A-Za-z0-9]+/g, '-');
    const file = path.join(os.tmpdir(), `pcu-e2e-${gateway}-${name}.lock`);
    for (;;) {
        try {
            fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
            break;
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
        let holder = 0;
        try {
            holder = Number(fs.readFileSync(file, 'utf8'));
            if (holder) process.kill(holder, 0);
        } catch (e) {
            // (Its holder has gone, or wrote nothing yet: read again after the wait.)
            if (holder && (e as NodeJS.ErrnoException).code === 'ESRCH') fs.rmSync(file, { force: true });
        }
        await new Promise((r) => setTimeout(r, 200));
    }
    try {
        return await body();
    } finally {
        fs.rmSync(file, { force: true });
    }
}

export function unique(prefix: string): string {
    return `${prefix} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

let timescaleStaged: boolean | undefined;

/**
 * Skips a test on the Mustry TimescaleDB historian when the stack's gateway has none: ops/lib.sh
 * stages it only from a checkout of its own repository, which is private, and without one the stack
 * runs on the Core historian alone. PCU_TIMESCALE=required (CI with the checkout) makes a missing
 * historian a failure instead.
 */
export function needsTimescale(): void {
    if (timescaleStaged === undefined) {
        const staged = execFileSync('docker', ['exec', `${process.env.PCU_STACK || 'pcu'}-ignition`, 'ls', '/external-modules'],
            { encoding: 'utf8' });
        // (The name ops/lib.sh stage_tsdb_module stages it under: change both together.)
        timescaleStaged = staged.split('\n').includes('TimescaleDB-Historian.modl');
    }
    if (!timescaleStaged && process.env.PCU_TIMESCALE === 'required') {
        throw new Error('PCU_TIMESCALE=required, but the gateway has no TimescaleDB historian staged (ops/lib.sh stage_tsdb_module).');
    }
    test.skip(!timescaleStaged, 'The stack has no TimescaleDB historian (no checkout of it beside this one, or TSDB_MODULE_DIR).');
}

/** The chart's start as text (YYYY-MM-DD HH:mm:ss in its time zone). */
export async function fromText(page: Page): Promise<string> {
    return (await page.getByTestId('pcu-root').getAttribute('data-start')) ?? '';
}

/** The visible span in ms. */
export async function spanMs(page: Page): Promise<number> {
    return Number(await page.getByTestId('pcu-root').getAttribute('data-span'));
}

const QUICK: Record<string, string> = {
    '15m': 'Last 15 minutes', '1h': 'Last 1 hour', '8h': 'Last 8 hours', '1d': 'Last 24 hours', '7d': 'Last 7 days',
    '30d': 'Last 30 days', '1y': 'Last 1 year'
};

/** Picks a quick range in the time picker: 15m, 1h, 8h, 1d, 7d, 30d or 1y (or a label). */
export async function preset(page: Page, key: string): Promise<void> {
    await page.getByTestId('pcu-range').click();
    await page.getByTestId('pcu-tp-quick-item').filter({ hasText: new RegExp(`^${QUICK[key] ?? key}$`) }).click();
    await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
}

/** The time picker's expression fields (From and To as text), from its date and time fields. */
export async function expressionMode(page: Page): Promise<void> {
    if (!(await page.getByTestId('pcu-tp-from').isVisible())) await page.getByTestId('pcu-tp-mode').click();
    await expect(page.getByTestId('pcu-tp-from')).toBeVisible();
}

/** Types From and To as expressions in the time picker and applies them. */
export async function setRange(page: Page, from: string, to: string): Promise<void> {
    await page.getByTestId('pcu-range').click();
    await expressionMode(page);
    await page.getByTestId('pcu-tp-from').fill(from);
    await page.getByTestId('pcu-tp-to').fill(to);
    await page.getByTestId('pcu-tp-apply').click();
    await expect(page.getByTestId('pcu-tp-panel')).toHaveCount(0);
}

/** Runs a chart action that lives in the More menu (save a copy, rename, revert, new, delete). */
export async function chartAction(page: Page, testId: string): Promise<void> {
    await page.getByTestId('pcu-chart-menu').click();
    await page.getByTestId(testId).click();
}

/** Arranges the plots: single, unit, pen. */
export async function plots(page: Page, layout: 'single' | 'unit' | 'pen'): Promise<void> {
    await page.getByTestId('pcu-plots').click();
    await page.getByTestId(`pcu-plots-${layout}`).click();
}

/** Signs in to the gateway web UI as the dev admin. */
export async function gatewayLogin(page: Page): Promise<void> {
    await page.goto('/app/home');
    await page.getByText('Log In').first().click();
    await page.waitForURL(/\/idp\//);
    await page.locator('input').first().fill('admin');
    await page.getByText(/^continue$/i).first().click();
    await page.locator('input[name="password"]').fill('password');
    await page.getByText(/^(continue|log in|sign in)$/i).last().click();
    await page.waitForURL(/\/app\//);
}

/** A call to the platform's resource API with the session's CSRF token, from a page signed in to the gateway (gatewayLogin). */
export async function api(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    return page.evaluate(async ({ method, path, body }) => {
        const session = await fetch('/data/app/session').then((r) => r.json());
        const r = await fetch(path, {
            method,
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: r.status, json: await r.json().catch(() => null) };
    }, { method, path, body });
}

/**
 * Changes a configuration's settings through the platform's resource API, from a page signed in to
 * the gateway (gatewayLogin); answers its settings as they were, to put back.
 */
export async function editConfiguration(page: Page, name: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return page.evaluate(async ({ name, patch }) => {
        const type = 'com.mustrysolutions.powerchartultra/configuration';
        const session = await fetch('/data/app/session').then((r) => r.json());
        const now = await fetch(`/data/api/v1/resources/find/${type}/${name}`).then((r) => r.json());
        const r = await fetch(`/data/api/v1/resources/${type}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrfToken },
            body: JSON.stringify([{ name: now.name, signature: now.signature, enabled: now.enabled, description: now.description,
                config: { ...now.config, ...patch } }])
        });
        if (r.status !== 200) throw new Error(`The configuration ${name} was not changed: ${r.status} ${await r.text()}`);
        return now.config;
    }, { name, patch });
}
