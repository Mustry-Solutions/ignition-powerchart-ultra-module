import { Address, AddressHost, AddressProps } from '../component/Address';
import { ChartState, defaultState, PenState } from '../chart/state';
import { encodeState, stateOf, withStateInHash } from '../chart/urlState';

const T0 = Date.UTC(2026, 10, 30, 12);
const BASE = '/data/perspective/client/demo';

const pen: PenState = { id: 'p1', kind: 'tag', path: '[default]Line1/Flow', color: '#2a78d6', visible: true, axis: 'auto', line: 'linear' };
const withPen = (c: ChartState): ChartState => ({ ...c, pens: [pen] });

/** A chart on a page of a project, with the address bar, the history and what the address asked of the chart. */
function harness(over: Partial<AddressProps> = {}, page: object = {}) {
    const props: AddressProps = { chartId: '', chartUrl: '/trends/{chartId}', newChartUrl: '/trends', urlState: true, urlKey: 'pcu',
        display: 'full', readOnly: false, ...over };
    const loc = { pathname: `${BASE}/trends`, search: '', hash: '', origin: 'http://gw' };
    const entries: string[] = [];
    const go = (url: string) => {
        const [path, hash] = url.split('#');
        loc.pathname = path;
        loc.hash = hash === undefined ? '' : `#${hash}`;
    };
    const shown: { chart: ChartState; saved: { id: string; state: ChartState } | null } = { chart: defaultState(T0), saved: null };
    const asked: string[] = [];
    let ready = true;
    const host: AddressHost = {
        props: () => props,
        pageScope: () => page,
        isDesigner: () => false,
        mounted: () => true,
        ready: () => ready,
        shown: () => shown,
        blank: () => defaultState(Date.now()),
        location: () => loc,
        history: () => ({
            state: null,
            pushState: (_s: unknown, _t: string, url?: string | URL | null) => { entries.push(`push ${url}`); go(String(url)); },
            replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { entries.push(`replace ${url}`); go(String(url)); }
        }),
        openChart: (id, state) => asked.push(`open ${id}${state ? ' with state' : ''}`),
        // (As the chart does: a new chart with the address left as it is has no saved chart's route.)
        newChart: () => { asked.push('new'); address.routeId = null; },
        backTo: () => asked.push('back to state'),
        linked: () => asked.push('linked'),
        notice: (text) => asked.push(`notice ${text}`),
        redraw: () => asked.push('redraw')
    };
    const address = new Address(host);
    address.claim();
    return { address, props, loc, entries, shown, asked, setReady: (r: boolean) => { ready = r; } };
}

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('lining up for the address', () => {
    test('the first chart with a key keeps it; the second stays out of the URL until the first leaves', () => {
        const page = {};
        const a = harness({}, page);
        const b = harness({}, page);
        expect(a.address.urlOn()).toBe(true);
        expect(b.address.urlOn()).toBe(false);
        expect(b.address.urlShared()).toBe(true);
        // (Neither may own the path then: the saved chart's page would open with another chart's state.)
        expect(b.address.ownsPath()).toBe(false);
        a.address.release();
        expect(b.address.urlOn()).toBe(true);
        expect(b.asked).toContain('redraw');
        b.address.release();
    });

    test('only a full chart on its own saved-chart route owns the path', () => {
        const full = harness();
        expect(full.address.ownsPath()).toBe(true);
        full.address.release();
        for (const over of [{ display: 'clean' }, { readOnly: true }, { chartUrl: '' }]) {
            const h = harness(over);
            expect(h.address.ownsPath()).toBe(false);
            h.address.release();
        }
    });
});

describe('reading the address', () => {
    test('the saved chart of a page address, null for the new-chart page, undefined elsewhere', () => {
        const h = harness();
        expect(h.address.chartIdOfPath(`${BASE}/trends/abc%20d`)).toBe('abc d');
        expect(h.address.chartIdOfPath(`${BASE}/trends`)).toBeNull();
        expect(h.address.chartIdOfPath('/somewhere/else')).toBeUndefined();
        expect(h.address.chartPath('a/b')).toBe(`${BASE}/trends/a%2Fb`);
        expect(h.address.chartPath(null)).toBe(`${BASE}/trends`);
        h.address.release();
    });

    test('a chartId the address no longer shows (after New or Delete) is stale; the path\'s own id counts', () => {
        const h = harness({ chartId: 'old' });
        // The new-chart page with the old parameter: none.
        expect(h.address.requestedChartId()).toBe('');
        h.loc.pathname = `${BASE}/trends/fresh`;
        expect(h.address.requestedChartId()).toBe('fresh');
        h.address.release();
        // A chart that does not own the path honours its own chartId.
        const tile = harness({ chartId: 'old', display: 'clean' });
        expect(tile.address.requestedChartId()).toBe('old');
        tile.address.release();
    });
});

