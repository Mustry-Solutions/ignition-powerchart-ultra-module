import { execFileSync } from 'child_process';
import { Page } from '@playwright/test';
import { chartAction, exclusive, expect, openChart, openTab, sessionAs, test, unique } from './helpers';

test.describe.configure({ mode: 'serial' });

// (Bob's removed stars are his, not a test's: Clear removed takes off all of them. The tests that
// count them hold `bob-stars`, so a copy of this file running beside them changes none.)

/** SQL in the stack's own database (PCU_STACK names a second stack, from its .env.local). */
function sql(statement: string): string {
    return execFileSync('docker', ['exec', `${process.env.PCU_STACK || 'pcu'}-db`, 'psql', '-U', 'powerchart', '-d', 'powerchart', '-tA',
        '-c', statement], { encoding: 'utf8' }).trim();
}

/** Saves what is on screen as a new chart; returns its id. */
async function saveNew(page: Page, title: string, vis: 'private' | 'everyone'): Promise<string> {
    if (await page.getByTestId('pcu-star').isVisible().catch(() => false)) await chartAction(page, 'pcu-new');
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId(`pcu-vis-${vis}`).check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-title')).toContainText(title);
    await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    return page.url().split('#')[0].split('/').pop()!;
}

/** Opens one of the user's charts from the Charts tab (one already on screen stays as it is). */
async function openFromList(page: Page, id: string, title: string): Promise<void> {
    await openTab(page, 'charts');
    const item = page.getByTestId('pcu-charts-mine').locator(`[data-testid=pcu-chart-item][data-id="${id}"]`);
    // (A click on the chart on screen opens it again: it is replaced once the gateway answers, and a
    // dialog opened before that closes with it. Its title is the same meanwhile, so nothing here
    // could wait for that.)
    if (!/\bpcu-chart--current\b/.test(await item.getAttribute('class') ?? '')) await item.click();
    await expect(page.getByTestId('pcu-title')).toContainText(title);
}

/** Deletes one of the user's charts. */
async function remove(page: Page, id: string, title: string): Promise<void> {
    await openFromList(page, id, title);
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Chart deleted');
}

const row = (page: Page, section: string, id: string) =>
    page.getByTestId(section).locator('.pcu-chartrow').filter({ has: page.locator(`[data-id="${id}"]`) });

