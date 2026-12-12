import { chartActions, savedTarget, stillAsked } from '../chart/actions';
import { STAR_WISHES_KEY } from '../chart/favourites';
import { ChartState, defaultState } from '../chart/state';
import { busyWait, COUNTS_BUSY_JITTER_MS, COUNTS_BUSY_RETRY_MS, keptCounts, SavedChart, SavedCharts, SavedHost, SavedState } from '../component/SavedCharts';

const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);

interface Sent {
    op: string;
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
}

/** A store like the tab's session storage. */
function storage() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
}

const summary = (id: string, starred = false, stars: number | null = 2) =>
    ({ id, title: id, tags: [], visibility: 'everyone', roles: [], owner: 'bob', mine: true, canEdit: true, updatedAt: 0, starred, stars });

const record = (id: string, revision = 1) => ({ id, title: id, tags: [], visibility: 'private', roles: [], owner: 'bob', mine: true,
    canEdit: true, canShare: true, revision, starred: false, stars: null, state: {} });

/** Saved charts as a chart sees them, with the requests made and what was said. */
function harness(over: { source?: string; store?: ReturnType<typeof storage> } = {}) {
    const state: SavedState = {
        user: { authenticated: true, canStar: true, userName: 'bob', source: over.source ?? 'default' },
        charts: [summary('a')], chartsError: null, favourites: [], favouritesProblem: null, chartsTruncated: false, starStatus: {}, saved: null
    };
    const sent: Sent[] = [];
    const said = { toasts: [] as string[], lost: [] as string[] };
    let gen = 0;
    let config = 'default';
    const store = over.store ?? storage();
    const host: SavedHost = {
        request: <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
            sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
        }),
        state: () => state,
        update: (fn) => { const p = fn(state); if (p) Object.assign(state, p); },
        generation: () => gen,
        mounted: () => true,
        configName: () => config,
        chartState: (_raw, now): ChartState => defaultState(now, 3_600_000),
        toast: (t) => said.toasts.push(t),
        lost: (id, status) => { said.lost.push(`${id}:${status}`); state.saved = null; },
        storage: () => store
    };
    const charts = new SavedCharts(host);
    return { state, sent, said, charts, store, ops: (op: string) => sent.filter((s) => s.op === op), nextChart: () => { gen++; },
        /** The chart switched to another configuration (a new chart generation too, as the chart counts one). */
        switchTo: (name: string) => { config = name; gen++; charts.reset(); } };
}

const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
};

const savedOf = (h: ReturnType<typeof harness>, id: string): SavedChart => h.charts.toSaved(record(id), T0);

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('stars', () => {
    test('a star shows at once; a list read while it is on its way is not shown, and the list is read again after', async () => {
        const h = harness();
        void h.charts.load();
        h.charts.star('a', true);
        expect(h.state.charts![0].starred).toBe(true);
        expect(h.state.starStatus.a).toEqual({ pending: true });
        // The older list (without the star) answers first: left out.
        h.ops('charts.list')[0].resolve({ items: [summary('a')] });
        await settle();
        expect(h.state.charts![0].starred).toBe(true);
        h.ops('charts.star')[0].resolve({ starred: true, stars: 3 });
        await settle();
        expect(h.state.charts![0].stars).toBe(3);
        expect(h.state.starStatus.a).toBeUndefined();
        expect(h.ops('charts.list')).toHaveLength(2);
    });

    test('a refused star goes back as it was and says why at the star', async () => {
        const h = harness();
        h.charts.star('a', true);
        h.ops('charts.star')[0].reject(new Error('The chart database is not reachable'));
        await settle();
        expect(h.state.charts![0].starred).toBe(false);
        expect(h.state.starStatus.a).toEqual({ failed: 'The chart database is not reachable.' });
        expect(h.said.toasts[0]).toBe('Not starred: The chart database is not reachable');
    });

    test('a star the gateway kept but could not count stays, its count moved by one', async () => {
        const h = harness();
        h.charts.star('a', true);
        h.ops('charts.star')[0].resolve({ starred: true });
        await settle();
        expect(h.state.charts![0]).toMatchObject({ starred: true, stars: 3 });
        expect(h.state.starStatus.a).toBeUndefined();
    });

    test('a click not answered before a reload is sent again for the same user of the same identity source only', () => {
        const store = storage();
        harness({ store }).charts.star('a', true);
        expect(JSON.parse(store.getItem(STAR_WISHES_KEY)!)[0]).toMatchObject({ source: 'default', user: 'bob', id: 'a', on: true });
        // Another identity source, the same username: not this user's click.
        const other = harness({ source: 'corp-ad', store });
        other.charts.replay();
        expect(other.ops('charts.star')).toHaveLength(0);
        const same = harness({ store });
        same.charts.replay();
        expect(same.ops('charts.star').map((s) => s.payload)).toEqual([{ id: 'a', on: true }]);
    });

    test('Clear removed asks the gateway to take a star off only when its chart cannot come back, also when sent again', () => {
        const store = storage();
        const h = harness({ store });
        h.charts.star('a', false, 'clear');
        // (A plain unstar names nothing more.)
        h.charts.star('b', false);
        expect(h.ops('charts.star').map((o) => o.payload)).toEqual([{ id: 'a', on: false, removedOnly: true }, { id: 'b', on: false }]);
        // Not answered before a reload: sent again as Clear removed asked it.
        const again = harness({ store });
        again.charts.replay();
        expect(again.ops('charts.star').map((o) => o.payload)).toEqual([{ id: 'a', on: false, removedOnly: true }, { id: 'b', on: false }]);
    });

    test('a star Clear removed left on (its chart may still be restored) stays on', async () => {
        const h = harness();
        h.charts.star('a', false, 'clear');
        h.ops('charts.star')[0].resolve({ starred: true, stars: null, kept: true });
        await settle();
        expect(h.state.charts![0].starred).toBe(true);
        expect(h.state.starStatus.a).toBeUndefined();
    });

    test('a session that may not star is told why', () => {
        const h = harness();
        h.state.user = { authenticated: false, userName: '' };
        h.charts.star('a', true);
        expect(h.said.toasts).toEqual(['Sign in to star charts.']);
        expect(h.sent).toHaveLength(0);
    });
});

