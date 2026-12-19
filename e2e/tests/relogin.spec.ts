import type { Page } from '@playwright/test';
import { chartAction, expect, finishSignIn, openTab, test, unique } from './helpers';

async function login(page: Page, user: string) {
    await page.getByText(/^continue to log in$/i).click();
    await finishSignIn(page, user);
}

async function saveShared(page: Page) {
    const title = unique('E2E re-login');
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-vis-everyone').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-title-text')).toHaveText(title);
    return title;
}

async function copyLink(page: Page) {
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await chartAction(page, 'pcu-copy-link');
    await expect(page.getByTestId('pcu-toast').first()).toContainText('Link copied');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('');
    return new URL(await page.evaluate(() => navigator.clipboard.readText()));
}

// The same Trends view as the sample, with login required and only "/" configured (ops/setup.sh).
test('a saved chart without a chart page keeps the landing page across sign-out and a change of user', async ({ browser }) => {
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    const landing = '/data/perspective/client/standalone/';
    await page.goto(landing);
    await login(page, 'alice');
    const title = await saveShared(page);
    const link = await copyLink(page);
    expect(link.pathname).toBe(landing);
    expect(link.hash).toMatch(/^#pcu=/);
    await expect(page).toHaveURL(link.href);

    await page.reload();
    await expect(page.getByTestId('pcu-title-text')).toHaveText(title);
    for (const user of ['alice', 'bob']) {
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await page.getByText(/^back$/i).click();
        await login(page, user);
        expect(new URL(page.url()).pathname).toBe(landing);
        await expect(page.getByTestId('pcu-root')).toBeVisible();
        // Perspective can drop the fragment at login. A shared link still reopens the chart.
        if (user === 'alice') {
            await openTab(page, 'charts');
            await page.getByLabel('Filter saved charts').fill(title);
            await page.getByTestId('pcu-chart-item').filter({ hasText: title }).first().click();
            await expect(page).toHaveURL(link.href);
        } else {
            await page.goto(link.href);
        }
        await expect(page.getByTestId('pcu-title-text')).toHaveText(title);
    }
    await context.close();

    const recipient = await browser.newPage();
    await recipient.goto(link.href);
    await login(recipient, 'bob');
    // Login can strip the fragment before the view starts. Reopen the original link
    // in the signed-in tab, as described in the sharing guide.
    if (new URL(recipient.url()).hash !== link.hash) {
        await expect(recipient.getByTestId('pcu-title-text')).toHaveText('Unsaved chart');
        await recipient.goto(link.href);
    }
    await expect(recipient.getByTestId('pcu-title-text')).toHaveText(title);
    await recipient.close();
});
