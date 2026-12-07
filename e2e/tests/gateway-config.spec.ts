import { execFileSync } from 'child_process';
import { Locator, Page } from '@playwright/test';
import { expect, gatewayLogin, openChart, openTab, test } from './helpers';
import { encodeStateForTest } from './state';

// Services > PowerChart Ultra: the platform's resource grid, create wizard, edit drawer and
// generated form on the configuration resource type.
const LIST = '/app/services/powerchart-ultra';
const TYPE = 'com.mustrysolutions.powerchartultra/configuration';

const row = (page: Page, name: string): Locator =>
    page.locator('[data-table-type=row]').filter({ has: page.getByText(name, { exact: true }) });

/** A field of the open create wizard or edit drawer, by its name in the form. */
const field = (page: Page, name: string): Locator => page.locator(`[name="${name}"]:visible`);

/**
 * Closes the toasts, which stay on screen and can cover the rows' menu buttons (on 2027 the
 * wizard's Create too). By attribute: behind an open wizard they are hidden from role queries.
 */
async function closeToasts(page: Page): Promise<void> {
    for (const close of await page.locator('[aria-label="close-toast-button"]:visible').all()) {
        await close.click({ timeout: 2000 }).catch(() => undefined);
    }
}

async function menu(page: Page, name: string, item: string): Promise<void> {
    await closeToasts(page);
    await row(page, name).locator('button[data-label=show-more-button]').click();
    await page.getByText(item, { exact: true }).click();
}

/** The newest toast (the platform keeps earlier ones on screen for a while). */
const toast = (page: Page): Locator => page.locator('[role=alert]').last();