describe('the list', () => {
    test('a list the gateway cut says so until a whole one comes; the saved chart on screen missing from it is asked about, not taken as gone', async () => {
        const h = harness();
        h.state.saved = savedOf(h, 'b');
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [summary('a')], favourites: [], truncated: true });
        await settle();
        expect(h.state.chartsTruncated).toBe(true);
        expect(h.said.lost).toEqual([]);
        expect(h.ops('charts.open').map((x) => x.payload.id)).toEqual(['b']);
        void h.charts.load();
        h.ops('charts.list')[1].resolve({ items: [summary('a'), summary('b')], favourites: [] });
        await settle();
        expect(h.state.chartsTruncated).toBe(false);
    });

    test('an answer to an older list than the one shown is not shown, nor is its failure', async () => {
        const h = harness();
        void h.charts.load();
        void h.charts.load();
        const [older, newer] = h.ops('charts.list');
        newer.resolve({ items: [summary('b')], favourites: [] });
        await settle();
        older.resolve({ items: [summary('a'), summary('removed')], favourites: [] });
        await settle();
        expect(h.state.charts!.map((c) => c.id)).toEqual(['b']);
        void h.charts.load();
        void h.charts.load();
        const [third, fourth] = h.ops('charts.list').slice(2);
        fourth.resolve({ items: [summary('c')], favourites: [] });
        await settle();
        third.reject(new Error('The chart database is down.'));
        await settle();
        expect(h.state.chartsError).toBeNull();
        expect(h.state.charts!.map((c) => c.id)).toEqual(['c']);
    });

    test('answers in the order asked are each shown, the newest last', async () => {
        const h = harness();
        void h.charts.load();
        void h.charts.load();
        const [older, newer] = h.ops('charts.list');
        older.reject(new Error('Busy.'));
        await settle();
        expect(h.state.chartsError).toBe('Busy.');
        newer.resolve({ items: [summary('b')], favourites: [] });
        await settle();
        expect(h.state.chartsError).toBeNull();
        expect(h.state.charts!.map((c) => c.id)).toEqual(['b']);
    });
});

