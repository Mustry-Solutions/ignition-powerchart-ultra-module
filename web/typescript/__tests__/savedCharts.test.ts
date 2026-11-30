import { STAR_WISHES_KEY } from '../chart/favourites';
import { ChartState, defaultState } from '../chart/state';
import { SavedChart, SavedCharts, SavedHost, SavedState } from '../component/SavedCharts';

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
    ({ id, title: id, folder: '', visibility: 'everyone', roles: [], owner: 'bob', mine: true, canEdit: true, updatedAt: 0, starred, stars });

const record = (id: string, revision = 1) => ({ id, title: id, folder: '', visibility: 'private', roles: [], owner: 'bob', mine: true,
    canEdit: true, canShare: true, revision, starred: false, stars: null, state: {} });

/** Saved charts as a chart sees them, with the requests made and what was said. */
function harness(over: { source?: string; store?: ReturnType<typeof storage> } = {}) {
    const state: SavedState = {
        user: { authenticated: true, canStar: true, userName: 'bob', source: over.source ?? 'default' },
        charts: [summary('a')], chartsError: null, favourites: [], favouritesProblem: null, starStatus: {}, saved: null
    };
    const sent: Sent[] = [];
    const said = { toasts: [] as string[], lost: [] as string[] };
    let gen = 0;
    const store = over.store ?? storage();
    const host: SavedHost = {
        request: <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
            sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
        }),
        state: () => state,
        update: (fn) => { const p = fn(state); if (p) Object.assign(state, p); },
        generation: () => gen,
        mounted: () => true,
        configName: () => 'default',
        chartState: (_raw, now): ChartState => defaultState(now, 3_600_000),
        toast: (t) => said.toasts.push(t),
        lost: (id, status) => { said.lost.push(`${id}:${status}`); state.saved = null; },
        storage: () => store
    };
    const charts = new SavedCharts(host);
    return { state, sent, said, charts, store, ops: (op: string) => sent.filter((s) => s.op === op), nextChart: () => { gen++; } };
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

    test('a session that may not star is told why', () => {
        const h = harness();
        h.state.user = { authenticated: false, userName: '' };
        h.charts.star('a', true);
        expect(h.said.toasts).toEqual(['Sign in to star charts.']);
        expect(h.sent).toHaveLength(0);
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
    test('asked of the gateway; an older gateway that does not know the request gives init\'s roles', async () => {
        const h = harness();
        const asked = h.charts.shareRoles({ roles: ['Old'] });
        h.ops('charts.shareRoles')[0].resolve({ roles: ['Engineer', 'Lead', 3], problem: '' });
        expect(await asked).toEqual({ roles: ['Engineer', 'Lead'] });
        const why = h.charts.shareRoles(null);
        h.ops('charts.shareRoles')[1].resolve({ roles: [], problem: 'No user source here.' });
        expect(await why).toEqual({ roles: [], problem: 'No user source here.' });
        const older = h.charts.shareRoles({ roles: ['Old'], problem: 'From init.' });
        h.ops('charts.shareRoles')[2].reject(Object.assign(new Error('Unknown request: charts.shareRoles'), { code: 'invalid' }));
        expect(await older).toEqual({ roles: ['Old'], problem: 'From init.' });
        // (Without roles from init, the failure is said where the roles would be.)
        const failed = h.charts.shareRoles(null);
        h.ops('charts.shareRoles')[3].reject(Object.assign(new Error('The gateway is busy.'), { code: 'busy' }));
        expect((await failed).problem).toMatch(/could not be listed: The gateway is busy/);
    });
});