/** A call to the platform's resource API with the session's CSRF token. */
async function api(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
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

test('gateway page: the platform list with status, descriptions kept on upgrade, and a row menu over the table', async ({ page }) => {
    await gatewayLogin(page);
    await page.goto(LIST);
    await expect(page.getByText('Configurations', { exact: true }).first()).toBeVisible();
    // The seeded configurations carry their description as an attribute, as the module's
    // earlier page wrote it: on start it moves to the resource's own description.
    await expect(row(page, 'default')).toContainText('Sample project trends');
    await expect(row(page, 'restricted')).toContainText('pcr_');
    await expect(row(page, 'timescale')).toContainText('powerchart');
    await expect(row(page, 'default')).toContainText('RUNNING');
    // The database check runs in the background; then the list shows the saved chart count.
    await expect(async () => {
        await page.reload();
        await expect(row(page, 'default').locator('[data-column-id=saved-charts]')).toHaveText(/^\d+$/, { timeout: 2000 });
    }).toPass({ timeout: 60_000 });

    // The row menu is the platform's: it opens outside the table, below the last row too.
    await row(page, 'timescale').locator('button[data-label=show-more-button]').click();
    const testItem = page.getByText('Test Connection', { exact: true });
    await expect(testItem).toBeVisible();
    const table = await page.locator('[data-table-type=table]').boundingBox();
    const item = await page.getByText('Delete', { exact: true }).boundingBox();
    expect(item!.y + item!.height).toBeGreaterThan(table!.y + table!.height);
    await testItem.click();
    await expect(toast(page)).toContainText('Tables are in place');
});

test('gateway page: create, refuse mistakes, edit lists as lines, refuse a sharing copy, delete', async ({ page }) => {
    const name = `e2e-${Date.now().toString(36)}`;
    // Its own tables each run (a run that failed halfway leaves its configuration behind).
    const prefix = `e2e${Date.now().toString(36).slice(-6)}_`;
    await gatewayLogin(page);
    await page.goto(LIST);
    await expect(row(page, 'default')).toBeVisible();

    await page.getByRole('button', { name: 'Create Configuration' }).first().click();
    const create = page.getByRole('button', { name: 'Create Configuration' }).last();
    await field(page, 'name').fill(name);
    await field(page, 'description').fill('Made by the e2e test');
    await page.locator('#database-connection-input').click();
    await page.getByRole('option', { name: 'powerchart', exact: true }).click();
    // The form checks what the annotations say: the prefix pattern, then the limits.
    await field(page, 'config.tablePrefix').fill('bad prefix;');
    await field(page, 'config.adminRole').click();
    await expect(page.getByText('Letters, digits and underscores, starting with a letter (at most 20).')).toBeVisible();
    await page.getByRole('button', { name: 'Show Advanced' }).click();
    await field(page, 'config.maxPens').fill('500');
    await field(page, 'config.adminRole').click();
    await expect(page.getByText('Maximum Pens must be a whole number from 1 to 200, or empty.')).toBeVisible();
    await field(page, 'config.maxPens').fill('4');
    // The gateway refuses the default configuration's tables: two configurations never share charts.
    await field(page, 'config.tablePrefix').fill('pcu_');
    await create.click();
    await expect(toast(page)).toContainText("Table prefix pcu_ is used by configuration 'default'");
    await field(page, 'config.tablePrefix').fill(prefix);
    // And a state colour that is not one.
    await field(page, 'config.stateColors').fill('Auto = #2e7d32\nCleaning blue');
    await closeToasts(page);
    await create.click();
    await expect(toast(page)).toContainText('State colour "Cleaning blue" is not a state and a colour');
    await field(page, 'config.stateColors').fill('Auto = #2e7d32\nCleaning = #2f6fb0');
    await field(page, 'config.browseRoots').fill('[default]PowerChartDemo/Tank');
    const excluded = ['[default]PowerChartDemo/Tank/Diagnostics', '[default]PowerChartDemo/Tank/Spare'];
    await field(page, 'config.excludedTagPaths').fill(excluded.join('\n'));
    const hideLive = hideLiveBox(page);
    await expect(hideLive).not.toBeChecked();
    await hideLive.check();
    await page.locator('#alarm-journal-input').click();
    await page.getByRole('option', { name: 'Journal', exact: true }).click();
    await closeToasts(page);
    await create.click();
    await expect(toast(page)).toContainText('Configuration created');
    await expect(row(page, name)).toContainText(prefix);
    await expect(row(page, name)).toContainText('Made by the e2e test');
    await expect(row(page, name)).toContainText('RUNNING');

    // Stored as the resource API and files keep it: lists as arrays.
    const stored = await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`);
    expect(stored.json.config.browseRoots).toEqual(['[default]PowerChartDemo/Tank']);
    expect(stored.json.config.excludedTagPaths).toEqual(excluded);
    expect(stored.json.config.hideTagsWithoutHistory).toBe(true);
    expect(stored.json.config.stateColors).toEqual(['Auto = #2e7d32', 'Cleaning = #2f6fb0']);
    expect(stored.json.config.maxPens).toBe(4);

    // Edit: the platform's drawer, lists one per line.
    await menu(page, name, 'Edit');
    await expect(field(page, 'config.maxPens')).toHaveValue('4');
    await expect(field(page, 'config.excludedTagPaths')).toHaveValue(excluded.join('\n'));
    await expect(hideLiveBox(page)).toBeChecked();
    await expect(field(page, 'config.stateColors')).toHaveValue('Auto = #2e7d32\nCleaning = #2f6fb0');
    await field(page, 'config.saveRoles').fill('Engineer\nLead');
    // A limit left empty is no limit (and empty is how a new configuration starts).
    await expect(field(page, 'config.maxRangeDays')).toHaveValue('');
    await field(page, 'config.maxPens').fill('');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(toast(page)).toContainText('Changes saved');
    const cleared = await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`);
    expect(cleared.json.config.maxPens ?? null).toBeNull();
    expect((await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`)).json.config.saveRoles)
        .toEqual(['Engineer', 'Lead']);
    // Unsaved changes: the drawer asks before it closes.
    await menu(page, name, 'Edit');
    await expect(field(page, 'config.saveRoles')).toHaveValue('Engineer\nLead');
    await field(page, 'config.adminRole').fill('Somebody');
    await page.getByRole('button', { name: 'Cancel' }).last().click();
    await expect(page.getByText('Discard Unsaved Changes?')).toBeVisible();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.getByText('Discard Unsaved Changes?')).toHaveCount(0);

    // A copy would share the chart table: refused, with what to do instead.
    await menu(page, name, 'Duplicate');
    // (By its name: on 2027 the dialog's last input is the collection.)
    await field(page, 'name').last().fill(`${name} copy`);
    await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
    await expect(toast(page)).toContainText(`A copy of '${name}' would store its charts in the same tables`);
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();

    await menu(page, name, 'Delete');
    await page.getByRole('button', { name: /^delete$/i }).last().click();
    await expect(toast(page)).toContainText('Configuration deleted');
    await expect(row(page, name)).toHaveCount(0);
});

test('gateway page: a configuration whose database is missing is faulted, with the reason', async ({ page }) => {
    const name = `e2e-faulted-${Date.now().toString(36)}`;
    await gatewayLogin(page);
    await page.goto(LIST);
    await expect(row(page, 'default')).toBeVisible();
    const created = await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{
        name, enabled: true, description: 'No such database',
        config: { databaseConnection: 'no-such-db', tablePrefix: 'pcf_' }
    }]);
    expect(created.status).toBe(200);
    await page.reload();
    await expect(row(page, name)).toContainText('FAULTED');
    await row(page, name).getByText(/FAULTED$/).click();
    await expect(page.getByText("Database connection 'no-such-db' does not exist").first()).toBeVisible();
    await page.keyboard.press('Escape');

    // Disabled: no longer faulted.
    await menu(page, name, 'Disable');
    await page.getByRole('button', { name: /^disable$/i }).last().click();
    await expect(row(page, name)).toContainText('DISABLED');
    await menu(page, name, 'Delete');
    await page.getByRole('button', { name: /^delete$/i }).last().click();
    await expect(row(page, name)).toHaveCount(0);
});

/** The Hide Tags Without History box (named as {@link switchBox} is, by version). */
const hideLiveBox = (page: Page): Locator =>
    page.getByRole('checkbox', { name: /^(Hide Tags Without History|Leave tags without history out)/ });

/** The edit drawer's Switch Chart Storage box. */
// (8.3.0's form names the checkbox after the text beside it, 8.3.6's after its label.)
const switchBox = (page: Page): Locator =>
    page.getByRole('checkbox', { name: /^(Switch Chart Storage|Switch to the tables above in this Save)/ });

/** SQL in the stack's own database (PCU_STACK names a second stack, from its .env.local). */
function sql(statement: string): string {
    return execFileSync('docker', ['exec', `${process.env.PCU_STACK || 'pcu'}-db`, 'psql', '-U', 'powerchart', '-d', 'powerchart', '-tA',
        '-c', statement], { encoding: 'utf8' }).trim();
}

test('gateway page: a hand-edited configuration that cannot be read is faulted with why', async ({ page }) => {
    const name = `e2e-hand-${Date.now().toString(36).slice(-6)}`;
    const dir = `/usr/local/bin/ignition/data/config/resources/core/${TYPE}`;
    const container = `${process.env.PCU_STACK || 'pcu'}-ignition`;
    const shell = (script: string) => execFileSync('docker', ['exec', '-u', '0', container, 'sh', '-c', script],
        { encoding: 'utf8' });
    await gatewayLogin(page);
    const scan = () => api(page, 'POST', '/data/api/v1/scan/config');
    try {
        // (A config.json edited by hand: a limit that is no whole number.)
        shell(`mkdir -p ${dir}/${name} && printf '%s' '{"scope":"A","version":1,"restricted":false,"overridable":true,`
            + `"files":["config.json"],"attributes":{"enabled":true}}' > ${dir}/${name}/resource.json && printf '%s' `
            + `'{"databaseConnection":"","tablePrefix":"pch_","maxPens":"twelve"}' > ${dir}/${name}/config.json && `
            + `chown -R $(stat -c %u:%g ${dir}/default) ${dir}/${name}`);
        expect((await scan()).status).toBe(200);
        await page.goto(LIST);
        await expect(async () => {
            await page.reload();
            await expect(row(page, name)).toContainText('FAULTED', { timeout: 2000 });
        }).toPass({ timeout: 30_000 });
        await row(page, name).getByText(/FAULTED$/).click();
        await expect(page.getByText('A limit is a whole number, or empty for no limit: twelve.').first()).toBeVisible();
        // (Written by hand without a key: the module gives it one, which keeps its chart table through a rename.)
        await expect.poll(() => shell(`cat ${dir}/${name}/resource.json`), { timeout: 30_000 }).toMatch(/"uuid": "[0-9a-f-]{36}"/);
        await page.screenshot({ path: test.info().outputPath('unreadable-configuration.png') });
        await page.keyboard.press('Escape');
    } finally {
        shell(`rm -rf ${dir}/${name}`);
        await scan();
    }
});