describe('the saved chart on screen', () => {
    test('an open answered for a chart that is no longer asked for is dropped', async () => {
        const h = harness();
        const p = h.charts.open('a');
        h.nextChart();
        h.ops('charts.open')[0].resolve({ status: 'ok', chart: record('a') });
        expect(await p).toBeNull();
    });

    test('an open says how it went: the chart, a status, or an error', async () => {
        const h = harness();
        const ok = h.charts.open('a');
        h.ops('charts.open')[0].resolve({ status: 'ok', chart: { ...record('a'), damaged: true } });
        expect(await ok).toMatchObject({ chart: { id: 'a' }, damaged: true });
        const no = h.charts.open('b');
        h.ops('charts.open')[1].resolve({ status: 'noAccess' });
        expect(await no).toEqual({ status: 'noAccess' });
        const busy = h.charts.open('c');
        const e = Object.assign(new Error('The gateway is busy.'), { code: 'busy' });
        h.ops('charts.open')[2].reject(e);
        expect(await busy).toEqual({ error: e });
    });

    test('a delete is sent for the chart as the dialog showed it, even after a save moved the chart on screen on', async () => {
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        // (The dialog opened at revision 1; the save on its way came back as revision 2.)
        const target = savedTarget(h.state.saved)!;
        const asked = { gen: 0, chart: target };
        h.state.saved = { ...h.state.saved, revision: 2 };
        expect(stillAsked(asked, 0, h.state.saved)).toBe(false);
        void h.charts.remove(target);
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'a', revision: 1 });
        // Still the same chart at the same revision: still asked; another chart: not.
        expect(stillAsked(asked, 0, { id: 'a', revision: 1 })).toBe(true);
        expect(stillAsked(asked, 1, { id: 'a', revision: 1 })).toBe(false);
        expect(stillAsked(asked, 0, { id: 'b', revision: 1 })).toBe(false);
        expect(stillAsked(asked, 0, null)).toBe(false);
        expect(target).toEqual({ id: 'a', title: h.state.saved.title, revision: 1 });
        expect(savedTarget(null)).toBeNull();
        // A dialog opened on an unsaved chart is about no saved chart: once one is on screen, not asked.
        expect(stillAsked({ gen: 0, chart: null }, 0, null)).toBe(true);
        expect(stillAsked({ gen: 0, chart: null }, 0, { id: 'a', revision: 1 })).toBe(false);
    });

    test('a save answered after another chart was put on screen says it is not current', async () => {
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        const p = h.charts.update(h.state.saved, { state: {} });
        h.nextChart();
        h.ops('charts.update')[0].resolve({ chart: record('a', 2) });
        const r = await p;
        expect(r).toMatchObject({ ok: true, current: false });
        expect(h.ops('charts.update')[0].payload).toMatchObject({ id: 'a', revision: 1 });
    });

    test('a second Save while the first is on its way is not sent (no false conflict); after the answer it is', async () => {
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        const state = defaultState(T0, 3_600_000);
        const first = h.charts.save(h.state.saved, state);
        expect(await h.charts.save(h.state.saved, state)).toBeNull();
        expect(h.ops('charts.update')).toHaveLength(1);
        h.ops('charts.update')[0].resolve({ chart: record('a', 2) });
        expect(await first).toMatchObject({ ok: true, current: true, value: { revision: 2 } });
        // The next Save goes out, at the revision the first one's answer gave.
        h.state.saved = (await first)!.ok ? { ...h.state.saved, revision: 2 } : h.state.saved;
        const again = h.charts.save(h.state.saved, state);
        expect(h.ops('charts.update')).toHaveLength(2);
        expect(h.ops('charts.update')[1].payload).toMatchObject({ id: 'a', revision: 2, patch: { state } });
        h.ops('charts.update')[1].reject(Object.assign(new Error('busy'), { code: 'busy' }));
        expect(await again).toMatchObject({ ok: false });
        // (A failed save lets the next one go too.)
        void h.charts.save(h.state.saved, state);
        expect(h.ops('charts.update')).toHaveLength(3);
    });

    test('a delete names the revision the confirmation was about; a conflict comes back as it is', async () => {
        const h = harness();
        h.state.saved = { ...savedOf(h, 'a'), revision: 4 };
        const p = h.charts.remove(h.state.saved);
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'a', revision: 4 });
        const conflict = Object.assign(new Error('This chart was saved again since you asked to delete it: nothing was deleted.'), { code: 'conflict' });
        h.ops('charts.delete')[0].reject(conflict);
        expect(await p).toEqual({ ok: false, error: conflict, current: true });
        expect(h.said.lost).toEqual([]);
    });

    test('a refusal because the chart is gone says so once', async () => {
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        expect(h.charts.lostBy(Object.assign(new Error('gone'), { code: 'removed' }), 'a')).toBe(true);
        expect(h.charts.lostBy(Object.assign(new Error('busy'), { code: 'busy' }), 'a')).toBe(false);
        expect(h.said.lost).toEqual(['a:removed']);
    });

    test('the list that no longer has the chart on screen asks for it; a lost one is said', async () => {
        const h = harness();
        h.state.saved = savedOf(h, 'gone');
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [summary('a')], favourites: [] });
        await settle();
        const ask = h.ops('charts.open')[0];
        expect(ask.payload).toEqual({ id: 'gone' });
        ask.resolve({ status: 'removed' });
        await settle();
        expect(h.said.lost).toEqual(['gone:removed']);
    });

    test('a list that says the user may no longer change the chart on screen takes Save, Rename, Share and Delete away; its draft and revision stay', async () => {
        const h = harness();
        // A former admin has Carol's chart open, at revision 4, with a draft on screen.
        h.state.saved = { ...h.charts.toSaved({ ...record('c', 4), owner: 'carol', mine: false, visibility: 'roles', roles: ['Ops'] }, T0) };
        const before = h.state.saved;
        const user = { authenticated: true, canSave: true, canShare: true, isAdmin: false };
        const offered = () => chartActions(user, h.state.saved, true, false);
        expect(offered()).toMatchObject({ save: true, rename: true, share: true, remove: true });
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [{ ...summary('c'), owner: 'carol', mine: false, canEdit: false, canShare: false,
            revision: 4, roles: [], visibility: 'roles' }], favourites: [] });
        await settle();
        expect(h.state.saved).toMatchObject({ id: 'c', canEdit: false, canShare: false, mine: false, roles: [], revision: 4 });
        expect(h.state.saved!.state).toBe(before.state);
        expect(offered()).toMatchObject({ save: false, saveCopy: true, rename: false, share: false, remove: false, revert: true });
        // Made admin again: back, with the roles the gateway tells for the same revision.
        void h.charts.load();
        h.ops('charts.list')[1].resolve({ items: [{ ...summary('c'), owner: 'carol', mine: false, canEdit: true, canShare: true,
            revision: 4, roles: ['Ops'], visibility: 'roles' }], favourites: [] });
        await settle();
        expect(h.state.saved).toMatchObject({ canEdit: true, canShare: true, roles: ['Ops'], revision: 4 });
        expect(offered()).toMatchObject({ save: true, rename: true, share: true, remove: true });
    });

    test('a check of the chart on screen that answers it is still there brings what the user may do with it', async () => {
        const h = harness();
        h.state.saved = { ...savedOf(h, 'a'), starred: true, stars: 3 };
        void h.charts.check();
        h.ops('charts.open')[0].resolve({ status: 'ok', chart: { ...record('a', 2), canEdit: false, canShare: false, mine: false, starred: undefined } });
        await settle();
        // (Its star stays as it was when the answer does not say it; its revision is the one it was saved at.)
        expect(h.state.saved).toMatchObject({ canEdit: false, canShare: false, mine: false, starred: true, stars: 3, revision: 1 });
    });

    test('what the user may do with the chart on screen follows the newest asked of a list and a check, whichever answers last', async () => {
        const user = { authenticated: true, canSave: true, canShare: true, isAdmin: false };
        const carol = { ...record('c', 4), owner: 'carol', mine: false, visibility: 'roles', roles: ['Ops'] };
        const listed = (canEdit: boolean) => ({ items: [{ ...summary('c'), owner: 'carol', mine: false, canEdit, canShare: canEdit,
            revision: 4, roles: canEdit ? ['Ops'] : [], visibility: 'roles' }], favourites: [] });
        // (Sol, round 29) Back in the window a check goes out; the user loses the admin role; a list
        // asked after it takes Save and Share away; the older check answers late, from before the change.
        const h = harness();
        h.state.saved = h.charts.toSaved(carol, T0);
        const offered = () => chartActions(user, h.state.saved, true, false);
        h.charts.focused();
        void h.charts.load();
        h.ops('charts.list')[0].resolve(listed(false));
        await settle();
        expect(offered()).toMatchObject({ save: false, share: false });
        h.ops('charts.open')[0].resolve({ status: 'ok', chart: { ...carol, canEdit: true, canShare: true } });
        await settle();
        expect(offered()).toMatchObject({ save: false, share: false });
        expect(h.state.saved).toMatchObject({ canEdit: false, canShare: false, roles: [] });

        // The other way round: a check asked after a list wins over that list's late answer, whose
        // charts are still shown.
        const k = harness();
        k.state.saved = k.charts.toSaved(carol, T0);
        void k.charts.load();
        void k.charts.check();
        k.ops('charts.open')[0].resolve({ status: 'ok', chart: { ...carol, canEdit: false, canShare: false } });
        await settle();
        k.ops('charts.list')[0].resolve(listed(true));
        await settle();
        expect(k.state.saved).toMatchObject({ canEdit: false, canShare: false });
        expect(k.state.charts![0]).toMatchObject({ id: 'c', canEdit: true });
    });

    test('an access answer asked about another chart, or under another configuration, is not taken for the chart on screen', async () => {
        const carol = { ...record('c', 4), owner: 'carol', mine: false, visibility: 'roles', roles: ['Ops'] };
        const listed = (canEdit: boolean) => ({ items: [{ ...summary('c'), owner: 'carol', mine: false, canEdit, canShare: canEdit,
            revision: 4, roles: [], visibility: 'roles' }], favourites: [] });
        const h = harness();
        h.state.saved = h.charts.toSaved(carol, T0);
        void h.charts.load();
        // The same chart opened again meanwhile: its open is the newer word, the list's is not taken.
        h.nextChart();
        h.state.saved = h.charts.toSaved({ ...carol, canEdit: false, canShare: false }, T0);
        h.ops('charts.list')[0].resolve(listed(true));
        await settle();
        expect(h.state.saved).toMatchObject({ canEdit: false, canShare: false });
        // A list asked now is taken.
        void h.charts.load();
        h.ops('charts.list')[1].resolve(listed(true));
        await settle();
        expect(h.state.saved).toMatchObject({ canEdit: true, canShare: true });
        // After a switch of configuration the order starts again: a list asked under the new one is taken.
        h.switchTo('other');
        h.state.saved = h.charts.toSaved(carol, T0);
        void h.charts.load();
        h.ops('charts.list')[2].resolve(listed(false));
        await settle();
        expect(h.state.saved).toMatchObject({ canEdit: false, canShare: false });
    });

    test('a denial from a check asked before a list that still lists the chart does nothing (Sol, round 30)', async () => {
        // Older check, newer list: the list answers first, the check's noAccess after.
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        h.charts.focused();
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [summary('a')], favourites: [] });
        await settle();
        h.ops('charts.open')[0].resolve({ status: 'noAccess' });
        await settle();
        expect(h.said.lost).toEqual([]);
        expect(h.state.saved).toMatchObject({ id: 'a' });
        // The same reply order the other way round: the newer check's denial is taken.
        const k = harness();
        k.state.saved = savedOf(k, 'a');
        void k.charts.load();
        k.charts.focused();
        k.ops('charts.list')[0].resolve({ items: [summary('a')], favourites: [] });
        await settle();
        k.ops('charts.open')[0].resolve({ status: 'noAccess' });
        await settle();
        expect(k.said.lost).toEqual(['a:noAccess']);
    });

    test.each(['noAccess', 'removed', 'notFound'])('a list whose favourite says %s, asked before a check that found the chart, does nothing', async (status) => {
        const gone = { items: [summary('x')], favourites: [{ id: 'a', status, chart: null }] };
        // Older list, newer check: the check confirms first, the list's denial comes after.
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        void h.charts.load();
        void h.charts.check();
        h.ops('charts.open')[0].resolve({ status: 'ok', chart: record('a') });
        await settle();
        h.ops('charts.list')[0].resolve(gone);
        await settle();
        expect(h.said.lost).toEqual([]);
        expect(h.state.saved).toMatchObject({ id: 'a' });
        // (The list itself is still shown.)
        expect(h.state.charts!.map((c) => c.id)).toEqual(['x']);
        // The other way round: a list asked after the check that confirmed it says it is gone.
        const k = harness();
        k.state.saved = savedOf(k, 'a');
        void k.charts.check();
        void k.charts.load();
        k.ops('charts.open')[0].resolve({ status: 'ok', chart: record('a') });
        await settle();
        k.ops('charts.list')[0].resolve(gone);
        await settle();
        expect(k.said.lost).toEqual([`a:${status}`]);
    });

    test('a denial asked about the chart on screen before it was opened again is not taken', async () => {
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        h.charts.focused();
        h.nextChart();
        h.state.saved = savedOf(h, 'a');
        h.ops('charts.open')[0].resolve({ status: 'removed' });
        await settle();
        expect(h.said.lost).toEqual([]);
    });

    test('back in the window, the chart on screen is checked at most every 30 seconds', () => {
        const h = harness();
        h.state.saved = savedOf(h, 'a');
        h.charts.focused();
        h.charts.focused();
        expect(h.ops('charts.open')).toHaveLength(1);
        jest.advanceTimersByTime(30_000);
        h.charts.focused();
        expect(h.ops('charts.open')).toHaveLength(2);
    });
});

