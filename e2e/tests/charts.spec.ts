import { execFileSync } from 'child_process';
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

/**
 * Clicks Delete in a row's ⋯ menu. The list may draw again under the mouse (a filter applied once typing
 * pauses, a list read again), so it opens the menu and clicks again until a click lands.
 */
async function clickBin(page: Page, id: string) {
    // (The row in the list, not its copy under Favourites.)
    const row = page.locator(`[data-testid=pcu-chart-row][data-id="${id}"]:not([data-section=favourites])`).first();
    await expect(async () => {
        if (!(await row.getByTestId('pcu-chart-menu-delete').isVisible())) await row.getByTestId('pcu-chart-more').click({ timeout: 2000 });
        await row.getByTestId('pcu-chart-menu-delete').click({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
}

const DAY = 24 * 3600_000;

/** SQL in the stack's own database (PCU_STACK names a second stack, from its .env.local). */
function sql(statement: string): string {
    return execFileSync('docker', ['exec', `${process.env.PCU_STACK || 'pcu'}-db`, 'psql', '-U', 'powerchart', '-d', 'powerchart', '-tA',
        '-c', statement], { encoding: 'utf8' }).trim();
}

/**
 * The default configuration counting opens for 40 days (its marker moved back), so its clean-up works;
 * the admin's list read again until the gateway reads the marker again (within a minute) and the chip
 * is enabled.
 */
async function cleanUpAvailable(page: Page): Promise<void> {
    sql(`UPDATE pcu_chart_view SET last_at = LEAST(last_at, ${Date.now() - 40 * DAY}) WHERE view_id = 'counting-since'`);
    const unused = page.getByTestId('pcu-chart-unused');
    await expect(async () => {
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(unused).toBeEnabled({ timeout: 2000 });
    }).toPass({ timeout: 90_000 });
    await expect(unused).toHaveText(/^Not opened since /);
}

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
    // Each row shows its tags (on one line, those that do not fit as "+n", all of them in its tooltip).
    await expect(rowOf(carol.page, both).getByTestId('pcu-chart-tags')).toHaveAttribute('title', new RegExp(`${kiln}.*${energy}|${energy}.*${kiln}`));
    await expect(rowOf(carol.page, both).getByTestId('pcu-chart-tag').first()).toBeVisible();

    // Two tags picked: only the chart that carries both.
    const chip = (tag: string) => carol.page.locator(`[data-testid=pcu-tag-filter-chip][data-tag="${tag}"]`);
    // (A gateway with many tags shows the first ones; the rest are behind "more", a batch a click.)
    const more = carol.page.getByTestId('pcu-tag-filter-more');
    while (await more.isVisible() && await more.getAttribute('aria-expanded') === 'false') await more.click();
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
    // One tab stop for all the weeks: the arrow keys move between them.
    await expect(dialog.locator('[data-testid=pcu-usage-week-bar][tabindex="0"]')).toHaveCount(1);
    await alice.page.keyboard.press('ArrowLeft');
    await expect(dialog.getByTestId('pcu-usage-week')).toHaveText(/^Week of /);
    await expect(bars.nth(24)).toBeFocused();
    await expect(dialog.locator('[data-testid=pcu-usage-week-bar][tabindex="0"]')).toHaveCount(1);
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
    // (The first clean-up of a run waits up to a minute for the gateway to read the counting start again.)
    test.setTimeout(240_000);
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
    // The admins' clean-up filter, read on the gateway once opens were counted 30 days (before, it says
    // from when it is available): a chart made just now is not unused.
    const unused = admin.page.getByTestId('pcu-chart-unused');
    if (await unused.isDisabled()) {
        await expect(unused).toHaveAttribute('title', /^Available from .+: opens are counted since /);
        // (Said under the chips too, not only in the chip's tooltip.)
        await expect(admin.page.getByTestId('pcu-unused-why')).toContainText(/^Available from .+: opens are counted since /);
    }
    await cleanUpAvailable(admin.page);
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
    // Put away when the panel closes: opened again, it lists the charts as before.
    await admin.page.getByTestId('pcu-panel-toggle').click();
    await openTab(admin.page, 'charts');
    await expect(unused).toHaveAttribute('aria-pressed', 'false');
    await admin.page.getByLabel('Filter saved charts').fill(title);
    await clickBin(admin.page, id);
    await expect(admin.page.getByTestId('pcu-confirm')).toContainText(title);
    await admin.page.getByTestId('pcu-dialog-ok').click();
    await expect(admin.page.getByTestId('pcu-toast')).toContainText('was deleted');
    await expect(rowOf(admin.page, id)).toHaveCount(0);
    // Its owner's link now says it was deleted.
    await carol.page.reload();
    await expect(carol.page.getByTestId('pcu-notice')).toContainText(/deleted/i, { timeout: 30_000 });
    for (const s of [carol, bob, admin]) await s.context.close();
});

test('a row\'s tag filters the list; a deleted chart comes back by Undo and whole from Recently deleted, its star too', async ({ browser }) => {
    const title = unique('E2E restore');
    const tag = unique('Restorable');
    const alice = await sessionAs(browser, 'alice');
    const id = await saveAs(alice.page, title, [tag]);
    await listed(alice.page, title, id);
    // A row's tag picks that tag in the filter.
    await alice.page.getByLabel('Filter saved charts').fill('');
    await rowOf(alice.page, id).first().getByTestId('pcu-chart-tag').click();
    await expect(alice.page.locator(`[data-testid=pcu-tag-filter-chip][data-tag="${tag}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(alice.page.getByTestId('pcu-charts-mine').getByTestId('pcu-chart-row')).toHaveCount(1);
    await alice.page.getByTestId('pcu-tag-filter-clear').click();
    await alice.page.getByLabel('Filter saved charts').fill(title);
    // Starred by its owner: a delete takes no star off, so a restore brings it back.
    await alice.page.getByTestId('pcu-star').click();
    await expect(alice.page.getByTestId('pcu-star')).toHaveAttribute('aria-pressed', 'true');
    // Deleted (the chart on screen, from its row), the confirmation naming where to restore it; the
    // toast's Undo restores it and opens it again.
    await clickBin(alice.page, id);
    await expect(alice.page.getByTestId('pcu-confirm')).toContainText('Recently deleted');
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-toast-action')).toHaveText('Undo');
    await alice.page.getByTestId('pcu-toast-action').click();
    await expect(alice.page.getByTestId('pcu-toast')).toContainText('was restored', { timeout: 30_000 });
    await expect(alice.page.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    await expect(rowOf(alice.page, id).first()).toBeVisible({ timeout: 30_000 });
    // Deleted again; Recently deleted says how many while closed, and who deleted it.
    await clickBin(alice.page, id);
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.locator(`[data-testid=pcu-chart-row][data-id="${id}"]:not([data-section=favourites])`))
        .toHaveCount(0, { timeout: 30_000 });
    await expect(alice.page.getByTestId('pcu-deleted-count')).toHaveText(/\(\d+\+?\)/, { timeout: 30_000 });
    await alice.page.getByTestId('pcu-deleted-toggle').click();
    await expect(alice.page.getByTestId('pcu-deleted-toggle')).toHaveAttribute('aria-expanded', 'true');
    const row = alice.page.locator(`[data-testid=pcu-deleted-row][data-id="${id}"]`);
    await expect(row).toContainText(title, { timeout: 30_000 });
    await expect(row.getByTestId('pcu-deleted-facts')).toContainText(/Deleted .* by you/);
    // (Its tags as chips, so two deleted charts of one title are told apart.)
    await expect(row.getByTestId('pcu-deleted-tag')).toContainText([tag]);
    // Restored from the keyboard: the focus moves on to another row's Restore, else the heading.
    await row.getByTestId('pcu-deleted-restore').focus();
    await alice.page.keyboard.press('Enter');
    await expect(alice.page.getByTestId('pcu-toast')).toContainText('was restored');
    await expect(row).toHaveCount(0);
    await expect.poll(() => alice.page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
        .toMatch(/^pcu-deleted-(restore|toggle)$/);
    await expect(rowOf(alice.page, id).first()).toBeVisible({ timeout: 30_000 });
    await expect(rowOf(alice.page, id).first().getByTestId('pcu-chart-tags')).toContainText(tag);
    await expect(alice.page.locator(`[data-testid=pcu-chart-row][data-id="${id}"][data-section=favourites]`)).toHaveCount(1);
    // Whole: it opens by its link, for others too.
    const bob = await sessionAs(browser, 'bob', `/trends/${id}`);
    await expect(bob.page.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    expect(sql(`SELECT COUNT(*) FROM pcu_chart WHERE chart_id = '${id}' AND deleted_at = 0 AND chart_state IS NOT NULL`)).toBe('1');
    for (const s of [alice, bob]) await s.context.close();
});

test('a chart opened after the clean-up list was read is not deleted from it, and the list is read again', async ({ browser }) => {
    const title = unique('E2E opened since');
    const carol = await sessionAs(browser, 'carol');
    const id = await saveAs(carol.page, title, []);
    // (Made and saved 50 days ago, never opened: unused once opens are counted 40 days.)
    const long = Date.now() - 50 * DAY;
    sql(`UPDATE pcu_chart SET created_at = ${long}, updated_at = ${long} WHERE chart_id = '${id}'`);
    sql(`DELETE FROM pcu_chart_view WHERE chart_id = '${id}'`);
    const admin = await sessionAs(browser, 'admin');
    await listed(admin.page, title, id);
    await cleanUpAvailable(admin.page);
    await admin.page.getByTestId('pcu-chart-unused').click();
    await expect(rowOf(admin.page, id)).toBeVisible({ timeout: 30_000 });
    await expect(rowOf(admin.page, id).getByTestId('pcu-unused-facts')).toContainText('Never opened');
    // Bob opens it while the admin's list stands.
    const bob = await sessionAs(browser, 'bob', `/trends/${id}`);
    await expect(bob.page.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    // (His open committed to the table, so the list read again after the refusal leaves it out by its row.)
    await expect.poll(() => sql(`SELECT COUNT(*) FROM pcu_chart_view WHERE chart_id = '${id}'`), { timeout: 30_000 })
        .not.toBe('0');
    await clickBin(admin.page, id);
    await admin.page.getByTestId('pcu-dialog-ok').click();
    await expect(admin.page.getByTestId('pcu-confirm').getByRole('alert')).toContainText('opened since the list was read');
    await admin.page.keyboard.press('Escape');
    // Read again, the list no longer has it, and the chart is still there.
    await expect(rowOf(admin.page, id)).toHaveCount(0, { timeout: 30_000 });
    expect(sql(`SELECT COUNT(*) FROM pcu_chart WHERE chart_id = '${id}' AND (deleted_at = 0 OR deleted_at IS NULL)`)).toBe('1');
    for (const s of [carol, bob, admin]) await s.context.close();
});

test('a read-only chart\'s rows offer Copy link and Usage only', async ({ browser }) => {
    const title = unique('E2E read-only list');
    const alice = await sessionAs(browser, 'alice');
    const id = await saveAs(alice.page, title, []);
    await listed(alice.page, title, id);
    await rowOf(alice.page, id).getByTestId('pcu-chart-more').click();
    await expect(rowOf(alice.page, id).getByRole('menuitem')).toHaveText(['Copy link to chart', 'Usage…', 'Rename…', 'Share…', 'Delete']);
    await alice.page.keyboard.press('Escape');
    await openChart(alice.page, '/overview');
    await listed(alice.page, title, id);
    await rowOf(alice.page, id).getByTestId('pcu-chart-more').click();
    await expect(rowOf(alice.page, id).getByRole('menuitem')).toHaveText(['Copy link to chart', 'Usage…']);
    await alice.context.close();
});

test('a row\'s ⋯ with a pointer: Copy link to chart, Usage, Rename and Share of that chart, Delete last', async ({ browser }) => {
    const title = unique('E2E row menu');
    const alice = await sessionAs(browser, 'alice');
    const id = await saveAs(alice.page, title, ['Energy']);
    // (Another chart on screen: the row's menu is about its own chart.)
    await newChart(alice.page);
    await listed(alice.page, title, id);
    const row = rowOf(alice.page, id).first();
    // (Line one: the star and the ⋯, without hovering; no bin.)
    await expect(row.getByTestId('pcu-chart-more')).toBeVisible();
    await expect(row.getByTestId('pcu-chart-delete')).toHaveCount(0);
    await row.getByTestId('pcu-chart-more').click();
    await expect(row.getByRole('menuitem').last()).toHaveText('Delete');
    await expect(row.getByTestId('pcu-chart-menu-delete')).toHaveClass(/pcu-menu__danger/);
    await row.getByTestId('pcu-chart-menu-rename').click();
    await expect(alice.page.getByTestId('pcu-dialog-title')).toHaveValue(title);
    await alice.page.getByTestId('pcu-dialog-title').fill(`${title} renamed`);
    await alice.page.getByTestId('pcu-dialog-ok').click();
    await expect(alice.page.getByTestId('pcu-toast')).toContainText('Renamed.');
    // (The chart on screen stays the unsaved one.)
    await expect(alice.page).not.toHaveURL(new RegExp(id));
    await listed(alice.page, `${title} renamed`, id);
    await expect(rowOf(alice.page, id).first().getByTestId('pcu-chart-title')).toHaveText(`${title} renamed`);
    // Share from the row: its sharing as stored.
    await rowOf(alice.page, id).first().getByTestId('pcu-chart-more').click();
    await rowOf(alice.page, id).first().getByTestId('pcu-chart-menu-share').click();
    await expect(alice.page.getByTestId('pcu-vis-everyone')).toBeChecked();
    await alice.page.keyboard.press('Escape');
    await alice.context.close();
});

test('a person is hidden from their ⋯ and shown again from Hidden people; a group closes and stays closed', async ({ browser }) => {
    const run = unique('E2E people');
    const bob = await sessionAs(browser, 'bob');
    const id = await saveAs(bob.page, `${run} bob`, ['Energy'], 'everyone');
    const carol = await sessionAs(browser, 'carol');
    await listed(carol.page, run, id);
    const shared = carol.page.getByTestId('pcu-charts-shared');
    // (By the person it is for: a closed group holds no rows.)
    const person = await shared.getByTestId('pcu-chart-group').filter({ has: rowOf(carol.page, id) }).getAttribute('data-person');
    expect(person).toBeTruthy();
    const bobGroup = shared.locator(`[data-testid=pcu-chart-group][data-person="${person}"]`);
    const toggle = bobGroup.getByTestId('pcu-person-toggle');
    // Collapse: the heading says how many, the rows go, and it stays closed over a reload.
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(rowOf(carol.page, id)).toHaveCount(0);
    await expect(bobGroup.getByTestId('pcu-person-count')).toHaveText(/^1( of \d+)?$/);
    await carol.page.reload();
    // (The panel as it was, once the chart has started again.)
    await expect(carol.page.getByTestId('pcu-tab-charts')).toBeVisible({ timeout: 30_000 });
    await carol.page.getByTestId('pcu-tab-charts').click();
    await carol.page.getByLabel('Filter saved charts').fill(run);
    const bobToggle = bobGroup.getByTestId('pcu-person-toggle');
    await expect(bobToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(rowOf(carol.page, id)).toHaveCount(0);
    await bobToggle.click();
    await expect(rowOf(carol.page, id)).toBeVisible();
    // Hide: said with Undo, the group goes to Hidden people, and the filter says what matches there.
    await bobGroup.getByTestId('pcu-person-more').click();
    await expect(bobGroup.getByRole('menuitem')).toHaveText(/^Hide Bob/);
    await bobGroup.getByTestId('pcu-person-hide').click();
    await expect(carol.page.getByTestId('pcu-person-status')).toContainText('hidden.');
    await expect(rowOf(carol.page, id)).toHaveCount(0);
    await expect(carol.page.getByTestId('pcu-hidden-toggle')).toHaveText(/Hidden people \(1\) · 1 match/);
    await expect(carol.page.getByTestId('pcu-hidden-match')).toBeVisible();
    // (My charts has no ⋯.)
    await expect(carol.page.getByTestId('pcu-charts-mine').getByTestId('pcu-person-more')).toHaveCount(0);
    // Hidden people, closed at first: Bob's group there, closed and dimmed; Show brings him back.
    await carol.page.getByTestId('pcu-hidden-toggle').click();
    const hidden = carol.page.getByTestId('pcu-hidden-people').getByTestId('pcu-chart-group');
    await expect(hidden).toHaveCount(1);
    await expect(hidden.getByTestId('pcu-person-toggle')).toHaveAttribute('aria-expanded', 'false');
    await hidden.getByTestId('pcu-person-toggle').click();
    await expect(rowOf(carol.page, id)).toBeVisible();
    await hidden.getByTestId('pcu-person-more').click();
    await hidden.getByTestId('pcu-person-show').click();
    await expect(carol.page.getByTestId('pcu-hidden-people')).toHaveCount(0);
    await expect(bobGroup).toHaveCount(1);
    await expect(rowOf(carol.page, id)).toBeVisible();
    for (const s of [bob, carol]) await s.context.close();
});

test('on a phone, a starred chart\'s row menu opens in the section it was asked from and gives the focus back there', async ({ browser }) => {
    const title = unique('E2E phone starred');
    const alice = await sessionAs(browser, 'alice');
    const id = await saveAs(alice.page, title, []);
    await alice.page.getByTestId('pcu-star').click();
    await expect(alice.page.getByTestId('pcu-star')).toHaveAttribute('aria-pressed', 'true');
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openChart(page, '/trends');
    await signIn(page, 'alice');
    await listed(page, title, id);
    // (Listed twice: in Favourites and in the list.)
    await expect(rowOf(page, id)).toHaveCount(2);
    const starred = page.locator(`[data-testid=pcu-chart-row][data-id="${id}"][data-section=favourites]`);
    const more = starred.getByTestId('pcu-chart-more');
    await more.click();
    await expect(page.locator('.pcu-chart__menu')).toHaveCount(1);
    await expect(starred.locator('.pcu-chart__menu')).toContainText(title);
    await page.keyboard.press('Escape');
    await expect(page.locator('.pcu-chart__menu')).toHaveCount(0);
    await expect(more).toBeFocused();
    // From the keyboard: Enter opens it on its first item, the arrows stay in it, Escape gives the focus back.
    await page.keyboard.press('Enter');
    await expect(starred.getByTestId('pcu-chart-menu-link')).toBeFocused();
    await page.keyboard.press('End');
    const item = starred.getByTestId('pcu-chart-menu-delete');
    await expect(item).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(starred.getByTestId('pcu-chart-menu-link')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.pcu-chart__menu')).toHaveCount(0);
    await expect(more).toBeFocused();
    await alice.page.getByTestId('pcu-star').click();
    await context.close();
    await alice.context.close();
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

test('on a phone, Delete is in a row menu: a sheet naming the chart, closed by ×, Escape or a tap outside, the focus then on the next row', async ({ browser }) => {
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
    // (The row after it in its list: where the focus goes once the chart is deleted, else the list's filter.)
    const next = await row.first().evaluate((r) => {
        let n = r.nextElementSibling as HTMLElement | null;
        while (n && n.dataset.testid !== 'pcu-chart-row') n = n.nextElementSibling as HTMLElement | null;
        return n ? { id: n.dataset.id ?? '', section: n.dataset.section ?? '' } : null;
    });
    await more.click();
    await menu.getByTestId('pcu-chart-menu-delete').click();
    await expect(page.getByTestId('pcu-confirm')).toContainText(title);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('was deleted');
    await expect(rowOf(page, id)).toHaveCount(0);
    await expect(next
        ? page.locator(`[data-testid=pcu-chart-row][data-id="${next.id}"][data-section="${next.section}"] [data-testid=pcu-chart-item]`)
        : page.getByLabel('Filter saved charts')).toBeFocused();
    await context.close();
    await alice.context.close();
});
