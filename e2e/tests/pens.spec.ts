import { execFileSync } from 'child_process';
import { editConfiguration, exclusive, expect, gatewayLogin, needsTimescale, openChart, openTab, preset, signIn, test, unique } from './helpers';

test('calculated pen: from the Pens tab, an input by its reference name, a rename it follows, the result live', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-add-menu').click();
    await page.getByTestId('pcu-add-calc').click();
    const editor = page.getByTestId('pcu-derived-editor');
    // A start takes the chart's first pen as its input, named by the end of its path.
    await editor.getByTestId('pcu-derived-start-0').click();
    await expect(editor.getByTestId('pcu-derived-input')).toHaveCount(1);
    await expect(editor.getByTestId('pcu-derived-ref')).toHaveValue('Flow');
    await expect(editor.getByTestId('pcu-derived-expr')).toHaveValue('derivative({Flow}, 3600)');
    await expect(editor.getByTestId('pcu-derived-result')).toContainText(/\d+ points?/);
    // Renamed, the expression follows.
    await editor.getByTestId('pcu-derived-ref').fill('Q');
    await expect(editor.getByTestId('pcu-derived-expr')).toHaveValue('derivative({Q}, 3600)');
    // Named, it can be added.
    await expect(page.getByTestId('pcu-dialog-ok')).toBeDisabled();
    await editor.getByTestId('pcu-derived-name').fill('Flow rate');
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-legend')).toContainText('Flow rate');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Flow rate' })).toContainText(/points?/);
});

test('calculated pen: an input not there is refused with the reason', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-add-menu').click();
    await page.getByTestId('pcu-add-calc').click();
    const editor = page.getByTestId('pcu-derived-editor');
    await editor.getByTestId('pcu-derived-name').fill('Bad');
    await editor.getByTestId('pcu-derived-expr').fill('{nope} + 1');
    await expect(editor.getByTestId('pcu-derived-result')).toContainText('No input is called {nope}');
    await expect(page.getByTestId('pcu-dialog-ok')).toBeDisabled();
});

test('a pen with a calculation on it cannot be that calculation\'s input: no cycle', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'pens');
    await page.getByTestId('pcu-add-menu').click();
    await page.getByTestId('pcu-add-calc').click();
    let editor = page.getByTestId('pcu-derived-editor');
    await editor.getByTestId('pcu-derived-start-2').click();
    await editor.getByTestId('pcu-derived-name').fill('Flow doubled');
    await editor.getByTestId('pcu-derived-expr').fill('{Flow} * 2');
    await page.getByTestId('pcu-dialog-ok').click();
    // The first pen's own calculation offers the new pen as no input.
    await page.getByTestId('pcu-add-menu').click();
    await page.getByTestId('pcu-add-calc').click();
    editor = page.getByTestId('pcu-derived-editor');
    await expect(editor.getByTestId('pcu-derived-add').locator('option', { hasText: 'Flow doubled' })).toBeEnabled();
    await page.keyboard.press('Escape');
    await page.getByTestId('pcu-pen').filter({ hasText: 'Flow doubled' }).getByTestId('pcu-pen-edit').click();
    await page.getByTestId('pcu-pen-editor-expression').click();
    editor = page.getByTestId('pcu-derived-editor');
    await expect(editor.getByTestId('pcu-derived-add').locator('option', { hasText: 'Flow doubled' })).toHaveCount(0);
});

test('bound pen from the database with its unit', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.locator('[data-testid=pcu-bound][data-id=lab-ph]').click();
    await expect(page.getByTestId('pcu-legend')).toContainText('Lab pH');
    await preset(page, '7d');
    // Its value is in the x-trace, in its format.
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5);
    await expect(page.getByTestId('pcu-trace-box').filter({ hasText: 'Lab pH' }).first()).toContainText(/\d+\.\d\d/);
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Lab pH' })).toContainText(/\d+ points?/);
});

test('bound pen from a dataset with columns of other names (sampled_at, ntu): time first, value next', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.locator('[data-testid=pcu-bound][data-id=lab-turbidity]').click();
    await preset(page, '7d');
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-pen').filter({ hasText: 'Lab turbidity' })).toContainText(/[1-9]\d* points?/);
    await expect(page.getByTestId('pcu-legend-item').filter({ hasText: 'Lab turbidity' })).toContainText('NTU');
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.move(plot.x + plot.width * 0.6, plot.y + plot.height * 0.5);
    await expect(page.getByTestId('pcu-trace-box').filter({ hasText: 'Lab turbidity' }).first()).toContainText(/\d+\.\d\d NTU/);
});