describe('writing the address', () => {
    test('a changed chart goes into the fragment under its key, quick changes at most every 400 ms', () => {
        const h = harness();
        h.shown.chart = withPen(defaultState(T0));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(encodeState(h.shown.chart));
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        h.address.scheduleUrl();
        h.address.scheduleUrl();
        jest.advanceTimersByTime(399);
        expect(stateOf(h.loc.hash, 'pcu')).not.toBe(encodeState(h.shown.chart));
        jest.advanceTimersByTime(1);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(encodeState(h.shown.chart));
        // (Written, so the hash change it makes is not taken for a pasted link.)
        h.address.onHashChange();
        expect(h.asked).toEqual([]);
        h.address.release();
    });

    test('a change waiting when the page is left goes to the address at once', () => {
        const h = harness();
        h.shown.chart = withPen(defaultState(T0));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        h.address.scheduleUrl();
        h.address.flushUrl();
        expect(stateOf(h.loc.hash, 'pcu')).toBe(encodeState(h.shown.chart));
        h.address.release();
    });

    test('the saved chart\'s page: pushed for Open, the chart\'s own fragment entry dropped, others kept', () => {
        const h = harness();
        h.loc.hash = withStateInHash(withStateInHash('', 'mine', 'pcu'), 'theirs', 'other');
        h.address.navigate('c1', true);
        expect(h.entries).toEqual([`push ${BASE}/trends/c1${withStateInHash('', 'theirs', 'other')}`]);
        expect(h.address.routeId).toBe('c1');
        h.address.release();
    });

    test('after a refused link the default chart is not written until it is changed; the link goes from the address', () => {
        const h = harness();
        h.loc.hash = withStateInHash('', 'denied', 'pcu');
        const shown = withPen(defaultState(T0));
        h.shown.chart = shown;
        h.address.refused(shown, true);
        expect(stateOf(h.loc.hash, 'pcu')).toBeUndefined();
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(stateOf(h.loc.hash, 'pcu')).toBeUndefined();
        h.shown.chart = { ...shown, band: false };
        h.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(encodeState(h.shown.chart));
        h.address.release();
    });

    test('the link to a saved chart unchanged is its page; changed, its page with the view in the fragment', () => {
        const h = harness();
        const state = withPen(defaultState(T0));
        h.shown.chart = state;
        h.shown.saved = { id: 'c1', state };
        expect(h.address.link()).toBe(`http://gw${BASE}/trends/c1`);
        h.shown.chart = { ...state, band: false };
        expect(stateOf(new URL(h.address.link()).hash, 'pcu')).toBe(encodeState(h.shown.chart));
        h.address.release();
    });

    test('a link carries only this chart\'s entry of the page\'s fragment, never another chart\'s', () => {
        const page = {};
        const first = harness({ urlKey: 'line2' }, page);
        first.loc.hash = '#pcu=1.other&top';
        first.shown.chart = withPen(defaultState(T0));
        expect(first.address.link()).toBe(`http://gw${BASE}/trends#line2=${encodeState(first.shown.chart)}`);
        // A chart behind another with its key (out of the URL): no entry at all, not the other chart's.
        const keeper = harness({}, page);
        const behind = harness({}, page);
        behind.loc.hash = '#pcu=1.other';
        behind.shown.chart = withPen(defaultState(T0));
        expect(behind.address.urlShared()).toBe(true);
        expect(behind.address.link()).toBe(`http://gw${BASE}/trends`);
        for (const h of [first, keeper, behind]) h.address.release();
    });
});

describe('an unsaved chart without pens', () => {
    test('left as the view opened it, the address and its link keep no state', () => {
        const h = harness();
        h.shown.chart = defaultState(T0);
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(stateOf(h.loc.hash, 'pcu')).toBeUndefined();
        expect(h.address.link()).toBe(`http://gw${BASE}/trends`);
        h.address.release();
    });

    test('with a chart note, or a range picked, after its last pen went: the address and Copy link both carry it', () => {
        const h = harness();
        h.shown.chart = withPen(defaultState(T0));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        // A chart note, then the last pen removed.
        h.shown.chart = { ...defaultState(T0), notes: [{ id: 'n1', t: T0 - 3_600_000, text: 'Valve opened' }] };
        h.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(encodeState(h.shown.chart));
        expect(stateOf(new URL(h.address.link()).hash, 'pcu')).toBe(encodeState(h.shown.chart));
        // A fixed range picked, no pens and no notes.
        h.shown.chart = { ...defaultState(T0), start: T0 - 7_200_000, end: T0 - 3_600_000, live: false };
        h.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(encodeState(h.shown.chart));
        expect(stateOf(new URL(h.address.link()).hash, 'pcu')).toBe(encodeState(h.shown.chart));
        h.address.release();
    });
});

describe('the address changed', () => {
    test('Back to a saved chart\'s page opens it again; to the new-chart page with a state, that state', () => {
        const h = harness();
        h.loc.pathname = `${BASE}/trends/c2`;
        h.address.onPopState();
        expect(h.asked).toEqual(['open c2']);
        h.loc.pathname = `${BASE}/trends`;
        h.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0))), 'pcu');
        h.address.onPopState();
        expect(h.asked).toEqual(['open c2', 'new', 'back to state']);
        expect(h.address.fromLink).toBe(true);
        // The same address again: nothing to do.
        h.address.onPopState();
        expect(h.asked).toHaveLength(3);
        h.address.release();
    });

    test('a pasted link applies its state; on a saved chart\'s page only once its access is checked again', () => {
        const h = harness();
        h.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0))), 'pcu');
        h.address.onHashChange();
        expect(h.asked).toEqual(['linked']);
        h.address.routeId = 'c1';
        h.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0, 3_600_000))), 'pcu');
        h.address.onHashChange();
        expect(h.asked).toEqual(['linked', 'open c1 with state']);
        h.loc.hash = withStateInHash('', 'not a state', 'pcu');
        h.address.onHashChange();
        expect(h.asked[2]).toBe('notice The chart in this link could not be read.');
        h.address.release();
    });

    test('nothing is done before the chart has started', () => {
        const h = harness();
        h.setReady(false);
        h.loc.pathname = `${BASE}/trends/c2`;
        h.address.onPopState();
        h.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0))), 'pcu');
        h.address.onHashChange();
        expect(h.asked).toEqual([]);
        h.address.release();
    });
});