describe('the roles to share with', () => {
    test('asked of the gateway; a failure is said where the roles would be', async () => {
        const h = harness();
        const asked = h.charts.shareRoles();
        h.ops('charts.shareRoles')[0].resolve({ roles: ['Engineer', 'Lead', 3], problem: '' });
        expect(await asked).toEqual({ roles: ['Engineer', 'Lead'] });
        const why = h.charts.shareRoles();
        h.ops('charts.shareRoles')[1].resolve({ roles: [], problem: 'No user source here.' });
        expect(await why).toEqual({ roles: [], problem: 'No user source here.' });
        const failed = h.charts.shareRoles();
        h.ops('charts.shareRoles')[2].reject(Object.assign(new Error('The gateway is busy.'), { code: 'busy' }));
        expect(await failed).toEqual({ roles: [], problem: 'The roles to share with could not be listed: The gateway is busy.' });
    });
});

describe('a switch of configuration', () => {
    test('the list, favourites and star marks go; a list asked before the switch never replaces the new one', async () => {
        const h = harness();
        h.state.favourites = [];
        h.state.starStatus = { a: { failed: 'No.' } };
        void h.charts.load();
        h.switchTo('other');
        expect(h.state).toMatchObject({ charts: null, favourites: null, chartsError: null, favouritesProblem: null, starStatus: {} });
        void h.charts.load();
        h.ops('charts.list')[1].resolve({ items: [summary('new')], favourites: [] });
        await settle();
        h.ops('charts.list')[0].resolve({ items: [summary('old')], favourites: [] });
        await settle();
        expect(h.state.charts!.map((c) => c.id)).toEqual(['new']);
        // (Nor does an old one's failure.)
        void h.charts.load();
        h.switchTo('third');
        h.ops('charts.list')[2].reject(new Error('The chart database is down.'));
        await settle();
        expect(h.state.chartsError).toBeNull();
    });

    test('a star click asked before the switch is not shown after it, and is not sent again after a reload', async () => {
        const h = harness();
        h.charts.star('a', true);
        expect(JSON.parse(h.store.getItem(STAR_WISHES_KEY)!)).toHaveLength(1);
        h.switchTo('other');
        h.state.charts = [summary('a', false, 0)];
        h.ops('charts.star')[0].resolve({ starred: true, stars: 7 });
        await settle();
        expect(h.state.charts[0]).toMatchObject({ starred: false, stars: 0 });
        expect(h.state.starStatus).toEqual({});
        expect(h.said.toasts).toEqual([]);
        // Answered: the wish made under the old configuration is gone, and no list is read for it.
        expect(h.store.getItem(STAR_WISHES_KEY)).toBeNull();
        expect(h.ops('charts.list')).toHaveLength(0);
        // A list under the new configuration is not held back by the old star.
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [summary('a', true, 1)], favourites: [] });
        await settle();
        expect(h.state.charts![0]).toMatchObject({ starred: true, stars: 1 });
    });

    test('a list read while an old star is still on its way is shown under the new configuration', async () => {
        const h = harness();
        h.charts.star('a', true);
        h.switchTo('other');
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [summary('b')], favourites: [] });
        await settle();
        expect(h.state.charts!.map((c) => c.id)).toEqual(['b']);
    });

    test('a star click made after the switch is the new configuration\'s, whatever the old one\'s answer', async () => {
        const h = harness();
        h.charts.star('a', true);
        h.switchTo('other');
        h.state.charts = [summary('a', false, 0)];
        h.charts.star('a', true);
        expect(h.ops('charts.star')).toHaveLength(2);
        h.ops('charts.star')[0].resolve({ starred: true, stars: 7 });
        await settle();
        // (The new click's wish stays until its own answer.)
        const kept = JSON.parse(h.store.getItem(STAR_WISHES_KEY)!);
        expect(kept.map((w: { config: string }) => w.config)).toEqual(['other']);
        expect(h.state.starStatus.a).toEqual({ pending: true });
        h.ops('charts.star')[1].resolve({ starred: true, stars: 1 });
        await settle();
        expect(h.state.charts![0]).toMatchObject({ starred: true, stars: 1 });
        expect(h.store.getItem(STAR_WISHES_KEY)).toBeNull();
    });

    test('a click waiting behind one on its way is not sent under the new configuration', async () => {
        const h = harness();
        h.charts.star('a', true);
        h.charts.star('a', false);
        expect(h.ops('charts.star')).toHaveLength(1);
        h.switchTo('other');
        h.ops('charts.star')[0].resolve({ starred: true, stars: 3 });
        await settle();
        // (The old queue sent nothing more through the chart's gateway end, now the new configuration's.)
        expect(h.ops('charts.star')).toHaveLength(1);
        expect(h.store.getItem(STAR_WISHES_KEY)).toBeNull();
        expect(h.said.toasts).toEqual([]);
    });
});