test('period comparison draws the same pens a week earlier', async ({ page }) => {
    await openChart(page);
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-week').click();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.click(plot!.x + plot!.width * 0.5, plot!.y + plot!.height * 0.4);
    // (Each box says it in the legend's words.)
    await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: '1 week earlier' }))
        .toHaveCount(2);
});

test('zooming into an aggregated comparison reads it again at the finer resolution', async ({ page }) => {
    const compares: string[] = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => {
        const text = String(f.payload);
        if (text.includes('"stream":"compare')) compares.push(text);
    }));
    await openChart(page);
    await preset(page, '30d');
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    await expect.poll(() => compares.length).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    const before = compares.length;
    await preset(page, '8h');
    await expect.poll(() => compares.length, { timeout: 10_000 }).toBeGreaterThan(before);
});

test('a sparse bound pen reads the same with a comparison on or off', async ({ page }) => {
    await openChart(page);
    await openTab(page, 'tags');
    await page.locator('[data-testid=pcu-bound][data-id=lab-ph]').click();
    await preset(page, '15m');
    await page.getByTestId('pcu-live').click();
    await expect(page.getByTestId('pcu-live')).toHaveAttribute('aria-pressed', 'false');
    const plot = page.getByTestId('pcu-plot');
    const box = (await plot.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    const ph = page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: 'Lab pH' }).filter({ hasNotText: 'earlier' }).first();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(1500);
    const off = (await ph.count()) ? await ph.locator('.pcu-trace__value').textContent() : 'none';
    expect(off).not.toBe('none');
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-compare-day').click();
    await page.keyboard.press('Escape');
    await page.mouse.move(1, 1);
    // Once the binding has read the earlier day too (its comparison value shows).
    await expect(page.locator('.pcu-trace--pinned [data-testid=pcu-trace-box]').filter({ hasText: '1 day earlier' })
        .filter({ hasText: 'Lab pH' })).toHaveCount(1, { timeout: 15_000 });
    const on = (await ph.count()) ? await ph.locator('.pcu-trace__value').textContent() : 'none';
    expect(on).toBe(off);
});

test('alarm overlay and notes', async ({ page }) => {
    await openChart(page);
    await signIn(page, 'alice');
    await page.getByTestId('pcu-search').fill('tank');
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Tank/Level"]').click();
    await page.getByTestId('pcu-view').click();
    await page.getByTestId('pcu-alarms').click();
    await expect(page.getByTestId('pcu-legend')).not.toContainText('Alarms:');
    // The demo tank runs above its 82 % high-level alarm: the journal has its periods.
    await preset(page, '1d');
    await expect(page.getByTestId('pcu-alarm-count')).toContainText(/\d+ alarm period/);
    // A note on a pen goes to its historian as an annotation.
    const text = unique('Filter changed');
    await page.getByTestId('pcu-note').click();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.click(plot!.x + plot!.width * 0.4, plot!.y + plot!.height * 0.5);
    await page.getByTestId('pcu-note-pen').selectOption({ label: 'Tank/Level' });
    await page.getByTestId('pcu-note-text').fill(text);
    await page.getByTestId('pcu-dialog-ok').click();
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: text })).toContainText('Tank/Level');
    // Another session reads it back from the historian.
    await page.reload();
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await preset(page, '1d');
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: text })).toBeVisible({ timeout: 30_000 });
    // And it can be changed (the gateway finds it on its tag at its time first) and removed again.
    await page.getByTestId('pcu-note-item').filter({ hasText: text }).locator('button').click();
    const changed = `${text} (cleaned)`;
    await page.getByTestId('pcu-note-text').fill(changed);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
    const item = page.getByTestId('pcu-note-item').filter({ hasText: changed });
    await expect(item).toContainText('Tank/Level');
    await item.locator('button').click();
    await page.getByTestId('pcu-note-delete').click();
    await page.getByTestId('pcu-note-delete-confirm').click();
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: text })).toHaveCount(0);
});

