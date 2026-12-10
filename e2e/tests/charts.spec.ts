import { Page } from '@playwright/test';
import { chartAction, expect, openChart, openTab, sessionAs, signIn, test, unique } from './helpers';

test.describe.configure({ mode: 'serial' });

/** Saves the chart on screen as a new chart with these tags (typed, each with Enter); answers its id. */
async function saveAs(page: Page, title: string, tags: string[], visibility: 'private' | 'everyone' = 'everyone'): Promise<string> {
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    for (const tag of tags) {
        await page.getByTestId('pcu-dialog-tags').fill(tag);
        await page.getByTestId('pcu-dialog-tags').press('Enter');
    }
    await expect(page.getByTestId('pcu-tag-chosen')).toHaveCount(tags.length);
    await page.getByTestId(`pcu-vis-${visibility}`).check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    return page.url().split('#')[0].split('/').pop()!;
}

/** A new chart on screen, so the next save is a chart of its own. */
async function newChart(page: Page): Promise<void> {
    await chartAction(page, 'pcu-new');
    await expect(page).not.toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
}

const rowOf = (page: Page, id: string) => page.locator(`[data-testid=pcu-chart-row][data-id="${id}"]`);

/** The Charts tab read again until the chart is listed, filtered by this text. */
async function listed(page: Page, filter: string, id: string): Promise<void> {
    await openTab(page, 'charts');
    await page.getByLabel('Filter saved charts').fill(filter);
    await expect(async () => {
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(rowOf(page, id).first()).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
}

test('grouped by person, each owner has one heading; two tags picked show the charts with both', async ({ browser }) => {
    const run = unique('E2E list');
    const kiln = `Kiln ${run.split(' ').pop()}`;
    const energy = `Energy ${run.split(' ').pop()}`;
    const alice = await sessionAs(browser, 'alice');
    const both = await saveAs(alice.page, `${run} both`, [kiln, energy]);
    await newChart(alice.page);
    const onlyKiln = await saveAs(alice.page, `${run} kiln`, [kiln]);
    const bob = await sessionAs(browser, 'bob');
    const onlyEnergy = await saveAs(bob.page, `${run} energy`, [energy]);

    const carol = await sessionAs(browser, 'carol');
    await listed(carol.page, run, onlyEnergy);
    await expect(rowOf(carol.page, both)).toBeVisible();
    await expect(rowOf(carol.page, onlyKiln)).toBeVisible();
    // Grouped by person by default: Alice's two charts under one heading, Bob's under another.
    await expect(carol.page.getByTestId('pcu-chart-group-by')).toHaveValue('person');
    const shared = carol.page.getByTestId('pcu-charts-shared');
    const groups = shared.getByTestId('pcu-chart-group');
    await expect(groups).toHaveCount(2);
    const aliceGroup = groups.filter({ has: rowOf(carol.page, both) });
    await expect(aliceGroup).toHaveCount(1);
    await expect(aliceGroup.getByTestId('pcu-chart-row')).toHaveCount(2);
    await expect(groups.filter({ has: rowOf(carol.page, onlyEnergy) }).getByTestId('pcu-chart-row')).toHaveCount(1);
    // (The owner is the heading, not repeated in each row.)
    await expect(aliceGroup.getByTestId('pcu-chart-owner')).toHaveCount(0);
    // Each row shows its tags.
    await expect(rowOf(carol.page, both).getByTestId('pcu-chart-tags')).toContainText(kiln);
    await expect(rowOf(carol.page, both).getByTestId('pcu-chart-tags')).toContainText(energy);

    // Two tags picked: only the chart that carries both.
    const chip = (tag: string) => carol.page.locator(`[data-testid=pcu-tag-filter-chip][data-tag="${tag}"]`);
    // (A gateway with many tags shows the first ones; the rest are behind "more".)
    const more = carol.page.getByTestId('pcu-tag-filter-more');
    if (await more.isVisible()) await more.click();
    await chip(kiln).click();
    await expect(chip(kiln)).toHaveAttribute('aria-pressed', 'true');
    await expect(rowOf(carol.page, onlyKiln)).toBeVisible();
    await expect(rowOf(carol.page, onlyEnergy)).toHaveCount(0);
    await chip(energy).click();
    await expect(rowOf(carol.page, both)).toBeVisible();
    await expect(rowOf(carol.page, onlyKiln)).toHaveCount(0);
    await expect(rowOf(carol.page, onlyEnergy)).toHaveCount(0);
    // Clear filters takes the tags off and the typed text too.
    await carol.page.getByLabel('Filter saved charts').fill('E2E');
    await expect(carol.page.getByTestId('pcu-tag-filter-clear')).toHaveText('Clear filters');
    await carol.page.getByTestId('pcu-tag-filter-clear').click();
    await expect(carol.page.getByLabel('Filter saved charts')).toHaveValue('');
    // (No chip is picked now; an unpicked one may go back behind "more".)
    await expect(carol.page.locator('[data-testid=pcu-tag-filter-chip][aria-pressed=true]')).toHaveCount(0);
    await expect(rowOf(carol.page, onlyEnergy)).toBeVisible();
    await expect(rowOf(carol.page, onlyKiln)).toBeVisible();

    // Grouped by tag: a heading per tag, a chart under each of its tags.
    await carol.page.getByTestId('pcu-chart-group-by').selectOption('tag');
    const byTag = carol.page.getByTestId('pcu-charts-bytag').getByTestId('pcu-chart-group');
    // (By its heading: a row's own tag chips name the other tag too.)
    const tagGroup = (tag: string) => byTag.filter({ has: carol.page.getByTestId('pcu-chart-tag-head').filter({ hasText: tag }) });
    await expect(tagGroup(kiln).getByTestId('pcu-chart-row')).toHaveCount(2);
    await expect(tagGroup(energy).getByTestId('pcu-chart-row')).toHaveCount(2);
    // The choice is kept by the browser.
    await openChart(carol.page);
    await openTab(carol.page, 'charts');
    await expect(carol.page.getByTestId('pcu-chart-group-by')).toHaveValue('tag');
    await carol.page.getByTestId('pcu-chart-group-by').selectOption('person');

    for (const s of [alice, bob, carol]) await s.context.close();
});

test('opens are counted and shown per week', async ({ browser }) => {
    const title = unique('E2E usage');
    const alice = await sessionAs(browser, 'alice');
    const id = await saveAs(alice.page, title, []);
    // Bob opens it twice by its link: one open a minute per person and chart counts.
    const bob = await sessionAs(browser, 'bob', `/trends/${id}`);
    await expect(bob.page.getByTestId('pcu-title')).toContainText(title);
    await listed(alice.page, title, id);
    const opens = rowOf(alice.page, id).getByTestId('pcu-chart-opens');
    await expect(async () => {
        await alice.page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(opens).toHaveText(/^[1-9]/, { timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect(rowOf(alice.page, id).getByTestId('pcu-chart-usage')).toHaveAttribute('title', /by [1-9]\d* (person|people) in the last 30 days/);
    await rowOf(alice.page, id).getByTestId('pcu-chart-usage').click();
    const dialog = alice.page.getByTestId('pcu-usage');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('pcu-usage-bars')).toBeVisible();
    await expect(dialog.getByTestId('pcu-usage-opens')).toHaveText(/^[1-9]/);
    await expect(dialog.getByTestId('pcu-usage-viewers')).toHaveText(/^[1-9]/);
    // A bar per week, each reached from the keyboard with its week's counts said.
    const bars = dialog.getByTestId('pcu-usage-week-bar');
    await expect(bars).toHaveCount(26);
    await expect(bars.last()).toHaveAttribute('aria-label', /^This week: [1-9]\d* opens? by /);
    await bars.last().focus();
    await expect(dialog.getByTestId('pcu-usage-week')).toHaveText(/^This week: [1-9]/);
    // Counts only: a person is a keyed code, and the dialog says since when it counts.
    await expect(dialog.getByTestId('pcu-usage-note')).toContainText('A person is kept as a keyed code');
    await expect(dialog.getByTestId('pcu-usage-since')).toContainText('Opens are counted since');
    await alice.page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // The chart menu has it too, for the chart on screen.
    await chartAction(alice.page, 'pcu-usage-item');
    await expect(alice.page.getByTestId('pcu-usage')).toContainText(title);
    await alice.page.keyboard.press('Escape');
    for (const s of [alice, bob]) await s.context.close();
});

test('an admin sees a private chart of someone else in the list and deletes it there', async ({ browser }) => {
    const title = unique('E2E admin list');
    const carol = await sessionAs(browser, 'carol');
    const id = await saveAs(carol.page, title, ['Cleanup'], 'private');
    // (Bob, no admin, does not see it.)
    const bob = await sessionAs(browser, 'bob');
    await openTab(bob.page, 'charts');
    await bob.page.getByLabel('Filter saved charts').fill(title);
    await expect(bob.page.getByTestId('pcu-chart-row')).toHaveCount(0);
    await expect(bob.page.getByTestId('pcu-chart-unused')).toHaveCount(0);

    const admin = await sessionAs(browser, 'admin');
    await listed(admin.page, title, id);
    await expect(rowOf(admin.page, id).getByTestId('pcu-chart-item')).toHaveAttribute('title', /Private/);
    // The admins' clean-up filter, read on the gateway: a chart made just now is not unused.
    const unused = admin.page.getByTestId('pcu-chart-unused');
    await expect(unused).toHaveText(/^Not opened (in 90 days|since )/);
    await unused.click();
    await expect(unused).toHaveAttribute('aria-pressed', 'true');
    await expect(admin.page.getByTestId('pcu-unused-loading')).toHaveCount(0, { timeout: 30_000 });
    await expect(admin.page.getByTestId('pcu-unused-error')).toHaveCount(0);
    // One flat list in the gateway's order: no favourites, no grouping, no sort of its own.
    await expect(admin.page.getByTestId('pcu-charts-unused')).toBeVisible();
    await expect(admin.page.getByTestId('pcu-favourites')).toHaveCount(0);
    await expect(admin.page.getByTestId('pcu-chart-group-by')).toBeDisabled();
    await expect(admin.page.getByTestId('pcu-chart-sort')).toBeDisabled();
    await expect(rowOf(admin.page, id)).toHaveCount(0);
    await unused.click();
    await rowOf(admin.page, id).getByTestId('pcu-chart-delete').click();
    await expect(admin.page.getByTestId('pcu-confirm')).toContainText(title);
    await admin.page.getByTestId('pcu-dialog-ok').click();
    await expect(admin.page.getByTestId('pcu-toast')).toContainText('was deleted');
    await expect(rowOf(admin.page, id)).toHaveCount(0);
    // Its owner's link now says it was deleted.
    await carol.page.reload();
    await expect(carol.page.getByTestId('pcu-notice')).toContainText(/deleted/i, { timeout: 30_000 });
    for (const s of [carol, bob, admin]) await s.context.close();
});

test('a typed tag the rules refuse stops the save and says why', async ({ browser }) => {
    const alice = await sessionAs(browser, 'alice');
    const page = alice.page;
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(unique('E2E refused tag'));
    // (Typed but not added: 41 characters, one more than a tag has.)
    await page.getByTestId('pcu-dialog-tags').fill('x'.repeat(41));
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-tag-refused')).toContainText('Not saved:');
    await expect(page.getByTestId('pcu-dialog-ok')).toBeVisible();
    await expect(page).not.toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    await page.keyboard.press('Escape');
    await alice.context.close();
});

test('on a phone, Delete is in a row menu: a sheet naming the chart, closed by ×, Escape or a tap outside', async ({ browser }) => {
    const title = unique('E2E phone menu');
    const alice = await sessionAs(browser, 'alice');
    const id = await saveAs(alice.page, title, []);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openChart(page, '/trends');
    await signIn(page, 'alice');
    await listed(page, title, id);
    const row = rowOf(page, id);
    // (No bin to hover for: the row's ⋯ holds Delete.)
    await expect(row.getByTestId('pcu-chart-delete')).toBeHidden();
    const more = row.getByTestId('pcu-chart-more');
    await more.click();
    const menu = page.locator('.pcu-chart__menu');
    await expect(menu).toContainText(title);
    await menu.getByTestId('pcu-chart-menu-close').click();
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
    await more.click();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await more.click();
    await page.getByLabel('Filter saved charts').click();
    await expect(menu).toHaveCount(0);
    await more.click();
    await menu.getByTestId('pcu-chart-menu-delete').click();
    await expect(page.getByTestId('pcu-confirm')).toContainText(title);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('was deleted');
    await expect(rowOf(page, id)).toHaveCount(0);
    await context.close();
    await alice.context.close();
});
