import { encodeStateForTest } from './state';
import { SESSION, chartAction, expect, expressionMode, fromText, openChart, openTab, plots, preset, sessionAs, setRange, signIn, test, toggleTag, unique } from './helpers';

test('an unsaved chart travels as a link', async ({ page, browser }) => {
    await openChart(page);
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await preset(page, '1d');
    await plots(page, 'unit');
    await expect.poll(() => page.url()).toMatch(/#pcu=1\./);
    // Let the debounced URL write settle on the last change.
    await page.waitForTimeout(800);
    const link = page.url();
    const other = await sessionAs(browser, null, '/trends');
    await other.page.goto(link);
    await expect(other.page.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(other.page.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    await expect(other.page.getByTestId('pcu-plots')).toContainText('3 plots');
    await other.context.close();
});

test('an unsaved chart without pens keeps its range in the address and in a copied link', async ({ browser }) => {
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    await openChart(page);
    await preset(page, '1d');
    // The view's own pens removed: the range picked is still more than the view's empty chart.
    await toggleTag(page, '[default]PowerChartDemo/Line1/Flow');
    await toggleTag(page, '[default]PowerChartDemo/Line1/Pressure');
    await expect(page.getByTestId('pcu-legend')).toHaveCount(0);
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/#pcu=1\./);
    await page.getByTestId('pcu-chart-menu').click();
    await page.getByTestId('pcu-copy-link').click();
    await expect(page.getByTestId('pcu-toast').first()).toContainText('Link copied');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(link).hash).toMatch(/^#pcu=1\./);
    const other = await sessionAs(browser, null, '/trends');
    await other.page.goto(link);
    await expect(other.page.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    await other.context.close();
    await context.close();
});

test('a damaged link says so instead of guessing', async ({ page }) => {
    await page.goto('/data/perspective/client/powerchart/trends#pcu=1.notbase64!!');
    await expect(page.getByTestId('pcu-notice')).toContainText('could not be read');
});

test('after New on a missing chart, a pasted link opens as an unsaved chart', async ({ page }) => {
    await openChart(page, '/trends/doesNotExist1234');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
    await chartAction(page, 'pcu-new');
    await expect(page).toHaveURL(/\/trends(#.*)?$/);
    const state = encodeStateForTest(['[default]PowerChartDemo/Tank/Level']);
    await page.goto(`${SESSION}/trends#pcu=${state}`);
    await expect(page.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(page).toHaveURL(/#pcu=/);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
});

test('browser Back after New shows the chart of the address again', async ({ page }) => {
    await openChart(page, '/trends/doesNotExist1234');
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
    await chartAction(page, 'pcu-new');
    await expect(page).toHaveURL(/\/trends(#.*)?$/);
    await expect(page.getByTestId('pcu-notice')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/trends\/doesNotExist1234/);
    await expect(page.getByTestId('pcu-notice')).toContainText('There is no chart at this link');
});

test('an editor open on one chart closes when browser Back shows another with the same pen ids', async ({ page }) => {
    test.setTimeout(150_000);
    await openChart(page);
    await signIn(page, 'alice');
    await openChart(page);
    const save = async (title: string) => {
        await page.getByTestId('pcu-save').click();
        await page.getByTestId('pcu-dialog-title').fill(title);
        await page.getByTestId('pcu-vis-private').check();
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-title-text')).toHaveText(title, { timeout: 30_000 });
    };
    // Chart A, then a new chart B over a day with the same pens (p1, p2), both saved.
    const titleA = unique('E2E editor A');
    const titleB = unique('E2E editor B');
    await save(titleA);
    const a = page.url().split('#')[0];
    await chartAction(page, 'pcu-new');
    await expect(page).toHaveURL(/\/trends(#.*)?$/);
    await preset(page, '1d');
    await save(titleB);
    const b = page.url().split('#')[0];
    // A calculated pen's draft on B, naming its pens.
    await page.getByTestId('pcu-tab-pens').click();
    await page.getByTestId('pcu-add-menu').click();
    await page.getByTestId('pcu-add-calc').click();
    await page.getByTestId('pcu-derived-expr').fill('{Flow} * 2');
    await expect(page.getByTestId('pcu-derived-editor')).toBeVisible();
    // Back to the chart before (the new chart over a day): the draft is gone, nothing added to that chart.
    await page.goBack();
    await expect(page.getByTestId('pcu-title-text')).not.toHaveText(titleB, { timeout: 30_000 });
    await expect(page.getByTestId('pcu-derived-editor')).toHaveCount(0);
    await expect(page.getByTestId('pcu-legend')).not.toContainText('* 2');
    // Back again to A: the same.
    await page.goBack();
    await expect(page.getByTestId('pcu-title-text')).toHaveText(titleA, { timeout: 30_000 });
    await expect(page.getByTestId('pcu-derived-editor')).toHaveCount(0);
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast').first()).toContainText('Chart deleted');
    expect(a).toContain('/trends/');
    await page.goto(b);
    await expect(page.getByTestId('pcu-title-text')).toHaveText(titleB, { timeout: 60_000 });
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast').first()).toContainText('Chart deleted');
});

test('a link whose tag path has stray spaces gets the tag\'s unit, and the address holds the path as the gateway reads it', async ({ page }) => {
    await openChart(page, `/trends#pcu=${encodeStateForTest([' [default] PowerChartDemo/Line1/Flow '])}`);
    const legend = page.getByTestId('pcu-legend');
    await expect(legend).toContainText('m³/h', { timeout: 30_000 });
    await page.waitForTimeout(800);
    const m = /[#&]pcu=1\.([^&]*)/.exec(new URL(page.url()).hash);
    const state = m ? JSON.parse(Buffer.from(m[1], 'base64url').toString()) : null;
    expect(state?.pens?.map((p: { path: string }) => p.path)).toEqual(['[default]PowerChartDemo/Line1/Flow']);
});

test('a saved chart\'s link with changes keeps them when the page\'s chartId binding comes after the chart started', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await openChart(page, '/late');
    await signIn(page, 'alice');
    await openChart(page, '/late');
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(unique('E2E late chartId'));
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page).toHaveURL(/\/late\/[A-Za-z0-9]{16}/);
    const id = page.url().split('#')[0].split('/').pop()!;
    // Changed since it was saved: another range and a second pen, in the address.
    await preset(page, '1d');
    await toggleTag(page, '[default]PowerChartDemo/Tank/Level');
    await page.waitForTimeout(800);
    const link = page.url();
    expect(new URL(link).hash).toMatch(/^#pcu=1\./);

    const other = await context.newPage();
    await other.goto(link);
    const root = other.getByTestId('pcu-root');
    await expect(root).toBeVisible({ timeout: 60_000 });
    // (The binding waits a few seconds: the chart starts with chartId still empty.)
    await expect(root).toHaveAttribute('data-chart-id', '');
    await expect(root).toHaveAttribute('data-chart-id', id, { timeout: 20_000 });
    await other.waitForTimeout(1500);
    await expect(other.getByTestId('pcu-range-label')).toHaveText('Last 24 hours');
    await expect(other.getByTestId('pcu-legend')).toContainText('Tank/Level');
    await expect(other.getByTestId('pcu-legend')).toContainText('Line1/Flow');
    expect(new URL(other.url()).pathname).toBe(`${SESSION}/late/${id}`);
    expect(new URL(other.url()).hash).toMatch(/^#pcu=1\./);
    // It is the saved chart with changes: Revert brings back the saved one.
    await expect(other.getByTestId('pcu-changed')).toBeVisible();
    await chartAction(other, 'pcu-revert');
    await other.getByTestId('pcu-dialog-ok').click();
    await expect(other.getByTestId('pcu-range-label')).toHaveText('Last 8 hours');
    await expect(other.getByTestId('pcu-legend')).not.toContainText('Tank/Level');

    await chartAction(other, 'pcu-delete');
    await other.getByTestId('pcu-dialog-ok').click();
    await context.close();
});

test('a pinned x-trace on a saved chart left as saved goes in the address and its link, without the Changed mark', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await openChart(page);
    await signIn(page, 'alice');
    await openChart(page);
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(unique('E2E traced link'));
    await page.getByTestId('pcu-vis-private').check();
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    await page.waitForTimeout(800);
    expect(new URL(page.url()).hash).not.toMatch(/pcu=1\./);
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.4);
    await page.mouse.move(1, 1);
    await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').first()).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#pcu=1\./);
    await expect(page.getByTestId('pcu-changed')).toHaveCount(0);
    const link = page.url();

    const other = await context.newPage();
    await other.goto(link);
    await expect(other.getByTestId('pcu-legend')).toContainText('Line1/Flow', { timeout: 60_000 });
    await expect(other.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').first()).toBeVisible();
    await expect(other.getByTestId('pcu-changed')).toHaveCount(0);

    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await context.close();
});

test('a typed start to now (one-digit hour, month and day) keeps its fixed start through a reload and a link', async ({ page, browser }) => {
    await openChart(page);
    // Yesterday 8:00, typed as briefly as the picker takes it.
    const [y, m, d] = (await fromText(page)).slice(0, 10).split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d - 1));
    const pad = (n: number) => String(n).padStart(2, '0');
    const typed = `${day.getUTCFullYear()}-${day.getUTCMonth() + 1}-${day.getUTCDate()} 8:00`;
    const kept = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())} 08:00:00`;
    await setRange(page, typed, 'now');
    await expect.poll(() => fromText(page)).toBe(kept);
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/#pcu=1\./);
    const link = page.url();
    const check = async (p: typeof page) => {
        await expect.poll(() => fromText(p)).toBe(kept);
        await expect(p.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'true');
        await p.getByTestId('pcu-range').click();
        await expressionMode(p);
        // (The picker writes a whole minute without its seconds.)
        await expect(p.getByTestId('pcu-tp-from')).toHaveValue(kept.slice(0, 16));
        await expect(p.getByTestId('pcu-tp-to')).toHaveValue('now');
        await p.keyboard.press('Escape');
    };
    await page.reload();
    await check(page);
    const other = await sessionAs(browser, null, '/trends');
    await other.page.goto(link);
    await check(other.page);
    await other.context.close();
});

test('a link with more notes than a chart saves opens with all of them and says so; Save asks for one fewer first', async ({ browser }) => {
    test.setTimeout(180_000);
    const now = Date.now();
    const notes = Array.from({ length: 501 }, (_, i) => ({ t: now - 60_000 - i * 5000, text: `Note ${i}` }));
    const state = { pens: [{ id: 'p1', kind: 'tag', color: '#2a78d6', path: '[default]PowerChartDemo/Tank/Level' }],
        start: now - 3_600_000, end: now, live: false, notes };
    const link = `${SESSION}/trends#pcu=1.${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`;
    const { context, page } = await sessionAs(browser, 'alice');
    await page.goto(link);
    await expect(page.getByTestId('pcu-notice')).toContainText(
        'This link has 501 notes, and a chart saves at most 500: remove 1 in the notes list to save it.', { timeout: 30_000 });
    await openTab(page, 'pens');
    // (The chart's own notes: those it can remove; the demo's historian may have notes there too.)
    const own = page.getByTestId('pcu-notes').getByRole('button', { name: 'Remove note' });
    await expect(own).toHaveCount(501);
    // Save refuses the chart as it is, and the dialog says why.
    await page.getByTestId('pcu-save').click();
    const title = unique('Notes');
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByRole('alert')).toContainText('This chart has 501 notes and a chart saves at most 500');
    await page.keyboard.press('Escape');
    // One note fewer saves, and the saved chart opens again with all 500.
    await own.first().click();
    await expect(own).toHaveCount(500);
    await page.getByTestId('pcu-save').click();
    await page.getByTestId('pcu-dialog-title').fill(title);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-title')).toContainText(title);
    await expect(page).toHaveURL(/\/trends\/[A-Za-z0-9]{16}/);
    await page.reload();
    await expect(page.getByTestId('pcu-title')).toContainText(title, { timeout: 60_000 });
    await openTab(page, 'pens');
    await expect(own).toHaveCount(500);
    await chartAction(page, 'pcu-delete');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-toast')).toContainText('Chart deleted');
    await context.close();
});
