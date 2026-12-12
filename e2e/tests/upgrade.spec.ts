import { execFileSync } from 'child_process';
import { Locator, Page } from '@playwright/test';
import { expect, gatewayLogin, test } from './helpers';

// An upgrade keeps every saved chart and star: tables in the layout an earlier version made are
// migrated by Ignition's DBTableSchema on this gateway's PostgreSQL when a configuration starts
// on them (the path a gateway start takes too), and nothing in them is lost.
const LIST = '/app/services/powerchart-ultra';
const TYPE = 'com.mustrysolutions.powerchartultra/configuration';

/** SQL in the stack's own database (PCU_STACK names a second stack, from its .env.local). */
function sql(statement: string): string {
    return execFileSync('docker', ['exec', `${process.env.PCU_STACK || 'pcu'}-db`, 'psql', '-U', 'powerchart', '-d', 'powerchart', '-tA',
        '-c', statement], { encoding: 'utf8' }).trim();
}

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

const row = (page: Page, name: string): Locator =>
    page.locator('[data-table-type=row]').filter({ has: page.getByText(name, { exact: true }) });

/** Deletes a configuration through the page's row menu. */
async function remove(page: Page, name: string): Promise<void> {
    await page.goto(LIST);
    for (const close of await page.getByRole('button', { name: 'close-toast-button' }).all()) {
        await close.click({ timeout: 2000 }).catch(() => undefined);
    }
    await row(page, name).locator('button[data-label=show-more-button]').click();
    await page.getByText('Delete', { exact: true }).click();
    await page.getByRole('button', { name: /^delete$/i }).last().click();
    await expect(row(page, name)).toHaveCount(0);
}

const columns = (table: string): string[] =>
    sql(`SELECT column_name FROM information_schema.columns WHERE table_name = '${table}' ORDER BY column_name`).split('\n').filter(Boolean);

/** The chart table as v1.0.0 before favourites made it (origin/main), on PostgreSQL; without {@code drop}. */
function oldChartTable(prefix: string, drop: string[] = []): void {
    const cols: Array<[string, string]> = [['chart_id', 'varchar(255) NOT NULL PRIMARY KEY'], ['owner_source', 'varchar(255)'],
        ['owner_user', 'varchar(255)'], ['owner_name', 'varchar(255)'], ['title', 'varchar(255)'], ['folder', 'varchar(255)'],
        ['visibility', 'varchar(255)'], ['share_roles', 'text'], ['chart_state', 'text'], ['created_at', 'bigint'],
        ['updated_at', 'bigint'], ['updated_by', 'varchar(255)'], ['revision', 'bigint'], ['deleted_at', 'bigint']];
    sql(`CREATE TABLE ${prefix}chart (${cols.filter(([n]) => !drop.includes(n)).map(([n, t]) => `${n} ${t}`).join(', ')})`);
    sql(`CREATE TABLE ${prefix}owner (owner_slot bigint NOT NULL PRIMARY KEY, config_name varchar(255), claimed_at bigint)`);
}

test('upgrade: tables of an earlier version are migrated on PostgreSQL without losing a chart or a star', async ({ page }) => {
    test.setTimeout(240_000);
    const id = Date.now().toString(36).slice(-6);
    // origin/main: a chart table and an owner table, no favourites yet.
    const v0 = { name: `e2e-up0-${id}`, prefix: `pu0${id}_` };
    // Round 1 (favourites), with a chart table that lacks a column a later version added.
    const v1 = { name: `e2e-up1-${id}`, prefix: `pu1${id}_` };
    const state = JSON.stringify({ pens: [{ path: '[default]PowerChartDemo/Line1/Temperature' }], start: 1764000000000, end: 1764003600000 });
    const now = Date.now();
    oldChartTable(v0.prefix);
    sql(`INSERT INTO ${v0.prefix}owner VALUES (1, '${v0.name}', ${now})`);
    sql(`INSERT INTO ${v0.prefix}chart VALUES ('up0${id}', 'default', 'alice', 'Alice', 'Kept from v0', 'Upgrades', 'everyone', '[]', `
        + `'${state}', ${now}, ${now}, 'alice', 3, 0)`);
    oldChartTable(v1.prefix, ['deleted_at']);
    sql(`INSERT INTO ${v1.prefix}owner VALUES (1, '${v1.name}', ${now})`);
    sql(`CREATE TABLE ${v1.prefix}favourite (favourite_id varchar(255) NOT NULL PRIMARY KEY, user_source varchar(255), `
        + `user_name varchar(255), chart_id varchar(255), created_at bigint)`);
    sql(`INSERT INTO ${v1.prefix}chart (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, share_roles, chart_state, `
        + `created_at, updated_at, updated_by, revision) VALUES ('up1${id}', 'default', 'bob', 'Bob', 'Kept from v1', '', 'roles', `
        + `'["Engineer"]', '${state}', ${now}, ${now}, 'bob', 7)`);
    sql(`INSERT INTO ${v1.prefix}favourite VALUES ('fav${id}', 'default', 'alice', 'up1${id}', ${now})`);

    await gatewayLogin(page);
    try {
        for (const v of [v0, v1]) {
            expect((await api(page, 'POST', `/data/api/v1/resources/${TYPE}`, [{ name: v.name, enabled: true,
                config: { databaseConnection: 'powerchart', tablePrefix: v.prefix } }])).status).toBe(200);
        }
        // Started on the old tables: each reads its one chart (the list counts it through the store).
        await page.goto(LIST);
        for (const v of [v0, v1]) {
            const count = row(page, v.name).locator('[data-column-id=saved-charts]');
            await expect(async () => {
                await page.reload();
                await expect(count).toHaveText('1', { timeout: 2000 });
            }).toPass({ timeout: 90_000 });
        }
        // What DBTableSchema made of them: the favourite table added to v0, the missing column to v1.
        expect(columns(`${v0.prefix}favourite`)).toEqual(['chart_id', 'created_at', 'favourite_id', 'user_name', 'user_source']);
        expect(columns(`${v1.prefix}chart`)).toContain('deleted_at');
        // (Tags came later still: the column added to both, empty, so each chart reads its folder as its tag.)
        expect(columns(`${v0.prefix}chart`)).toContain('tags');
        expect(sql(`SELECT tags IS NULL FROM ${v0.prefix}chart`)).toBe('t');
        // Nothing lost or changed: every row as it was, the column added empty.
        expect(sql(`SELECT title, folder, visibility, revision, chart_state FROM ${v0.prefix}chart`))
            .toBe(`Kept from v0|Upgrades|everyone|3|${state}`);
        expect(sql(`SELECT title, owner_user, share_roles, revision, deleted_at IS NULL FROM ${v1.prefix}chart`))
            .toBe('Kept from v1|bob|["Engineer"]|7|t');
        expect(sql(`SELECT user_source, user_name, chart_id FROM ${v1.prefix}favourite`)).toBe(`default|alice|up1${id}`);
        expect(sql(`SELECT config_name FROM ${v1.prefix}owner`)).toBe(v1.name);
    } finally {
        for (const v of [v0, v1]) {
            await remove(page, v.name).catch(() => undefined);
            sql(`DROP TABLE IF EXISTS ${v.prefix}chart, ${v.prefix}owner, ${v.prefix}favourite, ${v.prefix}chart_view`);
        }
    }
});