test('anonymous sessions cannot star, and are told so where the star is', async ({ browser }) => {
    const alice = await sessionAs(browser, 'alice');
    const title = unique('E2E fav anon');
    const id = await saveNew(alice.page, title, 'everyone');
    const anon = await sessionAs(browser, null, `/trends/${id}`);
    await expect(anon.page.getByTestId('pcu-title')).toContainText(title);
    const star = anon.page.getByTestId('pcu-star');
    await expect(star).toHaveAttribute('title', /Sign in to star charts/);
    await expect(star).toHaveAttribute('aria-label', /^Sign in to star charts/);
    await star.click();
    await expect(anon.page.getByTestId('pcu-toast')).toContainText('Sign in to star charts');
    await openTab(anon.page, 'charts');
    await expect(anon.page.getByTestId('pcu-fav-signin')).toHaveText('Sign in to star charts and keep them here.');
    await row(anon.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-star').click();
    await expect(anon.page.getByTestId('pcu-toast')).toContainText('Sign in to star charts');
    await expect(row(anon.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-star')).toHaveAttribute('aria-label', /^Sign in to star charts/);
    await chartAction(alice.page, 'pcu-delete');
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await anon.context.close();
    await alice.context.close();
});

test('star from the title and the list, the count across users, sort by it, unstar', async ({ browser }) => {
    const alice = await sessionAs(browser, 'alice');
    const popular = unique('E2E fav popular');
    const quiet = unique('E2E fav quiet');
    const quietId = await saveNew(alice.page, quiet, 'everyone');
    const id = await saveNew(alice.page, popular, 'everyone');

    // Alice stars her chart from its title bar.
    const star = alice.page.getByTestId('pcu-star');
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    await expect(alice.page.getByTestId('pcu-toast')).toContainText('Added to your favourites');
    await expect(alice.page.getByTestId('pcu-star-count')).toHaveText('1');
    await openTab(alice.page, 'charts');
    const aliceFav = row(alice.page, 'pcu-favourites', id);
    await expect(aliceFav).toContainText(popular);
    await expect(aliceFav.getByTestId('pcu-chart-star')).toHaveAttribute('aria-pressed', 'true');
    // Favourites come first in the tab.
    const sections = alice.page.locator('.pcu-panel__body .pcu-section > .pcu-h');
    await expect(sections.first()).toHaveText('Favourites');

    // Bob stars it from the chart list: two people now, a count and never who.
    const bob = await sessionAs(browser, 'bob');
    await openTab(bob.page, 'charts');
    const bobRow = row(bob.page, 'pcu-charts-shared', id);
    await expect(bobRow.getByTestId('pcu-chart-stars')).toHaveText('1');
    await bobRow.getByTestId('pcu-chart-star').click();
    await expect(bobRow.getByTestId('pcu-chart-star')).toHaveAttribute('aria-pressed', 'true');
    await expect(bobRow.getByTestId('pcu-chart-stars')).toHaveText('2');
    await expect(bobRow.getByTestId('pcu-chart-star')).toHaveAttribute('title', /Starred by 2 people/);
    await expect(bobRow.getByTestId('pcu-chart-star')).not.toHaveAttribute('title', /alice|bob/i);
    await expect(row(bob.page, 'pcu-favourites', id)).toContainText(popular);
    // The quiet chart has no stars, so no count.
    await expect(row(bob.page, 'pcu-charts-shared', quietId).getByTestId('pcu-chart-stars')).toHaveCount(0);

    // Most starred: the popular chart comes before the quiet one.
    await bob.page.getByTestId('pcu-chart-sort').selectOption('starred');
    const order = await bob.page.getByTestId('pcu-charts-shared').getByTestId('pcu-chart-item').evaluateAll(
        (els) => els.map((e) => e.getAttribute('data-id')));
    expect(order.indexOf(id)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(id)).toBeLessThan(order.indexOf(quietId));

    // Alice sees the new count in her list and on her title bar after a refresh.
    await alice.page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(row(alice.page, 'pcu-charts-mine', id).getByTestId('pcu-chart-stars')).toHaveText('2');
    await alice.page.reload();
    await expect(alice.page.getByTestId('pcu-star-count')).toHaveText('2');

    // Bob opens it from his favourites, and takes the star off from the title bar.
    await row(bob.page, 'pcu-favourites', id).getByTestId('pcu-chart-item').click();
    await expect(bob.page.getByTestId('pcu-title')).toContainText(popular);
    await expect(bob.page.getByTestId('pcu-star')).toHaveAttribute('aria-pressed', 'true');
    await bob.page.getByTestId('pcu-star').click();
    await expect(bob.page.getByTestId('pcu-star')).toHaveAttribute('aria-pressed', 'false');
    await expect(bob.page.getByTestId('pcu-toast')).toContainText('Removed from your favourites');
    await openTab(bob.page, 'charts');
    await expect(row(bob.page, 'pcu-favourites', id)).toHaveCount(0);
    await expect(row(bob.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-stars')).toHaveText('1');

    // Alice unstars from her Favourites list.
    await openTab(alice.page, 'charts');
    await aliceFav.getByTestId('pcu-chart-star').click();
    await expect(row(alice.page, 'pcu-favourites', id)).toHaveCount(0);
    await expect(row(alice.page, 'pcu-charts-mine', id).getByTestId('pcu-chart-star')).toHaveAttribute('aria-pressed', 'false');

    await remove(alice.page, id, popular);
    await remove(alice.page, quietId, quiet);
    await bob.context.close();
    await alice.context.close();
});

test('a star to a chart made private says "no access", one to a deleted chart "removed", never the title', async ({ browser }) => exclusive('bob-stars', async () => {
    const alice = await sessionAs(browser, 'alice');
    const secret = unique('E2E fav secret');
    const doomed = unique('E2E fav doomed');
    const doomedId = await saveNew(alice.page, doomed, 'everyone');
    const id = await saveNew(alice.page, secret, 'everyone');
    // Alice stars the one she will delete.
    await openTab(alice.page, 'charts');
    await row(alice.page, 'pcu-charts-mine', doomedId).getByTestId('pcu-chart-star').click();
    await expect(row(alice.page, 'pcu-favourites', doomedId)).toBeVisible();

    const bob = await sessionAs(browser, 'bob');
    await openTab(bob.page, 'charts');
    for (const x of [id, doomedId]) {
        await row(bob.page, 'pcu-charts-shared', x).getByTestId('pcu-chart-star').click();
        await expect(row(bob.page, 'pcu-favourites', x)).toBeVisible();
    }

    // Alice makes one private and deletes the other.
    await alice.page.getByTestId('pcu-share').click();
    await alice.page.getByTestId('pcu-vis-private').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText('Private');
    await remove(alice.page, doomedId, doomed);
    // Her own star stays (a restore brings it back): a "removed" row for her too, never the title.
    await openTab(alice.page, 'charts');
    await alice.page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const ownRemoved = alice.page.locator(`[data-testid=pcu-fav-gone][data-id="${doomedId}"]`);
    await expect(ownRemoved).toHaveAttribute('data-status', 'removed');
    await expect(ownRemoved).toContainText('Removed chart');
    await expect(alice.page.getByTestId('pcu-favourites')).not.toContainText(doomed);

    await bob.page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const noAccess = bob.page.locator(`[data-testid=pcu-fav-gone][data-id="${id}"]`);
    await expect(noAccess).toHaveAttribute('data-status', 'noAccess');
    await expect(noAccess).toContainText('No access');
    await expect(noAccess).toContainText('It is no longer shared with you.');
    const removed = bob.page.locator(`[data-testid=pcu-fav-gone][data-id="${doomedId}"]`);
    await expect(removed).toHaveAttribute('data-status', 'removed');
    await expect(removed).toContainText('Removed chart');
    await expect(bob.page.locator('body')).not.toContainText(secret);
    await expect(bob.page.locator('body')).not.toContainText(doomed);
    await expect(row(bob.page, 'pcu-charts-shared', id)).toHaveCount(0);

    // Bob takes the star off the removed one; the other stays and says why.
    await row(bob.page, 'pcu-favourites', doomedId).getByTestId('pcu-chart-star').click();
    await expect(removed).toHaveCount(0);
    // (Once the gateway has it, seen from another page of Bob's session: a reload at once could
    // overtake the request.)
    const check = await bob.context.newPage();
    await openChart(check);
    await openTab(check, 'charts');
    await expect(check.locator(`[data-testid=pcu-fav-gone][data-id="${id}"]`)).toBeVisible();
    await expect.poll(async () => {
        await check.getByRole('button', { name: 'Refresh', exact: true }).click();
        return check.locator(`[data-testid=pcu-fav-gone][data-id="${doomedId}"]`).count();
    }).toBe(0);
    await check.close();
    await openChart(bob.page);
    await openTab(bob.page, 'charts');
    await expect(bob.page.locator(`[data-testid=pcu-fav-gone][data-id="${id}"]`)).toBeVisible();
    await expect(bob.page.locator(`[data-testid=pcu-fav-gone][data-id="${doomedId}"]`)).toHaveCount(0);

    // Shared again: back as a chart he may open.
    await openFromList(alice.page, id, secret);
    await alice.page.getByTestId('pcu-share').click();
    await alice.page.getByTestId('pcu-vis-everyone').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText('Shared with everyone');
    await bob.page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(row(bob.page, 'pcu-favourites', id)).toContainText(secret);
    await row(bob.page, 'pcu-favourites', id).getByTestId('pcu-chart-star').click();
    await expect(row(bob.page, 'pcu-favourites', id)).toHaveCount(0);

    await remove(alice.page, id, secret);
    await bob.context.close();
    await alice.context.close();
}));

test('removed stars say when, and Clear removed takes them off, not one without access', async ({ browser }) => exclusive('bob-stars', async () => {
    const alice = await sessionAs(browser, 'alice');
    const a = unique('E2E fav gone a');
    const b = unique('E2E fav gone b');
    const kept = unique('E2E fav kept');
    const aId = await saveNew(alice.page, a, 'everyone');
    const bId = await saveNew(alice.page, b, 'everyone');
    const keptId = await saveNew(alice.page, kept, 'everyone');
    const bob = await sessionAs(browser, 'bob');
    await openTab(bob.page, 'charts');
    for (const x of [aId, bId, keptId]) {
        await row(bob.page, 'pcu-charts-shared', x).getByTestId('pcu-chart-star').click();
        await expect(row(bob.page, 'pcu-favourites', x)).toBeVisible();
        // (A second apart, so even their stars' times differ.)
        await bob.page.waitForTimeout(1100);
    }
    // Alice makes one private and deletes the other two, a second apart.
    await alice.page.getByTestId('pcu-share').click();
    await alice.page.getByTestId('pcu-vis-private').check();
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-title')).toContainText('Private');
    await remove(alice.page, aId, a);
    // (A second apart, and the first one's message gone, so the next one is the second's.)
    await expect(alice.page.getByTestId('pcu-toast')).toHaveCount(0, { timeout: 15_000 });
    await alice.page.waitForTimeout(1100);
    await remove(alice.page, bId, b);

    const gone = (id: string) => bob.page.locator(`[data-testid=pcu-fav-gone][data-id="${id}"]`);
    // (Once the gateway has both deletions.)
    await expect.poll(async () => {
        await bob.page.getByRole('button', { name: 'Refresh', exact: true }).click();
        return bob.page.locator('[data-testid=pcu-fav-gone][data-status=removed]')
            .evaluateAll((els, ids) => els.filter((e) => ids.includes(e.getAttribute('data-id') ?? '')).length, [aId, bId]);
    }).toBe(2);
    await expect(gone(aId)).toHaveAttribute('data-status', 'removed');
    // Two removed rows are told apart by when they were deleted and starred; nothing of the chart.
    const whenA = await gone(aId).getByTestId('pcu-fav-gone-when').innerText();
    const whenB = await gone(bId).getByTestId('pcu-fav-gone-when').innerText();
    expect(whenA).toMatch(/^Deleted \w{3} \d+ \w{3}(?: \d{4})? \d\d:\d\d(:\d\d)?\. Starred \w{3} \d+ \w{3}(?: \d{4})? \d\d:\d\d(:\d\d)?\.$/);
    expect(whenB).not.toBe(whenA);
    await expect(gone(keptId)).toHaveAttribute('data-status', 'noAccess');
    await expect(gone(keptId).getByTestId('pcu-fav-gone-when')).toHaveText(/^Starred /);
    await expect(bob.page.locator('body')).not.toContainText(a);
    await expect(bob.page.locator('body')).not.toContainText(kept);
    // One action clears every removed star of a chart that can no longer be restored (deleted more than 30
    // days ago: the first, its deletion moved back); one deleted lately stays, as a restore brings it back,
    // and so does the one without access (it may be shared again).
    sql(`UPDATE pcu_chart SET deleted_at = ${Date.now() - 31 * 24 * 3600_000} WHERE chart_id = '${aId}'`);
    await bob.page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const clear = bob.page.getByTestId('pcu-fav-clear');
    await expect(clear).toHaveText(/^Clear removed \((\d+)\)$/);
    await clear.click();
    await expect(gone(aId)).toHaveCount(0);
    await expect(gone(bId)).toBeVisible();
    await expect(gone(keptId)).toBeVisible();
    // (Once it can no longer be restored either: taken off too.)
    sql(`UPDATE pcu_chart SET deleted_at = ${Date.now() - 31 * 24 * 3600_000} WHERE chart_id = '${bId}'`);
    await expect(async () => {
        await bob.page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await clear.click({ timeout: 2000 });
        await expect(gone(bId)).toHaveCount(0, { timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect.poll(async () => {
        await bob.page.getByRole('button', { name: 'Refresh', exact: true }).click();
        return bob.page.locator('[data-testid=pcu-fav-gone][data-status=removed]')
            .evaluateAll((els, ids) => els.filter((e) => ids.includes(e.getAttribute('data-id') ?? '')).length, [aId, bId]);
    }).toBe(0);
    // (Bob's stars of charts deleted lately by other tests stay: nothing is left to clear.)
    await expect(clear).toHaveCount(0);
    await row(bob.page, 'pcu-favourites', keptId).getByTestId('pcu-chart-star').click();
    await expect(gone(keptId)).toHaveCount(0);

    await remove(alice.page, keptId, kept);
    await bob.context.close();
    await alice.context.close();
}));

test('a chart open in one session and deleted in another says so there, and keeps the view as an unsaved chart', async ({ browser }) => {
    const alice = await sessionAs(browser, 'alice');
    const title = unique('E2E open then deleted');
    const id = await saveNew(alice.page, title, 'everyone');
    const bob = await sessionAs(browser, 'bob', `/trends/${id}`);
    await expect(bob.page.getByTestId('pcu-title')).toContainText(title);
    const pens = await bob.page.getByTestId('pcu-legend-item').count();
    // (His Charts tab, read while the chart was there.)
    await openTab(bob.page, 'charts');
    await expect(bob.page.getByTestId('pcu-chart-item').filter({ hasText: title })).toHaveCount(1);
    await remove(alice.page, id, title);
    // Bob comes back to his window: one read of the chart says it is gone.
    await bob.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(bob.page.getByTestId('pcu-notice')).toHaveText(/^This chart was deleted\. What is on screen stays as an unsaved chart/);
    await expect(bob.page.getByTestId('pcu-title')).not.toContainText(title);
    await expect(bob.page.getByTestId('pcu-title')).toContainText('Unsaved chart');
    await expect(bob.page.getByTestId('pcu-star')).toHaveCount(0);
    await expect(bob.page.getByTestId('pcu-legend-item')).toHaveCount(pens);
    await expect(bob.page).not.toHaveURL(new RegExp(id));
    // The Charts list is read again: the deleted chart is gone from it without Refresh.
    await expect(bob.page.getByTestId('pcu-chart-item').filter({ hasText: title })).toHaveCount(0);
    await expect(bob.page.locator('.pcu-panel')).not.toContainText(title);
    await bob.context.close();
    await alice.context.close();
});

test('a star is pending until the gateway answers, and one not answered before a reload is sent again after it', async ({ browser }) => exclusive('bob-stars', async () => {
    const alice = await sessionAs(browser, 'alice');
    const title = unique('E2E fav reload');
    const id = await saveNew(alice.page, title, 'everyone');
    const bob = await sessionAs(browser, 'bob');
    await openTab(bob.page, 'charts');
    const star = () => row(bob.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-star');
    await expect(star()).toHaveAttribute('aria-pressed', 'false');
    // (Pending from the click on: read as soon as React has rendered the click, long before the
    // gateway's answer can come back over the network.)
    const atClick = await star().evaluate(async (el) => {
        (el as HTMLElement).click();
        await new Promise((r) => setTimeout(r, 0));
        return [el.getAttribute('data-status'), el.getAttribute('aria-busy'), el.getAttribute('aria-pressed'), el.getAttribute('title')];
    });
    expect(atClick.slice(0, 3)).toEqual(['pending', 'true', 'true']);
    expect(atClick[3]).toMatch(/Adding to your favourites/);
    await expect(star()).not.toHaveAttribute('data-status', /./, { timeout: 15_000 });
    await expect(star()).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => bob.page.evaluate(() => sessionStorage.getItem('pcu-star-wishes'))).toBeNull();
    // A wish left in the tab, as a reload right after a click leaves it (the click never sent): the
    // chart that starts after the reload sends it. (Bob of the gateway's identity provider
    // 'default': a wish names the identity source with the username.)
    await bob.page.evaluate((chart) => sessionStorage.setItem('pcu-star-wishes',
        JSON.stringify([{ source: 'default', user: 'bob', config: 'default', id: chart, on: false, at: Date.now() }])), id);
    await bob.page.reload();
    await expect(bob.page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
    await expect(bob.page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await openTab(bob.page, 'charts');
    await expect(star()).toHaveAttribute('aria-pressed', 'false', { timeout: 30_000 });
    await expect.poll(() => bob.page.evaluate(() => sessionStorage.getItem('pcu-star-wishes'))).toBeNull();
    // (Stored on the gateway: a fresh session sees it too.)
    const again = await sessionAs(browser, 'bob');
    await openTab(again.page, 'charts');
    await expect(row(again.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-star')).toHaveAttribute('aria-pressed', 'false');
    // And a click followed at once by a reload is kept, whether or not it left the page in time.
    await row(again.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-star').click();
    await again.page.reload();
    await expect(again.page.getByTestId('pcu-root')).toBeVisible({ timeout: 60_000 });
    await expect(again.page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await openTab(again.page, 'charts');
    await expect(row(again.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-star')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
    const third = await sessionAs(browser, 'bob');
    await openTab(third.page, 'charts');
    await expect(row(third.page, 'pcu-charts-shared', id).getByTestId('pcu-chart-star')).toHaveAttribute('aria-pressed', 'true');
    await remove(alice.page, id, title);
    await third.context.close();
    await again.context.close();
    await bob.context.close();
    await alice.context.close();
}));

test('a star the gateway refuses goes back and says so at the star', async ({ browser }) => {
    const alice = await sessionAs(browser, 'alice');
    const title = unique('E2E fav refused');
    const id = await saveNew(alice.page, title, 'everyone');
    const bob = await sessionAs(browser, 'bob', `/trends/${id}`);
    await expect(bob.page.getByTestId('pcu-title')).toContainText(title);
    await chartAction(alice.page, 'pcu-delete');
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    const star = bob.page.getByTestId('pcu-star');
    await star.click();
    await expect(star).toHaveAttribute('data-status', 'failed');
    await expect(star).toHaveAttribute('aria-pressed', 'false');
    await expect(star.getByTestId('pcu-star-failed')).toHaveText('Not saved');
    await expect(star).toHaveAttribute('title', /^Not saved: .+ Click to try again\./);
    await bob.context.close();
    await alice.context.close();
});