test('gateway page: names that differ only in case are refused, and two such records on disk both stay off with why', async ({ page }) => {
    const id = Date.now().toString(36).slice(-6);
    const lower = `e2e-case-${id}`;
    const upper = lower.toUpperCase();
    const dir = `/usr/local/bin/ignition/data/config/resources/core/${TYPE}`;
    const container = `${process.env.PCU_STACK || 'pcu'}-ignition`;
    const shell = (script: string) => execFileSync('docker', ['exec', '-u', '0', container, 'sh', '-c', script],
        { encoding: 'utf8' });
    await gatewayLogin(page);
    const scan = () => api(page, 'POST', '/data/api/v1/scan/config');
    const record = (name: string) => `mkdir -p ${dir}/${name} && printf '%s' '{"scope":"A","version":1,"restricted":false,`
        + `"overridable":true,"files":["config.json"],"attributes":{"enabled":true}}' > ${dir}/${name}/resource.json && `
        + `printf '%s' '{"databaseConnection":"","tablePrefix":"pcc_"}' > ${dir}/${name}/config.json && `
        + `chown -R $(stat -c %u:%g ${dir}/default) ${dir}/${name}`;
    try {
        // (Through the platform's API, as the create wizard does: the second name is refused before it is stored.)
        expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: lower, enabled: true,
            config: { databaseConnection: '', tablePrefix: 'pcc_' } }])).status).toBe(200);
        const refused = await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: upper, enabled: true,
            config: { databaseConnection: '', tablePrefix: 'pcc_' } }]);
        expect(refused.status).not.toBe(200);
        expect(JSON.stringify(refused.json)).toContain('has this name but for case');
        expect((await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${upper}`)).status).not.toBe(200);
        // (Two such records put on disk by hand: neither runs, both stay, each says why.)
        shell(record(upper));
        expect((await scan()).status).toBe(200);
        await page.goto(LIST);
        for (const name of [lower, upper]) {
            await expect(async () => {
                await page.reload();
                await expect(row(page, name)).toContainText('FAULTED', { timeout: 2000 });
            }).toPass({ timeout: 30_000 });
        }
        await row(page, upper).getByText(/FAULTED$/).click();
        await expect(page.getByText('differ only in case, so none of them runs').first()).toBeVisible();
        await page.screenshot({ path: test.info().outputPath('case-twins.png') });
        await page.keyboard.press('Escape');
    } finally {
        shell(`rm -rf ${dir}/${upper} ${dir}/${lower}`);
        await scan();
    }
});

test('gateway page: a renamed configuration keeps its chart table once its old name goes to another table', async ({ page }) => {
    test.setTimeout(180_000);
    const id = Date.now().toString(36).slice(-6);
    const plant = `e2e-ren-${id}`;
    const site = `e2e-site-${id}`;
    const first = `prn${id}_`;
    const other = `pro${id}_`;
    await gatewayLogin(page);
    const running = async (name: string) => expect(async () => {
        await page.reload();
        await expect(row(page, name)).toContainText('RUNNING', { timeout: 2000 });
    }).toPass({ timeout: 60_000 });
    try {
        expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: plant, enabled: true,
            config: { databaseConnection: 'powerchart', tablePrefix: first } }])).status).toBe(200);
        await page.goto(LIST);
        await running(plant);
        await expect.poll(() => sql(`SELECT config_name FROM ${first}owner`), { timeout: 30_000 }).toBe(plant);
        // Disabled, it is renamed, and its old name is taken by a new configuration on another table
        // before the renamed one runs again: the table still records the old name.
        await menu(page, plant, 'Disable');
        await page.getByRole('button', { name: /^disable$/i }).last().click();
        await expect(row(page, plant)).toContainText('DISABLED');
        expect((await api(page, 'POST', `/data/api/v1/resources/rename/${TYPE}/${plant}`, { name: site })).status).toBe(200);
        expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: plant, enabled: true,
            config: { databaseConnection: 'powerchart', tablePrefix: other } }])).status).toBe(200);
        await page.reload();
        await running(plant);
        await menu(page, site, 'Enable');
        await page.getByRole('button', { name: /^enable$/i }).last().click().catch(() => undefined);
        // The renamed configuration takes its own table on, not refused as belonging to the new one.
        await running(site);
        await expect.poll(() => sql(`SELECT config_name FROM ${first}owner`), { timeout: 30_000 }).toBe(site);
        await expect(row(page, site)).not.toContainText('FAULTED');
        expect(sql(`SELECT config_name FROM ${other}owner`)).toBe(plant);
        // (The claim holds the configuration's key, its resource's uuid, which the rename kept.)
        const key = (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${site}`)).json?.attributes?.uuid;
        expect(key).toMatch(/^[0-9a-f-]{36}$/);
        expect(sql(`SELECT config_key FROM ${first}owner`)).toBe(key);
    } finally {
        for (const name of [plant, site]) {
            const found = await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`);
            if (found.status === 200 && found.json?.signature) {
                await api(page, 'DELETE', `/data/api/v1/resources/${TYPE}/${name}/${found.json.signature}`);
            }
        }
    }
});

for (const enabled of [false, true]) {
test(`gateway page: a table claimed before keys under its name in other letters is keyed only after the rename back to that name (${enabled ? 'enabled, after its tables were checked' : 'disabled'})`, async ({ page }) => {
    test.setTimeout(180_000);
    const id = Date.now().toString(36).slice(-6) + (enabled ? 'e' : 'd');
    const name = `e2e-case-${id}`;
    const stored = name.toUpperCase();
    const prefix = `pck${id}_`;
    await gatewayLogin(page);
    try {
        // (An owner table as the module made it before keys, its claim in other letters than the
        // configuration's name: renamed by hand before the upgrade.)
        sql(`CREATE TABLE ${prefix}owner (owner_slot BIGINT NOT NULL PRIMARY KEY, config_name VARCHAR(255), claimed_at BIGINT)`);
        sql(`INSERT INTO ${prefix}owner (owner_slot, config_name, claimed_at) VALUES (1, '${stored}', 0)`);
        expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name, enabled,
            config: { databaseConnection: 'powerchart', tablePrefix: prefix } }])).status).toBe(200);
        await page.goto(LIST);
        await expect(row(page, name)).toContainText(enabled ? 'RUNNING' : 'DISABLED');
        if (enabled) {
            // (Its store uses the table, the claim left as it is: the check of its tables is done
            // once its chart table is there and the list counts its charts.)
            await expect.poll(() => sql(`SELECT count(*) FROM information_schema.tables WHERE table_name = '${prefix}chart'`),
                { timeout: 30_000 }).toBe('1');
            await expect(async () => {
                await page.reload();
                await expect(row(page, name).locator('[data-column-id=saved-charts]')).toHaveText(/^\d+$/, { timeout: 2000 });
            }).toPass({ timeout: 60_000 });
        }
        // Its key is not written there, and a rename to another name is refused with why.
        await expect.poll(() => sql(`SELECT count(*) FROM information_schema.columns WHERE table_name = '${prefix}owner' `
            + `AND column_name = 'config_key'`), { timeout: 30_000 }).toBe('1');
        expect(sql(`SELECT coalesce(config_key, 'none') FROM ${prefix}owner`)).toBe('none');
        await menu(page, name, 'Rename');
        await page.locator('input:visible').last().fill(`${name}-b`);
        await page.getByRole('button', { name: 'Rename', exact: true }).last().click();
        await expect(toast(page)).toContainText(`was claimed under the name '${stored}' before keys, which no configuration `
            + `has exactly, so its key is not recorded there. Rename it to '${stored}' first`);
        // (The toast slides in from the right.)
        await expect(toast(page)).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: test.info().outputPath('rename-refused.png') });
        await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
        expect(sql(`SELECT config_name || ' ' || coalesce(config_key, 'none') FROM ${prefix}owner`)).toBe(`${stored} none`);
        // The rename back to the name its table records goes ahead; then its key is recorded there.
        const key = (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`)).json?.attributes?.uuid;
        expect(key).toMatch(/^[0-9a-f-]{36}$/);
        expect((await api(page, 'POST', `/data/api/v1/resources/rename/${TYPE}/${name}`, { name: stored })).status).toBe(200);
        await expect.poll(() => sql(`SELECT coalesce(config_key, 'none') FROM ${prefix}owner`), { timeout: 30_000 }).toBe(key);
    } finally {
        for (const n of [name, stored, `${name}-b`]) {
            const found = await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${n}`);
            if (found.status === 200 && found.json?.signature) {
                await api(page, 'DELETE', `/data/api/v1/resources/${TYPE}/${n}/${found.json.signature}`);
            }
        }
        sql(`DROP TABLE IF EXISTS ${prefix}owner`);
        sql(`DROP TABLE IF EXISTS ${prefix}chart`);
        sql(`DROP TABLE IF EXISTS ${prefix}favourite`);
    }
});
}

test('gateway page: a configuration disabled and renamed keeps its chart table from one on a second connection to the same database', async ({ page }) => {
    test.setTimeout(240_000);
    const id = Date.now().toString(36).slice(-6);
    const plant = `e2e-own-${id}`;
    const site = `e2e-ownsite-${id}`;
    const maintenance = `e2e-maint-${id}`;
    const connection = `e2e-second-${id}`;
    const prefix = `pso${id}_`;
    const DB = 'ignition/database-connection';
    await gatewayLogin(page);
    const status = async (name: string, text: string) => expect(async () => {
        await page.reload();
        await expect(row(page, name)).toContainText(text, { timeout: 2000 });
    }).toPass({ timeout: 60_000 });
    // (A second Ignition connection to the same database as "powerchart".)
    const powerchart = (await api(page, 'GET', `/data/api/v1/resources/find/${DB}/powerchart`)).json;
    try {
        expect((await api(page, 'POST', `/data/api/v1/resources/${DB}`, [{ name: connection, enabled: true,
            config: powerchart.config }])).status).toBe(200);
        expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: plant, enabled: true,
            config: { databaseConnection: 'powerchart', tablePrefix: prefix } }])).status).toBe(200);
        await page.goto(LIST);
        await status(plant, 'RUNNING');
        await expect.poll(() => sql(`SELECT config_name FROM ${prefix}owner`), { timeout: 30_000 }).toBe(plant);
        sql(`INSERT INTO ${prefix}chart (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, `
            + `share_roles, chart_state, created_at, updated_at, updated_by, revision, deleted_at) VALUES ('e2e${id}', `
            + `'default', 'alice', 'alice', 'Private ${id}', '', 'private', '[]', '{}', 1, 1, 'alice', 1, 0)`);
        // Disabled, then renamed: the table records the old name, and no record has it any more.
        await menu(page, plant, 'Disable');
        await page.getByRole('button', { name: /^disable$/i }).last().click();
        await expect(row(page, plant)).toContainText('DISABLED');
        const before = (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${plant}`)).json?.attributes?.uuid;
        expect((await api(page, 'POST', `/data/api/v1/resources/rename/${TYPE}/${plant}`, { name: site })).status).toBe(200);
        expect((await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${site}`)).json?.attributes?.uuid).toBe(before);
        // Maintenance reaches the same table through the second connection: refused, the charts stay out of reach.
        expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: maintenance, enabled: true,
            config: { databaseConnection: connection, tablePrefix: prefix } }])).status).toBe(200);
        await status(maintenance, 'FAULTED');
        await row(page, maintenance).getByText(/FAULTED$/).click();
        await expect(page.getByText(`belongs to configuration '${plant}'`).first()).toBeVisible();
        await page.keyboard.press('Escape');
        expect(sql(`SELECT config_key FROM ${prefix}owner`)).toBe(before);
        // Enabled again under its new name, the renamed one takes its table on, renamed in the claim.
        await menu(page, site, 'Enable');
        await page.getByRole('button', { name: /^enable$/i }).last().click().catch(() => undefined);
        await status(site, 'RUNNING');
        await expect.poll(() => sql(`SELECT config_name FROM ${prefix}owner`), { timeout: 30_000 }).toBe(site);
        await expect(row(page, site).locator('[data-column-id=saved-charts]')).toHaveText('1');
        // And renamed while it runs, it keeps running on its table.
        const renamed = `${site}-b`;
        expect((await api(page, 'POST', `/data/api/v1/resources/rename/${TYPE}/${site}`, { name: renamed })).status).toBe(200);
        await status(renamed, 'RUNNING');
        await expect.poll(() => sql(`SELECT config_name FROM ${prefix}owner`), { timeout: 30_000 }).toBe(renamed);
        // (The platform's copy is a configuration of its own: a new key. A copy on the same table is
        // refused, so one that saves no charts is copied.)
        const plain = `e2e-plain-${id}`;
        expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: plain, enabled: true,
            config: { databaseConnection: '', tablePrefix: 'pcc_' } }])).status).toBe(200);
        const original = (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${plain}`)).json;
        const copying = await api(page, 'POST', `/data/api/v1/resources/copy?${new URLSearchParams({ resourceType: TYPE,
            signature: original.signature, fromName: plain, toName: `${plain}-copy`, toCollection: 'core' })}`);
        expect(copying.status, JSON.stringify(copying.json)).toBe(200);
        const copied = (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${plain}-copy`)).json?.attributes?.uuid;
        expect(copied).toMatch(/^[0-9a-f-]{36}$/);
        expect(copied).not.toBe(original.attributes.uuid);
        await page.screenshot({ path: test.info().outputPath('renamed-owner.png') });
    } finally {
        for (const name of [plant, site, `${site}-b`, `e2e-plain-${id}`, `e2e-plain-${id}-copy`, maintenance]) {
            const found = await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`);
            if (found.status === 200 && found.json?.signature) {
                await api(page, 'DELETE', `/data/api/v1/resources/${TYPE}/${name}/${found.json.signature}`);
            }
        }
        const found = await api(page, 'GET', `/data/api/v1/resources/find/${DB}/${connection}`);
        if (found.status === 200 && found.json?.signature) {
            await api(page, 'DELETE', `/data/api/v1/resources/${DB}/${connection}/${found.json.signature}`);
        }
    }
});