test('a note moved to where a note with the same text is stays beside it', async ({ page }) => {
    await openChart(page);
    await signIn(page, 'alice');
    await page.getByTestId('pcu-search').fill('tank');
    await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Tank/Level"]').click();
    await preset(page, '1d');
    // Two notes with one text at two times on the same tag.
    const text = unique('Same text');
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    for (const at of [0.3, 0.6]) {
        await page.getByTestId('pcu-note').click();
        await page.mouse.click(plot!.x + plot!.width * at, plot!.y + plot!.height * 0.5);
        await page.getByTestId('pcu-note-pen').selectOption({ label: 'Tank/Level' });
        await page.getByTestId('pcu-note-text').fill(text);
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
    }
    await openTab(page, 'pens');
    const items = page.getByTestId('pcu-note-item').filter({ hasText: text });
    await expect(items).toHaveCount(2);
    const timeOf = async (i: number) => {
        await items.nth(i).locator('button').click();
        const t = await page.getByTestId('pcu-note-time').inputValue();
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
        return t;
    };
    const times = [await timeOf(0), await timeOf(1)];
    expect(times[0]).not.toBe(times[1]);
    // The first moved to the time of the second: a note of its own there, the other kept.
    await items.nth(0).locator('button').click();
    await page.getByTestId('pcu-note-time').fill(times[1]);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
    await expect(items).toHaveCount(2);
    // As the historian has them, read again in a new session.
    await page.reload();
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await preset(page, '1d');
    await openTab(page, 'pens');
    await expect(items).toHaveCount(2, { timeout: 30_000 });
    for (let i = 0; i < 2; i++) {
        expect(await timeOf(i)).toBe(times[1]);
    }
    // (Removed again: the demo's historian keeps no test notes.)
    for (let i = 0; i < 2; i++) {
        await items.first().locator('button').click();
        await page.getByTestId('pcu-note-delete').click();
        await page.getByTestId('pcu-note-delete-confirm').click();
        await expect(items).toHaveCount(1 - i);
    }
});

test('an anonymous note stays with the chart', async ({ page }) => {
    await openChart(page);
    await page.getByTestId('pcu-note').click();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.click(plot!.x + plot!.width * 0.4, plot!.y + plot!.height * 0.5);
    await expect(page.getByTestId('pcu-note-local')).toContainText('Sign in to store notes');
    await page.getByTestId('pcu-note-text').fill('Visitor remark');
    await page.getByTestId('pcu-dialog-ok').click();
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: 'Visitor remark' })).toContainText('This chart');
    const flags = page.getByTestId('pcu-note-flag');
    await expect(flags.first()).toBeVisible();
    const shown = await flags.count();
    // Notes off hides the chart's own notes from the plot, its flags and the list; on again, they are back.
    const notes = async () => {
        await page.getByTestId('pcu-view').click();
        await page.getByTestId('pcu-notes-toggle').click();
    };
    await notes();
    await expect(flags).toHaveCount(0);
    await expect(page.getByTestId('pcu-note-item')).toHaveCount(0);
    await notes();
    await expect(flags).toHaveCount(shown);
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: 'Visitor remark' })).toBeVisible();
});

test('a note on a calculated pen whose tag pens are all hidden goes on the pen its dialog shows, in the historian', async ({ page }) => {
    await openChart(page);
    await signIn(page, 'alice');
    // Two tag pens, hidden, and a calculated pen over the first, shown (the plot clicked in is its).
    const pens = [...['[default]PowerChartDemo/Tank/Level', '[default]PowerChartDemo/Line1/Flow']
        .map((path, i) => ({ id: `p${i + 1}`, kind: 'tag', color: '#2a78d6', path })),
    { id: 'p3', kind: 'calc', color: '#e8590c', expr: 'scale({#p1}, 2)' }];
    const state = `1.${Buffer.from(JSON.stringify({ pens, live: true, span: 3_600_000 }), 'utf8').toString('base64url')}`;
    await openChart(page, `/trends#pcu=${state}`);
    const items = page.getByTestId('pcu-legend-item');
    await expect(items).toHaveCount(3);
    for (let i = 0; i < 2; i++) {
        await items.nth(i).click();
        await expect(items.nth(i)).toHaveAttribute('aria-pressed', 'false');
    }
    const text = unique('Hidden pens');
    await page.getByTestId('pcu-note').click();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.click(plot!.x + plot!.width * 0.4, plot!.y + plot!.height * 0.5);
    // The select shows the pen the note goes on: the first tag pen, also in what it says.
    const select = page.getByTestId('pcu-note-pen');
    await expect(select).toHaveValue('p1');
    await expect(page.getByTestId('pcu-note-dialog')).toContainText('Stored in the historian of [default]PowerChartDemo/Tank/Level');
    await page.getByTestId('pcu-note-text').fill(text);
    await page.getByTestId('pcu-dialog-ok').click();
    await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
    await openTab(page, 'pens');
    const item = page.getByTestId('pcu-note-item').filter({ hasText: text });
    await expect(item).toContainText('Tank/Level');
    await expect(item).not.toContainText('This chart');
    // (Removed again: the demo's historian keeps no test notes.)
    await item.locator('button').click();
    await page.getByTestId('pcu-note-delete').click();
    await page.getByTestId('pcu-note-delete-confirm').click();
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: text })).toHaveCount(0);
});

