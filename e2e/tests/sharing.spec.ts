import { PASSWORD, SESSION, chartAction, editConfiguration, expect, gatewayLogin, openChart, openTab, preset, sessionAs, signIn, test, unique } from './helpers';

test.describe.configure({ mode: 'serial' });

test('anonymous sessions explore but cannot save', async ({ browser }) => {
    const { context, page } = await sessionAs(browser, null);
    // Save says why it does not save, also on a touch screen (no tooltip there).
    await expect(page.getByTestId('pcu-save')).toHaveAttribute('title', /Sign in to save/);
    await page.getByTestId('pcu-save').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Sign in to save');
    await expect(page.getByTestId('pcu-save-dialog')).toHaveCount(0);
    await context.close();
});

test('save private, share with a role, open by URL as others, delete', async ({ browser }) => {
    const title = unique('E2E private');
    const alice = await sessionAs(browser, 'alice');
    await preset(alice.page, '1d');
    await alice.page.getByTestId('pcu-save').click();
    await alice.page.getByTestId('pcu-dialog-title').fill(title);
    await alice.page.getByTestId('pcu-dialog-tags').fill('E2E/Line 1');
    await alice.page.getByTestId('pcu-dialog-tags').press('Enter');
    await expect(alice.page.getByTestId('pcu-tag-chosen')).toContainText('E2E/Line 1');
    await alice.page.getByTestId('pcu-vis-private').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText(title);
    await expect(alice.page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const url = alice.page.url().split('#')[0];
    const id = url.split('/').pop()!;
    await expect(alice.page.getByTestId('pcu-changed')).toHaveCount(0);
    // The chart list shows it with its tag.
    await openTab(alice.page, 'charts');
    await expect(alice.page.locator(`[data-testid=pcu-chart-item][data-id="${id}"]`)).toBeVisible();
    await expect(alice.page.locator(`[data-testid=pcu-chart-row][data-id="${id}"] [data-testid=pcu-chart-tags]`)).toHaveText('E2E/Line 1');

    // A change shows the Changed mark; Revert takes it back.
    await preset(alice.page, '30d');
    await expect(alice.page.getByTestId('pcu-changed')).toBeVisible();
    await expect(alice.page).toHaveURL(/#pcu=/);
    const withState = alice.page.url();
    await chartAction(alice.page, 'pcu-revert');
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-changed')).toHaveCount(0);

    // Bob cannot open a private chart, and the page never shows its title.
    const bob = await sessionAs(browser, 'bob');
    await bob.page.goto(`${SESSION}/trends/${id}`);
    await expect(bob.page.getByTestId('pcu-notice')).toContainText('You do not have access to this chart');
    await expect(bob.page.locator('body')).not.toContainText(title);
    // A link with the chart state next to the id shows nothing of it either.
    await bob.page.goto(withState.replace(/^.*\/trends\//, `${SESSION}/trends/`));
    await expect(bob.page.getByTestId('pcu-notice')).toContainText('You do not have access to this chart');
    await expect(bob.page).not.toHaveURL(/#pcu=/);
    // The page's own default chart (8 hours), not the 30 days in the link.
    await expect(bob.page.getByTestId('pcu-range-label')).toHaveText('Last 8 hours');
    await expect(bob.page.locator('body')).not.toContainText(title);

    // Shared with Engineer: Bob opens it read-only and may save a copy.
    await alice.page.getByTestId('pcu-share').click();
    await alice.page.getByTestId('pcu-vis-roles').check();
    await alice.page.getByTestId('pcu-dialog-roles').fill('Engineer');
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText('Shared with Engineer');
    await bob.page.reload();
    await expect(bob.page.getByTestId('pcu-title')).toContainText(title);
    await expect(bob.page.getByTestId('pcu-title')).toContainText('Alice');
    // (Which roles it is shared with is told only to who may change it.)
    await expect(bob.page.locator('.pcu-title__meta')).toContainText('Shared with roles');
    await expect(bob.page.locator('.pcu-title__meta')).not.toContainText('Engineer');
    await openTab(bob.page, 'charts');
    await expect(bob.page.locator(`[data-testid=pcu-chart-item][data-id="${id}"]`)).toBeVisible();
    await bob.page.getByTestId('pcu-chart-menu').click();
    await expect(bob.page.getByTestId('pcu-delete')).toHaveCount(0);
    await expect(bob.page.getByTestId('pcu-rename')).toHaveCount(0);
    await bob.page.keyboard.press('Escape');
    await preset(bob.page, '1h');
    await expect(bob.page.getByTestId('pcu-save')).toHaveCount(0);
    await bob.page.getByTestId('pcu-chart-menu').click();
    await expect(bob.page.getByTestId('pcu-save-copy')).toBeEnabled();
    await bob.page.keyboard.press('Escape');

    // Anonymous: no access to a role-shared chart.
    const anon = await sessionAs(browser, null, `/trends/${id}`);
    await expect(anon.page.getByTestId('pcu-notice')).toContainText('You do not have access');
    await expect(anon.page.locator('body')).not.toContainText(title);

    // Shared with everyone: anonymous opens it.
    await alice.page.getByTestId('pcu-share').click();
    await alice.page.getByTestId('pcu-vis-everyone').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText('Shared with everyone');
    await anon.page.reload();
    await expect(anon.page.getByTestId('pcu-title')).toContainText(title);

    // Bob saves a copy of his own.
    await chartAction(bob.page, 'pcu-save-copy');
    await expect(bob.page.getByTestId('pcu-dialog-title')).toHaveValue(`Copy of ${title}`);
    await bob.page.getByTestId('pcu-dialog-ok').click();
    await expect(bob.page.getByTestId('pcu-title')).toContainText(`Copy of ${title}`);
    await expect(bob.page).not.toHaveURL(new RegExp(id));

    // Rename, then delete with confirmation; links then say it was deleted.
    await chartAction(alice.page, 'pcu-rename');
    await alice.page.getByTestId('pcu-dialog-title').fill(`${title} renamed`);
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText(`${title} renamed`);
    await chartAction(alice.page, 'pcu-delete');
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    await anon.page.reload();
    // (What shows in its place is said: the view's new chart, not the one the link meant.)
    await expect(anon.page.getByTestId('pcu-notice')).toContainText('This chart was deleted. Showing a new chart instead.');
    await expect(anon.page.locator('body')).not.toContainText(title);

    await anon.context.close();
    await bob.context.close();
    await alice.context.close();
});

test('a link to a chart that does not exist says so', async ({ browser }) => {
    const { context, page } = await sessionAs(browser, null, '/trends/doesNotExist1234');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
    await context.close();
});

test('a chart left open by an admin who is one no longer offers only what the gateway allows', async ({ browser }) => {
    const title = unique('E2E admin no longer');
    const carol = await sessionAs(browser, 'carol');
    await carol.page.getByTestId('pcu-save').click();
    await carol.page.getByTestId('pcu-dialog-title').fill(title);
    await carol.page.getByTestId('pcu-vis-everyone').check();
    await carol.page.getByTestId('pcu-dialog-ok').click();
    await expect(carol.page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const id = carol.page.url().split('#')[0].split('/').pop()!;
    const admin = await sessionAs(browser, 'admin', `/trends/${id}`);
    await expect(admin.page.getByTestId('pcu-title')).toContainText(title);
    // A draft on screen, which stays.
    await preset(admin.page, '1d');
    await expect(admin.page.getByTestId('pcu-changed')).toBeVisible();
    await expect(admin.page.getByTestId('pcu-share')).toBeVisible();
    const gateway = await browser.newPage();
    await gatewayLogin(gateway);
    const was = await editConfiguration(gateway, 'default', { adminRole: 'E2E-nobody' });
    try {
        // The list read again with the configuration: Share, Rename and Delete go; Save a copy stays.
        await expect(admin.page.getByTestId('pcu-share')).toHaveCount(0, { timeout: 30_000 });
        await admin.page.getByTestId('pcu-chart-menu').click();
        await expect(admin.page.getByTestId('pcu-save-copy')).toBeEnabled();
        await expect(admin.page.getByTestId('pcu-rename')).toHaveCount(0);
        await expect(admin.page.getByTestId('pcu-delete')).toHaveCount(0);
        await admin.page.keyboard.press('Escape');
        await expect(admin.page.getByTestId('pcu-title')).toContainText(title);
        await expect(admin.page.getByTestId('pcu-changed')).toBeVisible();
        await expect(admin.page.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    } finally {
        await editConfiguration(gateway, 'default', { adminRole: was.adminRole });
    }
    // An admin again: Share is back.
    await expect(admin.page.getByTestId('pcu-share')).toBeVisible({ timeout: 30_000 });
    await chartAction(carol.page, 'pcu-delete');
    await carol.page.getByTestId('pcu-dialog-ok').click();
    await expect(carol.page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    await gateway.close();
    await admin.context.close();
    await carol.context.close();
});

test('an admin opens and manages a private chart of someone else', async ({ browser }) => {
    const title = unique('E2E admin');
    const carol = await sessionAs(browser, 'carol');
    await carol.page.getByTestId('pcu-save').click();
    await carol.page.getByTestId('pcu-dialog-title').fill(title);
    await carol.page.getByTestId('pcu-dialog-ok').click();
    await expect(carol.page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const id = carol.page.url().split('#')[0].split('/').pop()!;
    const admin = await sessionAs(browser, 'admin', `/trends/${id}`);
    await expect(admin.page.getByTestId('pcu-title')).toContainText(title);
    await chartAction(admin.page, 'pcu-delete');
    await admin.page.getByTestId('pcu-dialog-ok').click();
    await expect(admin.page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    await admin.context.close();
    await carol.context.close();
});

test('after a chart is deleted, loading another saved chart\'s address opens that chart', async ({ browser }) => {
    const alice = await sessionAs(browser, 'alice');
    const page = alice.page;
    const save = async (title: string): Promise<string> => {
        if (await page.getByTestId('pcu-star').isVisible().catch(() => false)) await chartAction(page, 'pcu-new');
        await page.getByTestId('pcu-save').click();
        await page.getByTestId('pcu-dialog-title').fill(title);
        await page.getByTestId('pcu-vis-private').check();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-title')).toContainText(title);
        await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
        return page.url().split('#')[0].split('/').pop()!;
    };
    const gone = unique('E2E deleted first');
    const kept = unique('E2E opened next');
    const a = await save(gone);
    const b = await save(kept);
    // Open A, delete it: the address goes back to the new-chart page.
    await page.goto(`${SESSION}/trends/${a}`);
    await expect(page.getByTestId('pcu-title')).toContainText(gone);
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    // A full load of B's address opens B, not the deleted chart an earlier page parameter named.
    for (const route of [`/trends/${b}`, `/trends/${b}`]) {
        await page.goto(`${SESSION}${route}`);
        await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
        await expect(page.getByTestId('pcu-title')).toContainText(kept);
        await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
        await expect(page).toHaveURL(new RegExp(`/trends/${b}`));
    }
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await alice.context.close();
});

test('a sign-in typed in capitals is the same user: their private chart is still theirs', async ({ browser }) => {
    const title = unique('E2E casing');
    const alice = await sessionAs(browser, 'alice');
    await alice.page.getByTestId('pcu-save').click();
    await alice.page.getByTestId('pcu-dialog-title').fill(title);
    await alice.page.getByTestId('pcu-vis-private').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const id = alice.page.url().split('#')[0].split('/').pop()!;
    await alice.context.close();
    // (Ignition's user source hands over the username as stored, whatever was typed: 8.3.6.)
    const context = await browser.newContext();
    const page = await context.newPage();
    await openChart(page);
    await signIn(page, 'ALICE', PASSWORD, 'alice');
    await page.goto(`${SESSION}/trends/${id}`);
    await expect(page.getByTestId('pcu-title')).toContainText(title);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
    await context.close();
});

test('a title outside ASCII is stored and read back as written', async ({ browser }) => {
    // (The chart tables of the dev stack are on PostgreSQL, a UTF8 database.)
    const title = unique('E2E D\u00e9bit \u6d41\u91cf \u03a9 \ud83d\udca7');
    const alice = await sessionAs(browser, 'alice');
    await alice.page.getByTestId('pcu-save').click();
    await alice.page.getByTestId('pcu-dialog-title').fill(title);
    await alice.page.getByTestId('pcu-dialog-tags').fill('Usine \u00c9t\u00e9/\u5de5\u5834');
    await alice.page.getByTestId('pcu-vis-private').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const id = alice.page.url().split('#')[0].split('/').pop()!;
    await alice.context.close();
    const again = await sessionAs(browser, 'alice', `/trends/${id}`);
    await expect(again.page.getByTestId('pcu-title-text')).toHaveText(title);
    await openTab(again.page, 'charts');
    await expect(again.page.getByText(/\u5de5\u5834/).first()).toBeVisible();
    await again.context.close();
});

test('a delete confirmed after someone saved the chart again is refused and says so', async ({ browser }) => {
    const title = unique('E2E delete race');
    const alice = await sessionAs(browser, 'alice');
    await alice.page.getByTestId('pcu-save').click();
    await alice.page.getByTestId('pcu-dialog-title').fill(title);
    await alice.page.getByTestId('pcu-vis-private').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const id = alice.page.url().split('#')[0].split('/').pop()!;
    // (Alice asks to delete it; before she confirms, her other tab saves new work on it.)
    await chartAction(alice.page, 'pcu-delete');
    const other = await alice.context.newPage();
    await openChart(other, `/trends/${id}`);
    await preset(other, '1d');
    await other.getByTestId('pcu-save').click();
    await expect(other.getByTestId('pcu-changed')).toHaveCount(0);
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByRole('alert')).toContainText('This chart was saved again since you asked to delete it: nothing was deleted.');
    await other.reload();
    await expect(other.getByTestId('pcu-title')).toContainText(title);
    await alice.context.close();
});

test('a Delete opened while a Save is on its way closes once the chart is saved again: the new revision is not deleted', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    // (Holds the browser's next charts.update on its way to the gateway, while `hold` is on.)
    let hold = false;
    let held: string | null = null;
    let toGateway: ((m: string) => void) | null = null;
    await page.routeWebSocket(/\/system\/pws\//, (ws) => {
        const server = ws.connectToServer();
        toGateway = (m) => server.send(m);
        ws.onMessage((m) => {
            const text = String(m);
            if (hold && held === null && text.includes('charts.update')) {
                held = text;
                return;
            }
            server.send(m);
        });
        server.onMessage((m) => ws.send(m));
    });
    await openChart(page, '/trends');
    await signIn(page, 'alice');
    if (!page.url().includes('/trends')) await openChart(page, '/trends');
    const title = unique('E2E delete during save');
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    const id = page.url().split('#')[0].split('/').pop()!;

    await preset(page, '1d');
    await expect(page.getByTestId('pcu-changed')).toBeVisible();
    hold = true;
    await page.getByTestId('pcu-save').click();
    await expect.poll(() => held !== null).toBe(true);
    // Delete asks about the chart as it is now, the save still on its way.
    await chartAction(page, 'pcu-delete');
    await expect(page.getByRole('dialog')).toContainText(`Delete "${title}"?`);
    hold = false;
    toGateway!(held!);
    // The save is answered with a new revision: the dialog that asked about the one before goes.
    await expect(page.getByTestId('pcu-changed')).toHaveCount(0);
    await expect(page.getByTestId('pcu-dialog-ok')).toHaveCount(0);
    await expect(page.getByTestId('pcu-title')).toContainText(title);
    await openChart(page, `/trends/${id}`);
    await expect(page.getByTestId('pcu-title')).toContainText(title);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);

    // Asked again, it deletes the chart as saved now.
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Chart deleted.');
    await context.close();
});

test('a Share dialog open at browser Back closes: the chart Back shows is not shared', async ({ browser }) => {
    const alice = await sessionAs(browser, 'alice');
    const save = async (title: string) => {
        await alice.page.getByTestId('pcu-save').click();
        await alice.page.getByTestId('pcu-dialog-title').fill(title);
        await alice.page.getByTestId('pcu-vis-private').check();
        await alice.page.getByTestId('pcu-dialog-ok').click();
        await expect(alice.page.getByTestId('pcu-title')).toContainText(title);
        return alice.page.url().split('#')[0].split('/').pop()!;
    };
    const first = unique('E2E back first');
    const firstId = await save(first);
    await chartAction(alice.page, 'pcu-new');
    await preset(alice.page, '1d');
    const second = unique('E2E back second');
    await save(second);
    // The first chart opened from the list: a page of its own in the tab's history.
    await openTab(alice.page, 'charts');
    await alice.page.getByTestId('pcu-charts-mine').locator(`[data-testid=pcu-chart-item][data-id="${firstId}"]`).click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText(first);

    // Share opened on the first chart, with everyone chosen, then browser Back to the second.
    await alice.page.getByTestId('pcu-share').click();
    await alice.page.getByTestId('pcu-vis-everyone').check();
    await alice.page.goBack();
    await expect(alice.page.getByTestId('pcu-title')).toContainText(second);
    await expect(alice.page.getByTestId('pcu-save-dialog')).toHaveCount(0);
    await expect(alice.page.getByTestId('pcu-title')).not.toContainText('Shared');
    // Forward again: the first chart is still private.
    await alice.page.goForward();
    await expect(alice.page.getByTestId('pcu-title')).toContainText(first);
    await expect(alice.page.getByTestId('pcu-title')).not.toContainText('Shared');
    await alice.context.close();
});