test('gateway page: Switch Chart Storage confirms one Save only: a cancelled refusal never confirms a later one, in a new session either', async ({ page, browser }) => {
    test.setTimeout(300_000);
    const id = Date.now().toString(36).slice(-6);
    const name = `e2e-switch-${id}`;
    const from = `psa${id}_`;
    const to = `psb${id}_`;
    await gatewayLogin(page);
    // A configuration of its own, so no other test sees its charts go.
    expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name, enabled: true,
        config: { databaseConnection: 'powerchart', tablePrefix: from } }])).status).toBe(200);
    try {
        await page.goto(LIST);
        const count = row(page, name).locator('[data-column-id=saved-charts]');
        await expect(async () => {
            await page.reload();
            await expect(count).toHaveText('0', { timeout: 2000 });
        }).toPass({ timeout: 60_000 });
        // (Its tables are made: one saved chart in them, then two.)
        const now = Date.now();
        const addChart = async (n: number) => {
            sql(`INSERT INTO ${from}chart (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, share_roles, `
                + `chart_state, created_at, updated_at, updated_by, revision, deleted_at) VALUES ('e2e${id}${n}', 'default', 'alice', `
                + `'alice', 'Switch ${n}', '', 'private', '[]', '{}', ${now}, ${now}, 'alice', 1, 0)`);
            await expect(async () => {
                await page.reload();
                await expect(count).toHaveText(String(n), { timeout: 2000 });
            }).toPass({ timeout: 60_000 });
        };
        await addChart(1);
        // One chart: said in the singular.
        await menu(page, name, 'Edit');
        await field(page, 'config.tablePrefix').fill(to);
        await expect(page.getByTestId('pcu-storage-warning'))
            .toContainText(`Its 1 saved chart stays in the ${from} tables on database powerchart and would stop showing (changing back shows it again).`);
        await page.getByRole('button', { name: 'Save Changes' }).click();
        await expect(page.locator('[role=alert]').filter({ hasText: 'Not saved:' }))
            .toContainText('Not saved: 1 saved chart would stop showing. Tick Switch Chart Storage to switch (see the warning above).');
        await page.getByRole('button', { name: 'Cancel' }).last().click();
        const discard1 = page.getByRole('button', { name: 'Discard', exact: true });
        if (await discard1.isVisible().catch(() => false)) await discard1.click();
        await addChart(2);

        const refuse = async (p: Page) => {
            await menu(p, name, 'Edit');
            await expect(switchBox(p)).not.toBeChecked();
            const warning = p.getByTestId('pcu-storage-warning');
            await expect(warning).toHaveCount(0);
            await field(p, 'config.tablePrefix').fill(to);
            // Warned about before Save, saying where the charts stay.
            await expect(warning).toContainText('Saving switches this configuration to other tables');
            await expect(warning).toContainText(`Its 2 saved charts stay in the ${from} tables on database powerchart`);
            await expect(warning).toContainText('tick Switch Chart Storage');
            // (Back as stored: the warning goes; then the change again.)
            await field(p, 'config.tablePrefix').fill(from);
            await expect(warning).toHaveCount(0);
            await field(p, 'config.tablePrefix').fill(to);
            await p.getByRole('button', { name: 'Save Changes' }).click();
            // One line that points at the warning, not the warning again over it.
            const refused = p.locator('[role=alert]').filter({ hasText: 'Not saved:' });
            await expect(refused).toContainText('Not saved: 2 saved charts would stop showing. Tick Switch Chart Storage to switch (see the warning above).');
            await expect(refused).not.toContainText('changing back');
            await p.getByRole('button', { name: 'Cancel' }).last().click();
            const discard = p.getByRole('button', { name: 'Discard', exact: true });
            if (await discard.isVisible().catch(() => false)) await discard.click();
            expect((await api(p, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`)).json.config.tablePrefix).toBe(from);
        };
        // Refused, then cancelled.
        await refuse(page);
        // A new session of the same admin: the first Save of the same change is refused again.
        const context = await browser.newContext();
        const other = await context.newPage();
        try {
            await gatewayLogin(other);
            await other.goto(LIST);
            await refuse(other);

            // Ticked in the Save itself: it switches.
            await menu(other, name, 'Edit');
            await field(other, 'config.tablePrefix').fill(to);
            await switchBox(other).check();
            await other.getByRole('button', { name: 'Save Changes' }).click();
            await expect(row(other, name)).toContainText(to);
            // Never kept: clear again as stored, and in the next edit.
            await expect.poll(async () => (await api(other, 'GET', `/data/api/v1/resources/find/${TYPE}/${name}`)).json.config,
                { timeout: 30_000 }).toMatchObject({ tablePrefix: to, switchChartStorage: false });
            await expect(async () => {
                await other.reload();
                await expect(row(other, name).locator('[data-column-id=saved-charts]')).toHaveText('0', { timeout: 2000 });
            }).toPass({ timeout: 60_000 });
            await menu(other, name, 'Edit');
            await expect(switchBox(other)).not.toBeChecked();
            // Back: the new tables hold no charts, so there is nothing to confirm, and the two show again.
            await field(other, 'config.tablePrefix').fill(from);
            await other.getByRole('button', { name: 'Save Changes' }).click();
            await expect(row(other, name)).toContainText(from);
            await expect(async () => {
                await other.reload();
                await expect(row(other, name).locator('[data-column-id=saved-charts]')).toHaveText('2', { timeout: 2000 });
            }).toPass({ timeout: 60_000 });
        } finally {
            await context.close();
        }
    } finally {
        await page.goto(LIST);
        await menu(page, name, 'Delete');
        await page.getByRole('button', { name: /^delete$/i }).last().click();
        await expect(row(page, name)).toHaveCount(0);
        for (const p of [from, to]) {
            sql(`DROP TABLE IF EXISTS ${p}chart, ${p}owner, ${p}favourite`);
        }
    }
});

test('gateway page: an edit of a configuration tells the charts on it, and no other chart', async ({ page, browser }) => {
    // (A chart on 'restricted' and one on 'default', each counting the configChanged events its session gets.)
    const counted = async (route: string) => {
        const p = await (await browser.newContext()).newPage();
        const seen = { n: 0 };
        p.on('websocket', (ws) => ws.on('framereceived', (f) => {
            seen.n += (String(f.payload).match(/configChanged/g) || []).length;
        }));
        await openChart(p, route);
        return { p, seen };
    };
    const restricted = await counted('/restricted');
    const other = await counted('/trends');
    await gatewayLogin(page);
    const find = async () => (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/restricted`)).json;
    const before = await find();
    const was = before.config.maxExportPoints;
    const put = async (value: unknown) => {
        const now = await find();
        const r = await api(page, 'PUT', `/data/api/v1/resources/${TYPE}`, [{
            name: now.name, signature: now.signature, enabled: now.enabled, description: now.description,
            config: { ...now.config, maxExportPoints: value }
        }]);
        expect(r.status, JSON.stringify(r.json)).toBe(200);
    };
    try {
        await put(123_456);
        await expect.poll(() => restricted.seen.n, { timeout: 20_000 }).toBeGreaterThan(0);
        // (A moment for any event to the other chart to arrive too.)
        await restricted.p.waitForTimeout(2000);
        expect(other.seen.n).toBe(0);
    } finally {
        await put(was ?? null);
    }
    await restricted.p.context().close();
    await other.p.context().close();
});

test('gateway page: a configuration kept from saving tells its charts only when what they are told changes', async ({ page, browser }) => {
    test.setTimeout(150_000);
    // (A chart counting the configChanged events its session gets.)
    const counted = async (route: string) => {
        const p = await (await browser.newContext()).newPage();
        const seen = { n: 0 };
        p.on('websocket', (ws) => ws.on('framereceived', (f) => {
            seen.n += (String(f.payload).match(/configChanged/g) || []).length;
        }));
        await openChart(p, route);
        return { p, seen };
    };
    const restricted = await counted('/restricted');
    const timescale = await counted('/timescale');
    const id = Date.now().toString(36).slice(-6);
    const twin = `e2e-twin-${id}`;
    const dir = `/usr/local/bin/ignition/data/config/resources/core/${TYPE}`;
    const container = `${process.env.PCU_STACK || 'pcu'}-ignition`;
    const shell = (script: string) => execFileSync('docker', ['exec', '-u', '0', container, 'sh', '-c', script],
        { encoding: 'utf8' });
    await gatewayLogin(page);
    const scan = () => api(page, 'POST', '/data/api/v1/scan/config');
    const find = async () => (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/timescale`)).json;
    const was = (await find()).config.maxExportPoints;
    const put = async (value: unknown) => {
        const now = await find();
        const r = await api(page, 'PUT', `/data/api/v1/resources/${TYPE}`, [{
            name: now.name, signature: now.signature, enabled: now.enabled, description: now.description,
            config: { ...now.config, maxExportPoints: value }
        }]);
        expect(r.status, JSON.stringify(r.json)).toBe(200);
    };
    try {
        // A record put on disk by hand on restricted's chart table: both are kept from saving, and told so.
        shell(`mkdir -p ${dir}/${twin} && printf '%s' '{"scope":"A","version":1,"restricted":false,`
            + `"overridable":true,"files":["config.json"],"attributes":{"enabled":true}}' > ${dir}/${twin}/resource.json && `
            + `printf '%s' '{"databaseConnection":"powerchart","tablePrefix":"pcr_"}' > ${dir}/${twin}/config.json && `
            + `chown -R $(stat -c %u:%g ${dir}/default) ${dir}/${twin}`);
        expect((await scan()).status).toBe(200);
        await expect.poll(() => restricted.seen.n, { timeout: 30_000 }).toBeGreaterThan(0);
        // (The key the module gives the record is written in a change of its own: let it settle.)
        await restricted.p.waitForTimeout(5000);
        const settled = restricted.seen.n;
        const otherBefore = timescale.seen.n;
        // An edit of another configuration builds restricted again, still kept from saving as before:
        // its charts are told nothing.
        await put(123_456);
        await expect.poll(() => timescale.seen.n, { timeout: 20_000 }).toBeGreaterThan(otherBefore);
        await restricted.p.waitForTimeout(2000);
        expect(restricted.seen.n).toBe(settled);
        // The record gone, restricted saves again: told.
        shell(`rm -rf ${dir}/${twin}`);
        expect((await scan()).status).toBe(200);
        await expect.poll(() => restricted.seen.n, { timeout: 30_000 }).toBeGreaterThan(settled);
    } finally {
        shell(`rm -rf ${dir}/${twin}`);
        await scan();
        await put(was ?? null);
        await restricted.p.context().close();
        await timescale.p.context().close();
    }
});