describe('a save the browser stopped waiting for', () => {
    test('a create or update that ran out of time reads the list again, since it may have been made; another failure does not', async () => {
        const h = harness();
        const created = h.charts.create({ title: 'x', tags: [], visibility: 'private', roles: [], state: defaultState(T0, 3_600_000) });
        h.ops('charts.create')[0].reject(Object.assign(new Error('late'), { code: 'timeout' }));
        expect((await created).ok).toBe(false);
        await settle();
        expect(h.ops('charts.list')).toHaveLength(1);
        const updated = h.charts.update(savedOf(h, 'a'), { title: 'y' });
        h.ops('charts.update')[0].reject(Object.assign(new Error('no'), { code: 'conflict' }));
        expect((await updated).ok).toBe(false);
        await settle();
        expect(h.ops('charts.list')).toHaveLength(1);
    });
});

describe('the charts nobody opens', () => {
    test('are read on the gateway for an admin\'s clean-up, and a delete takes one off at once', async () => {
        const h = harness();
        void h.charts.loadUnused();
        expect(h.ops('charts.list')[0].payload).toEqual({ unused: true });
        expect(h.state.unused).toMatchObject({ items: null, error: null });
        h.ops('charts.list')[0].resolve({ items: [summary('old'), summary('older')], unusedSince: T0 - 90 * 86_400_000,
            countingSince: T0 - 400 * 86_400_000, truncated: true });
        await settle();
        expect(h.state.unused).toEqual({ items: [summary('old'), summary('older')], since: T0 - 90 * 86_400_000,
            countingSince: T0 - 400 * 86_400_000, truncated: true, error: null, opensLostSince: null, listedAt: null });
        const removed = h.charts.removeListed({ id: 'old', title: 'old', revision: 1 });
        h.ops('charts.delete')[0].resolve({});
        await removed;
        expect(h.state.unused!.items!.map((c) => c.id)).toEqual(['older']);
        void h.charts.loadUnused(true);
        expect(h.state.unused).toBeNull();
    });

    test('a failure says why; an answer asked under another configuration is dropped, and the switch clears what the list said', async () => {
        const h = harness();
        void h.charts.loadUnused();
        h.ops('charts.list')[0].reject(Object.assign(new Error('Usage counts are unavailable: no table'), { code: 'storage' }));
        await settle();
        expect(h.state.unused!.error).toContain('Usage counts are unavailable');
        void h.charts.loadUnused();
        Object.assign(h.state, { usageProblem: 'slow', countingSince: T0 });
        h.switchTo('other');
        h.ops('charts.list')[1].resolve({ items: [summary('x')] });
        await settle();
        expect(h.state.unused).toBeNull();
        expect(h.state.usageProblem).toBeNull();
        expect(h.state.countingSince).toBeNull();
    });

    test('a busy wait is its step and a random part of up to a second', () => {
        expect(COUNTS_BUSY_JITTER_MS).toBe(1_000);
        expect(busyWait(0, () => 0)).toBe(3_000);
        expect(busyWait(1, () => 0.5)).toBe(10_500);
        expect(busyWait(2, () => 0.9999)).toBe(30_999);
    });

    test('counts busy (another read held their turn): the list is read again after 3, 10 and 30 s, then says so', async () => {
        const h = harness();
        void h.charts.load();
        const busy = { items: [summary('a')], usageProblem: 'Open counts are being read already', usageBusy: true };
        h.ops('charts.list')[0].resolve(busy);
        await settle();
        expect(h.state.usageProblem).toContain('being read already');
        expect(COUNTS_BUSY_RETRY_MS).toEqual([3_000, 10_000, 30_000]);
        // Each busy answer read again, each wait longer (a clean-up list may hold the turn its whole 30 s).
        // (Each with up to a second more at random, so lists that met one busy turn do not ask again together.)
        for (const [i, wait] of COUNTS_BUSY_RETRY_MS.entries()) {
            jest.advanceTimersByTime(wait - 1);
            expect(h.ops('charts.list')).toHaveLength(i + 1);
            jest.advanceTimersByTime(COUNTS_BUSY_JITTER_MS);
            expect(h.ops('charts.list')).toHaveLength(i + 2);
            expect(h.ops('charts.list')[i + 1].payload).toEqual({});
            h.ops('charts.list')[i + 1].resolve(busy);
            await settle();
        }
        // Busy past the last: left as it says, no further read.
        jest.advanceTimersByTime(10 * 30_000);
        expect(h.ops('charts.list')).toHaveLength(4);
        expect(h.state.usageProblem).toContain('being read already');
        // Once a list had its counts, a later busy one is read again from the first wait.
        void h.charts.load();
        h.ops('charts.list')[4].resolve({ items: [summary('a')] });
        await settle();
        expect(h.state.usageProblem).toBeNull();
        void h.charts.load();
        h.ops('charts.list')[5].resolve(busy);
        await settle();
        jest.advanceTimersByTime(COUNTS_BUSY_RETRY_MS[0] + COUNTS_BUSY_JITTER_MS);
        expect(h.ops('charts.list')).toHaveLength(7);
        // A switch of configuration: a read again asked before it is not made.
        h.ops('charts.list')[6].resolve({ items: [] });
        await settle();
        void h.charts.load();
        h.ops('charts.list')[7].resolve(busy);
        await settle();
        h.switchTo('other');
        jest.advanceTimersByTime(COUNTS_BUSY_RETRY_MS[0]);
        expect(h.ops('charts.list')).toHaveLength(8);
    });

    test('a list with its counts, a Refresh\'s too, drops a busy list\'s read again still waiting', async () => {
        const h = harness();
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [summary('a')], usageProblem: 'busy', usageBusy: true });
        await settle();
        void h.charts.load();
        h.ops('charts.list')[1].resolve({ items: [{ ...summary('a'), opens30: 4 }], countingSince: T0 - 5 });
        await settle();
        jest.advanceTimersByTime(10 * 31_000);
        expect(h.ops('charts.list')).toHaveLength(2);
        expect(h.state.charts![0].opens30).toBe(4);
    });

    test('counts busy after a list had them: its counts and sort kept, the busy word held until the last read again', async () => {
        const h = harness();
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [{ ...summary('a'), opens30: 4, viewers30: 2, lastOpened: T0 - 1 }],
            favourites: [{ id: 'a', status: 'ok', starredAt: 1, chart: { ...summary('a', true), opens30: 4, viewers30: 2, lastOpened: T0 - 1 } }],
            countingSince: T0 - 5, unusedSince: T0 - 5, unusedFrom: T0 + 9, cleanUpReady: false });
        await settle();
        const cleanUp = { countingSince: T0 - 5, since: T0 - 5, from: T0 + 9, ready: false };
        expect(h.state.cleanUp).toEqual(cleanUp);
        const busy = { items: [summary('a'), summary('b')], favourites: [{ id: 'a', status: 'ok', starredAt: 1, chart: summary('a', true) }],
            usageProblem: 'Open counts are being read already', usageBusy: true };
        void h.charts.load();
        h.ops('charts.list')[1].resolve(busy);
        await settle();
        const kept = () => {
            expect(h.state.usageProblem).toBeNull();
            expect(h.state.countingSince).toBe(T0 - 5);
            expect(h.state.cleanUp).toEqual(cleanUp);
            expect(h.state.charts!.map((c) => c.opens30)).toEqual([4, undefined]);
            expect(h.state.charts![0]).toMatchObject({ viewers30: 2, lastOpened: T0 - 1 });
            expect(h.state.favourites![0].chart).toMatchObject({ opens30: 4, viewers30: 2 });
        };
        kept();
        for (let i = 0; i < COUNTS_BUSY_RETRY_MS.length; i++) {
            jest.advanceTimersByTime(COUNTS_BUSY_RETRY_MS[i] + COUNTS_BUSY_JITTER_MS);
            expect(h.ops('charts.list')).toHaveLength(i + 3);
            h.ops('charts.list')[i + 2].resolve(busy);
            await settle();
            if (i < COUNTS_BUSY_RETRY_MS.length - 1) kept();
        }
        // The last read again busy too: said, the counts gone with it.
        expect(h.state.usageProblem).toContain('being read already');
        expect(h.state.countingSince).toBeNull();
        expect(h.state.cleanUp).toBeNull();
        expect(h.state.charts![0].opens30).toBeUndefined();
    });

    test('keeps the counts of thousands of charts and favourites in one pass over each', () => {
        const n = 5_000;
        const before = Array.from({ length: n }, (_, i) => ({ ...summary(`c${i}`), opens30: i, viewers30: 1, lastOpened: T0 - i }));
        const favsBefore = before.map((c) => ({ id: c.id, status: 'ok' as const, starredAt: 1, chart: c }));
        const items = Array.from({ length: n }, (_, i) => summary(`c${i}`));
        const favs = items.map((c) => ({ id: c.id, status: 'ok' as const, starredAt: 1, chart: c }));
        const started = Date.now();
        const kept = keptCounts(items, favs, before, favsBefore);
        // (One lookup for both: a few ms, where one made per favourite froze the tab for seconds.)
        expect(Date.now() - started).toBeLessThan(1_000);
        expect(kept.charts[4_321]).toMatchObject({ id: 'c4321', opens30: 4_321, viewers30: 1, lastOpened: T0 - 4_321 });
        expect(kept.favourites[17].chart).toMatchObject({ id: 'c17', opens30: 17 });
        // (A chart the gateway sent counts of keeps its own.)
        expect(keptCounts([{ ...summary('c1'), opens30: 99 }], [], before, []).charts[0].opens30).toBe(99);
    });

    test('the list says by the gateway\'s clock whether the clean-up is offered yet', async () => {
        const h = harness();
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [], countingSince: T0 - 40 * 86_400_000, unusedSince: T0 - 40 * 86_400_000,
            unusedFrom: T0 - 10 * 86_400_000, cleanUpReady: true });
        await settle();
        expect(h.state.cleanUp).toEqual({ countingSince: T0 - 40 * 86_400_000, since: T0 - 40 * 86_400_000,
            from: T0 - 10 * 86_400_000, ready: true });
        void h.charts.load();
        h.ops('charts.list')[1].resolve({ items: [], usageProblem: 'Usage counts are unavailable: no table' });
        await settle();
        expect(h.state.cleanUp).toBeNull();
    });

    test('the list keeps when counting started', async () => {
        const h = harness();
        void h.charts.load();
        h.ops('charts.list')[0].resolve({ items: [summary('a')], countingSince: T0 - 5 });
        await settle();
        expect(h.state.countingSince).toBe(T0 - 5);
    });
});
