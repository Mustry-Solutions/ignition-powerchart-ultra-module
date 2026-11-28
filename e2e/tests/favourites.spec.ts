import { Page } from '@playwright/test';
import { chartAction, expect, openChart, openTab, sessionAs, test, unique } from './helpers';

test.describe.configure({ mode: 'serial' });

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

/** Opens one of the user's charts from the Charts tab. */
async function openFromList(page: Page, id: string, title: string): Promise<void> {
    await openTab(page, 'charts');
    await page.getByTestId('pcu-charts-mine').locator(`[data-testid=pcu-chart-item][data-id="${id}"]`).click();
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
    await bob.page.getByTestId('pcu-chart-sort-stars').click();
    await expect(bob.page.getByTestId('pcu-chart-sort-stars')).toHaveAttribute('aria-pressed', 'true');
    const order = await bob.page.getByTestId('pcu-charts-shared').getByTestId('pcu-chart-item').evaluateAll(
        (els) => els.map((e) => e.getAttribute('data-id')));
    expect(order.indexOf(id)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(id)).toBeLessThan(order.indexOf(quietId));

    // Alice sees the new count in her list and on her title bar after a refresh.
    await alice.page.getByRole('button', { name: 'Refresh the list' }).click();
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

test('a star to a chart made private says "no access", one to a deleted chart "removed", never the title', async ({ browser }) => {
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
    // Her own star went with it: no "removed" row for the one who deleted it.
    await openTab(alice.page, 'charts');
    await alice.page.getByRole('button', { name: 'Refresh the list' }).click();
    await expect(alice.page.getByTestId('pcu-favourites')).not.toContainText('Removed chart');
    await expect(alice.page.locator(`[data-testid=pcu-fav-gone][data-id="${doomedId}"]`)).toHaveCount(0);

    await bob.page.getByRole('button', { name: 'Refresh the list' }).click();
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
        await check.getByRole('button', { name: 'Refresh the list' }).click();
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
    await bob.page.getByRole('button', { name: 'Refresh the list' }).click();
    await expect(row(bob.page, 'pcu-favourites', id)).toContainText(secret);
    await row(bob.page, 'pcu-favourites', id).getByTestId('pcu-chart-star').click();
    await expect(row(bob.page, 'pcu-favourites', id)).toHaveCount(0);

    await remove(alice.page, id, secret);
    await bob.context.close();
    await alice.context.close();
});

test('a star is pending until the gateway answers, and one not answered before a reload is sent again after it', async ({ browser }) => {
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
    // chart that starts after the reload sends it.
    await bob.page.evaluate((chart) => sessionStorage.setItem('pcu-star-wishes',
        JSON.stringify([{ user: 'bob', config: 'default', id: chart, on: false, at: Date.now() }])), id);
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
});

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