test('gateway page: a chart open on a configuration takes a lower pen limit at once, keeping what fits', async ({ page, browser }) => {
    // A chart on 'restricted' (at most 3 pens) with 3 pens; Maximum Pens set to 2 on the gateway.
    const chart = await (await browser.newContext()).newPage();
    const paths = ['Flow', 'Pressure', 'Temperature'].map((x) => `[default]PowerChartDemo/Line1/${x}`);
    await openChart(chart, `/restricted#pcu=${encodeStateForTest(paths)}`);
    await openTab(chart, 'pens');
    await expect(chart.getByTestId('pcu-pen')).toHaveCount(3);
    await gatewayLogin(page);
    const find = async () => (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/restricted`)).json;
    const was = (await find()).config.maxPens;
    const put = async (value: unknown) => {
        const now = await find();
        const r = await api(page, 'PUT', `/data/api/v1/resources/${TYPE}`, [{
            name: now.name, signature: now.signature, enabled: now.enabled, description: now.description,
            config: { ...now.config, maxPens: value }
        }]);
        expect(r.status, JSON.stringify(r.json)).toBe(200);
    };
    try {
        await put(2);
        await expect(chart.getByTestId('pcu-pen')).toHaveCount(2, { timeout: 20_000 });
        await expect(chart.getByTestId('pcu-notice')).toContainText('a chart here has at most 2');
        await expect(chart.getByTestId('pcu-pen').filter({ hasText: 'Line1/Flow' })).toContainText(/points?/);
    } finally {
        await put(was ?? null);
        await chart.context().close();
    }
});

test('gateway page: changes to browse roots and excluded paths update the tag tree and existing pens', async ({ page, browser }) => {
    test.setTimeout(120_000);
    // A chart on 'restricted' (Line1 only) with a pen of Line1 and one of Line2, which it refuses.
    const chart = await (await browser.newContext()).newPage();
    const paths = ['Line1/Flow', 'Line2/Flow'].map((x) => `[default]PowerChartDemo/${x}`);
    await openChart(chart, `/restricted#pcu=${encodeStateForTest(paths)}`);
    const pen = (name: string) => chart.getByTestId('pcu-pen').filter({ hasText: name });
    const folder = (path: string) => chart.locator(`[data-testid=pcu-folder][data-path="[default]PowerChartDemo${path}"]`);
    await openTab(chart, 'pens');
    await expect(pen('Line1/Flow').locator('.pcu-pen__stat')).toContainText(/points?/, { timeout: 30_000 });
    await expect(pen('Line2/Flow').locator('.pcu-error')).toBeVisible({ timeout: 30_000 });
    await openTab(chart, 'tags');
    await expect(folder('/Line1')).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
    await expect(folder('/Line2')).toHaveCount(0);
    await gatewayLogin(page);
    const find = async () => (await api(page, 'GET', `/data/api/v1/resources/find/${TYPE}/restricted`)).json;
    const was = (await find()).config;
    const put = async (browseRoots: string[], excludedTagPaths = was.excludedTagPaths) => {
        const now = await find();
        const r = await api(page, 'PUT', `/data/api/v1/resources/${TYPE}`, [{
            name: now.name, signature: now.signature, enabled: now.enabled, description: now.description,
            config: { ...now.config, browseRoots, excludedTagPaths }
        }]);
        expect(r.status, JSON.stringify(r.json)).toBe(200);
    };
    try {
        // Widened to the provider: the demo's Line2 is visible, but the definition folder never is.
        await put(['[default]']);
        await expect(chart.locator('[data-testid=pcu-folder][data-path="[default]"]'))
            .toHaveAttribute('aria-expanded', 'true', { timeout: 20_000 });
        await expect(folder('')).toBeVisible();
        await expect(chart.locator('[data-testid=pcu-folder][data-path="[default]_types_"]')).toHaveCount(0);
        await folder('').click();
        await expect(folder('/Line2')).toBeVisible();
        await openTab(chart, 'pens');
        await expect(pen('Line2/Flow').locator('.pcu-error')).toHaveCount(0, { timeout: 20_000 });
        await expect(pen('Line2/Flow').locator('.pcu-pen__stat')).toContainText(/points?/, { timeout: 20_000 });
        // Excluding Line2 revokes its pen and hides the branch while keeping Line1 accessible.
        await put(['[default]'], ['[default]PowerChartDemo/Line2']);
        await expect(pen('Line2/Flow').locator('.pcu-error')).toBeVisible({ timeout: 20_000 });
        await expect(pen('Line2/Flow').locator('.pcu-pen__stat')).toHaveCount(0);
        await expect(pen('Line1/Flow').locator('.pcu-pen__stat')).toContainText(/points?/, { timeout: 20_000 });
        await openTab(chart, 'tags');
        await expect(folder('')).toBeVisible();
        if (await folder('').getAttribute('aria-expanded') !== 'true') await folder('').click();
        await expect(folder('/Line1')).toBeVisible();
        await expect(folder('/Line2')).toHaveCount(0);
        await chart.getByTestId('pcu-search').fill('line2 flow');
        await expect(chart.getByTestId('pcu-search-none')).toContainText('No tags match');
    } finally {
        await put(was.browseRoots);
        await chart.context().close();
    }
});