test('notes written by a script on the TimescaleDB historian show, and new ones are stored there', async ({ page }) => {
    needsTimescale();
    await openChart(page, '/timescale');
    await signIn(page, 'alice');
    await preset(page, '7d');
    await openTab(page, 'pens');
    // Written by the sample project with system.historian.storeAnnotations.
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: 'Filter FT-101 replaced' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: 'Tank cleaning (CIP)' })).toBeVisible();
    const text = unique('Timescale note');
    await page.getByTestId('pcu-note').click();
    const plot = await page.getByTestId('pcu-plot').boundingBox();
    await page.mouse.click(plot!.x + plot!.width * 0.6, plot!.y + plot!.height * 0.5);
    await page.getByTestId('pcu-note-text').fill(text);
    await page.getByTestId('pcu-dialog-ok').click();
    // On screen at once; the TimescaleDB historian writes in batches, so read it back a little later.
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: text })).toBeVisible();
    await page.waitForTimeout(3000);
    await page.reload();
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await preset(page, '7d');
    await openTab(page, 'pens');
    const item = page.getByTestId('pcu-note-item').filter({ hasText: text });
    await expect(item).toBeVisible({ timeout: 30_000 });
    // Removed again, so runs do not pile notes up.
    await item.locator('button').click();
    await page.getByTestId('pcu-note-delete').click();
    await page.getByTestId('pcu-note-delete-confirm').click();
    await expect(item).toHaveCount(0);
});

