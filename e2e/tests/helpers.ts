import { Browser, BrowserContext, expect, Locator, Page, test as base } from '@playwright/test';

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
export async function signIn(page: Page, user: string, password = user === 'admin' ? 'password' : PASSWORD): Promise<void> {
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(/\/idp\//, { timeout: 30_000 });
    await page.locator('input').first().fill(user);
    await page.getByText(/^continue$/i).first().click();
    await page.locator('input[name="password"]').fill(password);
    await page.getByText(/^(continue|log in|sign in)$/i).last().click();
    await page.waitForURL(/\/data\/perspective\/client\//, { timeout: 30_000 });
    await expect(page.getByText(`Signed in as ${user}`)).toBeVisible({ timeout: 30_000 });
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
    await page.locator(`[data-testid=pcu-tag][data-path="${path}"]`).click();
}

export function unique(prefix: string): string {
    return `${prefix} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

/** The chart's From field as epoch ms, read back through its text (YYYY-MM-DD HH:mm:ss). */
export async function fromText(page: Page): Promise<string> {
    return page.getByTestId('pcu-start').inputValue();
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