test('two notes of one id on two tags (an annotation copied to another historian) are two notes: each opens and is removed alone (Sol, round 31)', async ({ page, browser }) => {
    needsTimescale();
    return exclusive('timescale-config', async () => {
        test.setTimeout(180_000);
        // The timescale configuration reads both historians for the while: a Core tag beside a Timescale one.
        const gateway = await browser.newPage();
        await gatewayLogin(gateway);
        const was = await editConfiguration(gateway, 'timescale', { historianProviders: ['Timescale', 'Core'],
            browseRoots: ['[default]PowerChartTimescale', '[default]PowerChartDemo'] });
        // (A note's storage id is in the answer to its store.)
        const ids: string[] = [];
        page.on('websocket', (ws) => ws.on('framereceived', (f) => {
            for (const m of String(f.payload).matchAll(/"id"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"\s*,\s*"type"\s*:\s*"note"/g)) ids.push(m[1]);
        }));
        const sql = (statement: string) => execFileSync('docker', ['exec', `${process.env.PCU_STACK || 'pcu'}-db`, 'psql', '-U', 'powerchart',
            '-d', 'historian', '-tA', '-c', statement], { encoding: 'utf8' }).trim();
        const core = unique('On the Core tag');
        const copied = unique('On the Timescale tag');
        try {
            await openChart(page, '/timescale');
            await signIn(page, 'alice');
            await page.getByTestId('pcu-search').fill('tank');
            await page.locator('[data-testid=pcu-tag][data-path="[default]PowerChartDemo/Tank/Level"]').click();
            await preset(page, '1d');
            const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
            const add = async (at: number, demo: boolean, text: string) => {
                await page.getByTestId('pcu-note').click();
                await page.mouse.click(plot.x + plot.width * at, plot.y + plot.height * 0.5);
                const pens = page.getByTestId('pcu-note-pen');
                const option = pens.locator('option').filter({ hasText: demo ? 'PowerChartDemo' : 'PowerChartTimescale' }).filter({ hasText: 'Tank/Level' });
                await pens.selectOption(await option.getAttribute('value'));
                await page.getByTestId('pcu-note-text').fill(text);
                await page.getByTestId('pcu-dialog-ok').click();
                await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
                await expect.poll(() => ids.length, { timeout: 30_000 }).toBeGreaterThan(0);
                return ids.splice(0).pop()!;
            };
            const id = await add(0.4, true, core);
            const other = await add(0.6, false, copied);
            // The Timescale note given the Core note's id, as a copied annotation has it.
            await expect.poll(() => sql(`SELECT count(*) FROM tsdb_annotations WHERE annotationid = '${other}'`), { timeout: 30_000 }).toBe('1');
            expect(sql(`UPDATE tsdb_annotations SET annotationid = '${id}' WHERE annotationid = '${other}'`)).toBe('UPDATE 1');
            // (The Core historian stores notes through store and forward: read back a little later.)
            await page.waitForTimeout(5000);
            await page.reload();
            await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
            // (The side panel opens again as it was: asked for once the chart is drawn.)
            await expect(page.getByTestId('pcu-plot')).toBeVisible({ timeout: 30_000 });
            await openTab(page, 'pens');
            const first = page.getByTestId('pcu-note-item').filter({ hasText: core });
            const second = page.getByTestId('pcu-note-item').filter({ hasText: copied });
            await expect(first).toBeVisible({ timeout: 30_000 });
            await expect(second).toBeVisible();
            // Each opens its own (before, both were one key and the first opened the second).
            for (const [item, text] of [[first, core], [second, copied]] as const) {
                await item.locator('button').click();
                await expect(page.getByTestId('pcu-note-text')).toHaveValue(text);
                await page.keyboard.press('Escape');
                await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
            }
            // Removing the first removes it alone, on its own tag.
            await first.locator('button').click();
            await page.getByTestId('pcu-note-delete').click();
            await page.getByTestId('pcu-note-delete-confirm').click();
            await expect(first).toHaveCount(0);
            await expect(second).toBeVisible();
            expect(sql(`SELECT datavalue FROM tsdb_annotations WHERE annotationid = '${id}'`)).toBe(copied);
            await page.waitForTimeout(5000);
            await page.reload();
            await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
            // (The side panel opens again as it was: asked for once the chart is drawn.)
            await expect(page.getByTestId('pcu-plot')).toBeVisible({ timeout: 30_000 });
            await openTab(page, 'pens');
            await expect(second).toBeVisible({ timeout: 30_000 });
            await expect(first).toHaveCount(0);
            // The second removed too, so runs do not pile notes up.
            await second.locator('button').click();
            await page.getByTestId('pcu-note-delete').click();
            await page.getByTestId('pcu-note-delete-confirm').click();
            await expect(second).toHaveCount(0);
        } finally {
            sql(`DELETE FROM tsdb_annotations WHERE datavalue = '${copied}'`);
            await editConfiguration(gateway, 'timescale', { historianProviders: was.historianProviders, browseRoots: was.browseRoots });
            await gateway.close();
        }
    });
});

test('a note near the newest end of a chart as long as its configuration allows is read again after a reload', async ({ page }) => {
    // The restricted configuration allows 7 days: "Last 7 days" leaves no room for margins, and the
    // notes read keeps the newest part of the chart (it once lost the last 1.75 days).
    await openChart(page, '/restricted');
    await signIn(page, 'bob');
    await preset(page, '7d');
    const text = unique('Newest note');
    await page.getByTestId('pcu-note').click();
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.click(plot.x + plot.width * 0.96, plot.y + plot.height * 0.5);
    await page.getByTestId('pcu-note-text').fill(text);
    await page.getByTestId('pcu-dialog-ok').click();
    await openTab(page, 'pens');
    await expect(page.getByTestId('pcu-note-item').filter({ hasText: text })).toBeVisible();
    // (The Core historian stores notes through store and forward: read back a little later.)
    await page.waitForTimeout(5000);
    await page.reload();
    await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
    await preset(page, '7d');
    await openTab(page, 'pens');
    const item = page.getByTestId('pcu-note-item').filter({ hasText: text });
    await expect(item).toBeVisible({ timeout: 30_000 });
    await item.locator('button').click();
    await page.getByTestId('pcu-note-delete').click();
    await page.getByTestId('pcu-note-delete-confirm').click();
    await expect(item).toHaveCount(0);
});

for (const [route, historian] of [['/trends', 'Core'], ['/timescale', 'TimescaleDB']] as const) {
    test(`a historian note changed and moved on the ${historian} historian is there once after a reload, as changed`, async ({ page }) => {
        // (The Core historian stored a changed note as a second one: after a reload both were listed.)
        if (historian === 'TimescaleDB') needsTimescale();
        await openChart(page, route);
        await signIn(page, 'alice');
        await preset(page, '7d');
        const base = unique('Edited note');
        await page.getByTestId('pcu-note').click();
        const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
        await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
        await page.getByTestId('pcu-note-text').fill(`${base} first`);
        await page.getByTestId('pcu-dialog-ok').click();
        await openTab(page, 'pens');
        const ours = page.getByTestId('pcu-note-item').filter({ hasText: base });
        const reread = async () => {
            // (Both historians store notes in batches: read back a little later, in a new session.)
            await page.waitForTimeout(5000);
            await page.reload();
            await expect(page.getByTestId('pcu-starting')).toHaveCount(0, { timeout: 30_000 });
            await preset(page, '7d');
            await openTab(page, 'pens');
        };
        await reread();
        await expect(ours).toHaveCount(1, { timeout: 30_000 });
        // Its text changed.
        await ours.locator('button').click();
        await page.getByTestId('pcu-note-text').fill(`${base} second`);
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
        await reread();
        await expect(ours).toHaveCount(1, { timeout: 30_000 });
        await expect(ours).toContainText(`${base} second`);
        await expect(page.getByTestId('pcu-note-item').filter({ hasText: `${base} first` })).toHaveCount(0);
        // Moved an hour earlier, its text changed again.
        await ours.locator('button').click();
        const time = page.getByTestId('pcu-note-time');
        const was = await time.inputValue();
        const earlier = new Date(Date.parse(`${was.replace(' ', 'T')}Z`) - 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
        await time.fill(earlier);
        await page.getByTestId('pcu-note-text').fill(`${base} moved`);
        await page.getByTestId('pcu-dialog-ok').click();
        await expect(page.getByTestId('pcu-note-text')).toHaveCount(0);
        // At once, before the historian has it: the moved note in place of the one it was, never both.
        await expect(ours.filter({ hasText: `${base} moved` })).toHaveCount(1);
        expect(await ours.count()).toBe(1);
        await reread();
        await expect(ours).toHaveCount(1, { timeout: 30_000 });
        await expect(ours).toContainText(`${base} moved`);
        await expect(ours).toContainText(earlier.slice(11, 16));
        // Removed again, so runs do not pile notes up.
        await ours.locator('button').click();
        await page.getByTestId('pcu-note-delete').click();
        await page.getByTestId('pcu-note-delete-confirm').click();
        await expect(ours).toHaveCount(0);
        await reread();
        await expect(ours).toHaveCount(0);
    });
}

test('a historian note whose change can no longer be stored keeps its draft and says why', async ({ page, browser }) => {
    await openChart(page);
    await signIn(page, 'alice');
    await preset(page, '7d');
    const base = unique('Kept draft');
    await page.getByTestId('pcu-note').click();
    const plot = (await page.getByTestId('pcu-plot').boundingBox())!;
    await page.mouse.click(plot.x + plot.width * 0.5, plot.y + plot.height * 0.5);
    await page.getByTestId('pcu-note-text').fill(base);
    await page.getByTestId('pcu-dialog-ok').click();
    await openTab(page, 'pens');
    const ours = page.getByTestId('pcu-note-item').filter({ hasText: base });
    await expect(ours).toHaveCount(1, { timeout: 30_000 });
    await ours.locator('button').click();
    await page.getByTestId('pcu-note-text').fill(`${base} changed`);
    const gateway = await browser.newPage();
    await gatewayLogin(gateway);
    const was = await editConfiguration(gateway, 'default', { noteRoles: ['E2E-nobody'] });
    try {
        // The configuration changed in place: the dialog stays with its draft, and says it can no longer be saved.
        await expect(page.getByTestId('pcu-note-stuck')).toContainText('can no longer be saved', { timeout: 30_000 });
        await expect(page.getByTestId('pcu-note-text')).toHaveValue(`${base} changed`);
        await expect(page.getByTestId('pcu-dialog-ok')).toBeDisabled();
        await expect(page.getByTestId('pcu-note-local')).toHaveCount(0);
        await page.getByRole('button', { name: 'Cancel' }).click();
        // Nothing was kept with the chart in its place.
        await expect(ours).toHaveCount(1);
        await expect(page.getByTestId('pcu-note-item').filter({ hasText: `${base} changed` })).toHaveCount(0);
    } finally {
        await editConfiguration(gateway, 'default', { noteRoles: was.noteRoles ?? [] });
    }
    // Removed again, so runs do not pile notes up.
    await expect(ours.locator('button')).toBeEnabled({ timeout: 30_000 });
    await ours.locator('button').click();
    await page.getByTestId('pcu-note-delete').click();
    await page.getByTestId('pcu-note-delete-confirm').click();
    await expect(ours).toHaveCount(0);
    await gateway.close();
});
