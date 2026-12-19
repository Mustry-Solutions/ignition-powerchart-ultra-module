import { editorOn } from '../chart/editor';
import { Address, AddressHost, AddressProps, SIGN_IN_KEEP_MS } from '../component/Address';
import { ChartState, defaultState, PenState } from '../chart/state';
import { decodeEntry, encodeEntry, encodeState, stateOf, withStateInHash } from '../chart/urlState';

const T0 = Date.UTC(2026, 10, 30, 12);
const BASE = '/data/perspective/client/demo';

const pen: PenState = { id: 'p1', kind: 'tag', path: '[default]Line1/Flow', color: '#2a78d6', visible: true, axis: 'auto', line: 'linear' };
const withPen = (c: ChartState): ChartState => ({ ...c, pens: [pen] });

/** An unsaved chart's entry as the chart writes it (marked so). */
const entryOf = (c: ChartState) => encodeEntry(c, null, true);

/** The saved chart a chart is asked for without a new link, '' for none. */
const asked = (h: { address: Address }) => h.address.askedId() ?? '';

/** A chart on a page of a project, with the address bar, the history and what the address asked of the chart. */
function harness(over: Partial<AddressProps> = {}, page: object = {}, store = new Map<string, string>(), designer = false) {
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
    // (A browser that refuses address writes: WebKit after too many, an address past its longest.)
    let refuse = false;
    const write = (kind: string, url?: string | URL | null) => {
        if (refuse) throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError');
        entries.push(`${kind} ${url}`);
        go(String(url));
    };
    const pages: { viewPath?: string; match(path: string): unknown }[] = [{ match: () => ({}) }];
    const host: AddressHost = {
        pages: () => pages,
        props: () => props,
        pageScope: () => page,
        isDesigner: () => designer,
        mounted: () => true,
        ready: () => ready,
        shown: () => shown,
        blank: () => defaultState(Date.now()),
        location: () => loc,
        history: () => ({
            state: null,
            pushState: (_s: unknown, _t: string, url?: string | URL | null) => write('push', url),
            replaceState: (_s: unknown, _t: string, url?: string | URL | null) => write('replace', url)
        }),
        // (What the chart's one transition is asked for: the chart itself is not here.)
        go: (to, from) => asked.push(to.kind === 'saved' ? `open ${to.id}${to.state ? ' with state' : ''}`
            : to.kind === 'linked' ? (from === 'history' ? 'linked from history' : 'linked') : 'new'),
        notice: (text) => asked.push(`notice ${text}`),
        redraw: () => asked.push('redraw'),
        // (The tab's sessionStorage: a page loaded again in the same tab shares it.)
        storage: () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); }, removeItem: (k) => { store.delete(k); },
            key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } })
    };
    const address = new Address(host);
    address.claim();
    return { address, props, loc, entries, shown, asked, store, pages, setReady: (r: boolean) => { ready = r; }, setRefuse: (r: boolean) => { refuse = r; } };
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

describe('Perspective page guard', () => {
    test.each(['missing', 'malformed'])('%s destination keeps the current path and a usable saved chart entry', mode => {
        const h = harness({ chartUrl: mode === 'malformed' ? '/%/{chartId}' : '/trends/{chartId}' });
        h.pages[0].match = path => decodeURIComponent(path) === '/' && {};
        h.loc.pathname = BASE + '/';
        h.shown.saved = { id: 'A', state: h.shown.chart };
        h.address.navigate('A', true);
        h.address.scheduleUrl();
        h.address.flushUrl();
        const entry = withStateInHash('', encodeEntry(null, 'A'), 'pcu');
        expect(h.entries).toEqual(['replace ' + BASE + '/' + entry]);
        expect(h.address.ownsPath()).toBe(true);
        expect(h.address.savedLink('A')).toBe('http://gw' + BASE + '/' + entry);
        h.shown.chart = withPen(h.shown.chart);
        const link = new URL(h.address.link()!);
        expect(link.pathname).toBe(BASE + '/');
        expect(h.asked).toEqual([expect.stringContaining('No matching chart page'), expect.stringContaining('No matching chart page')]);
        h.address.navigate(null, false);
        expect(h.loc.pathname).toBe(BASE + '/');

        const back = harness(h.props);
        back.pages[0] = h.pages[0];
        back.loc.pathname = link.pathname;
        back.loc.hash = link.hash;
        expect(back.address.atStart(T0).to).toMatchObject({ kind: 'saved', id: 'A', state: { pens: [pen] } });
        back.loc.hash = withStateInHash('', encodeEntry(null, 'B'), 'pcu');
        back.address.onPopState();
        back.loc.hash = entry;
        back.address.onHashChange();
        expect(back.asked).toEqual(['open B', 'open A']);
        back.address.release();
        h.address.release();
    });

    test('a missing page without URL state leaves both Copy actions without a link', () => {
        const h = harness({ urlState: false });
        h.pages[0].match = () => false;
        h.shown.saved = { id: 'A', state: h.shown.chart };
        h.address.navigate('A', true);
        expect(h.entries).toEqual([]);
        expect(h.address.link()).toBeNull();
        expect(h.address.savedLink('A')).toBeNull();
        h.loc.pathname = BASE + '/trends/A';
        expect(h.address.atStart(T0).to).toEqual({ kind: 'saved', id: 'A', state: null });
        h.address.release();
    });

    test('a query in a chart or new-chart address is left out when matching the page', () => {
        const off = harness({ urlState: false, chartUrl: '/charts/{chartId}/view?mode=detail' });
        off.pages[0].match = path => path === '/charts/A/view' && {};
        off.shown.saved = { id: 'A', state: off.shown.chart };
        expect(off.address.savedLink('A')).toBe('http://gw' + BASE + '/charts/A/view?mode=detail');
        off.address.release();

        const h = harness({ newChartUrl: '/trends?area=1' });
        h.pages[0].match = path => (path === '/trends' || path === '/trends/A') && {};
        h.address.navigate('A', true);
        h.address.navigate(null, false);
        expect(h.entries).toEqual(['push ' + BASE + '/trends/A', 'replace ' + BASE + '/trends?area=1']);
        h.address.release();
    });

    test('relative and escaped addresses are matched as the browser and Perspective resolve them', () => {
        const rel = harness({ urlState: false, chartUrl: './trends/{chartId}' });
        rel.pages[0].match = path => path === '/trends/A' && {};
        rel.shown.saved = { id: 'A', state: rel.shown.chart };
        expect(rel.address.savedLink('A')).not.toBeNull();
        rel.address.release();

        const esc = harness({ urlState: false, chartUrl: '/My%20Plots/{chartId}' });
        esc.pages[0].match = path => path === '/My Plots/A' && {};
        esc.shown.saved = { id: 'A', state: esc.shown.chart };
        expect(esc.address.savedLink('A')).toBe('http://gw' + BASE + '/My%20Plots/A');
        esc.address.release();

        const h = harness({ newChartUrl: './trends' });
        h.pages[0].match = path => (path === '/trends' || path === '/trends/A') && {};
        h.address.navigate('A', true);
        h.address.navigate(null, false);
        expect(h.entries).toHaveLength(2);
        expect(h.loc.pathname).not.toContain('/trends/A');
        h.address.release();
    });

    test('an address in another project whose name starts with this one is left as main has it', () => {
        const other = harness({ urlState: false, chartUrl: '../demo_history/trends/{chartId}' });
        other.pages[0].match = () => false;
        other.shown.saved = { id: 'A', state: other.shown.chart };
        expect(other.address.savedLink('A')).not.toBeNull();
        other.address.release();

        const h = harness({ newChartUrl: '../demo_history/trends' });
        h.pages[0].match = path => path === '/trends/A' && {};
        h.address.navigate('A', true);
        h.address.navigate(null, false);
        expect(h.entries).toHaveLength(2);
        h.address.release();
    });

    test('a later match still counts after a matcher throws', () => {
        const h = harness();
        h.pages[0].match = () => { throw new URIError('URI malformed'); };
        h.pages.push({ match: path => path === '/trends/a%2Fb' && {} });
        h.address.navigate('a/b', true);
        expect(h.entries).toEqual(['push ' + BASE + '/trends/a%2Fb']);
        expect(h.address.savedLink('a/b')).toBe('http://gw' + BASE + '/trends/a%2Fb');
        h.address.navigate(null, false);
        expect(h.entries).toHaveLength(1);
        h.address.release();
    });

    // The same cases run against main. Only the match result is relevant, including an empty object.
    test.each([
        ['separate Trends view', '/trends', { chartId: 'B' }, 'owner'],
        ['separate view, URL state off', '/area1/plots', { area: 'area1', chartId: 'B' }, 'off'],
        ['separate view, duplicate key', '/area1/plots', { area: 'area1', chartId: 'B' }, 'duplicate'],
        ['contextual custom parameter', '/area1/plots', { area: 'area1', saved: 'B' }, 'owner'],
        ['custom parameter', '/plots', { saved: 'B' }, 'owner'],
        ['generic page', '/trends', { section: 'trends', item: 'B' }, 'owner'],
        ['literal page', '/trends', {}, 'owner'],
        ['second chart with its own key', '/trends', { chartId: 'B' }, 'side'],
        ['read-only chart', '/trends', { chartId: 'B' }, 'readOnly']
    ] as const)('main parity for %s', (name, route, params, mode) => {
        const scope = {};
        const first = mode === 'side' || mode === 'duplicate' ? harness({}, scope) : null;
        const key = mode === 'side' ? 'side' : 'pcu';
        const h = harness({ chartUrl: route + '/{chartId}', newChartUrl: route, urlKey: key,
            urlState: mode !== 'off', readOnly: mode === 'readOnly' }, scope);
        const { address, loc, shown } = h;
        h.pages[0] = { viewPath: 'Overview', match: path => path === '/overview' && {} };
        h.pages.push({ viewPath: name === 'generic page' ? 'Other' : 'Trends',
            match: path => path === route ? {} : path === route + '/B' && params });
        const owner = mode === 'owner' || mode === 'off';
        const fragment = mode !== 'duplicate' && mode !== 'off';
        const inEntry = fragment && !owner;
        const landing = BASE + '/overview';
        const destination = BASE + route + '/B';
        loc.pathname = landing;
        shown.saved = { id: 'B', state: shown.chart };
        address.navigate('B', true);
        expect(h.entries).toEqual(owner ? ['push ' + destination] : []);
        const link = 'http://gw' + (inEntry ? landing : destination);
        const asSaved = link + (inEntry ? withStateInHash('', encodeEntry(null, 'B'), key) : '');
        expect(address.link()).toBe(asSaved);
        expect(address.savedLink('B')).toBe(asSaved);
        shown.chart = withPen(shown.chart);
        address.scheduleUrl();
        address.flushUrl();
        const hash = fragment ? withStateInHash('', encodeEntry(shown.chart, inEntry ? 'B' : null), key) : '';
        expect(loc.pathname + loc.hash).toBe((owner ? destination : landing) + hash);
        expect(address.link()).toBe(link + hash);
        expect(address.savedLink('B')).toBe(asSaved);
        const scope2 = {};
        const other = mode === 'side' ? harness({}, scope2) : null;
        const recipient = harness(inEntry ? h.props : { chartUrl: h.props.chartUrl }, scope2);
        recipient.pages.splice(0, 1, ...h.pages);
        const copied = new URL(address.link()!);
        recipient.loc.pathname = copied.pathname;
        recipient.loc.hash = copied.hash;
        expect(recipient.address.atStart(T0).to).toMatchObject({ kind: 'saved', id: 'B', state: fragment ? { pens: [pen] } : null });
        recipient.address.release();
        other?.address.release();
        address.navigate(null, true);
        expect(loc.pathname).toBe(owner ? BASE + route : landing);
        address.release();
        first?.address.release();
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
        expect(asked(h)).toBe('');
        h.loc.pathname = `${BASE}/trends/fresh`;
        expect(asked(h)).toBe('fresh');
        h.address.release();
        // A chart that does not own the path honours its own chartId.
        const tile = harness({ chartId: 'old', display: 'clean' });
        expect(asked(tile)).toBe('old');
        tile.address.release();
    });

    test('a chartId binding that comes after the chart started: the path on the chart\'s route names the chart already', () => {
        const h = harness({ chartId: '' });
        h.loc.pathname = `${BASE}/trends/abc`;
        h.loc.hash = withStateInHash('', encodeEntry(withPen(defaultState(T0)), null), 'pcu');
        // The link's chart and its state, as the chart starts with the binding still empty.
        expect(asked(h)).toBe('abc');
        const start = h.address.atStart(T0).to;
        expect(start.kind === 'saved' && start.id).toBe('abc');
        expect(start.kind === 'saved' && start.state?.pens).toHaveLength(1);
        // The binding comes: the same chart, nothing to open again.
        h.props.chartId = 'abc';
        expect(asked(h)).toBe('abc');
        // The new-chart page and any other page of the project name none.
        h.props.chartId = '';
        h.loc.pathname = `${BASE}/trends`;
        expect(asked(h)).toBe('');
        h.loc.pathname = `${BASE}/overview`;
        expect(asked(h)).toBe('');
        h.address.release();
    });
});

describe('writing the address', () => {
    test('a write the browser refuses leaves the address as it is; the chart goes on, and the next change is written', () => {
        const h = harness();
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        h.setRefuse(true);
        h.shown.chart = withPen(defaultState(T0));
        expect(() => { h.address.scheduleUrl(); jest.advanceTimersByTime(0); }).not.toThrow();
        expect(h.loc.hash).toBe('');
        // Opening a saved chart: its path is refused too, and nothing is thrown at the chart.
        expect(() => h.address.navigate('abc', true)).not.toThrow();
        expect(h.loc.pathname).toBe(`${BASE}/trends`);
        expect(warn).toHaveBeenCalled();
        h.setRefuse(false);
        h.address.navigate('abc', true);
        expect(h.loc.pathname).toBe(`${BASE}/trends/abc`);
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(1_000);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(entryOf(h.shown.chart));
        warn.mockRestore();
        h.address.release();
    });

    test('a changed chart goes into the fragment under its key, quick changes at most every 400 ms', () => {
        const h = harness();
        h.shown.chart = withPen(defaultState(T0));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(entryOf(h.shown.chart));
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        h.address.scheduleUrl();
        h.address.scheduleUrl();
        jest.advanceTimersByTime(399);
        expect(stateOf(h.loc.hash, 'pcu')).not.toBe(entryOf(h.shown.chart));
        jest.advanceTimersByTime(1);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(entryOf(h.shown.chart));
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
        expect(stateOf(h.loc.hash, 'pcu')).toBe(entryOf(h.shown.chart));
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
        expect(stateOf(h.loc.hash, 'pcu')).toBe(entryOf(h.shown.chart));
        h.address.release();
    });

    test('the link to a saved chart unchanged is its page; changed, its page with the view in the fragment', () => {
        const h = harness();
        const state = withPen(defaultState(T0));
        h.shown.chart = state;
        h.shown.saved = { id: 'c1', state };
        expect(h.address.link()).toBe(`http://gw${BASE}/trends/c1`);
        h.shown.chart = { ...state, band: false };
        expect(stateOf(new URL(h.address.link()!).hash, 'pcu')).toBe(encodeState(h.shown.chart));
        h.address.release();
    });

    test('a link carries only this chart\'s entry of the page\'s fragment, never another chart\'s', () => {
        const page = {};
        const first = harness({ urlKey: 'line2' }, page);
        first.loc.hash = '#pcu=1.other&top';
        first.shown.chart = withPen(defaultState(T0));
        expect(first.address.link()).toBe(`http://gw${BASE}/trends#line2=${entryOf(first.shown.chart)}`);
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
        expect(stateOf(h.loc.hash, 'pcu')).toBe(entryOf(h.shown.chart));
        expect(stateOf(new URL(h.address.link()!).hash, 'pcu')).toBe(entryOf(h.shown.chart));
        // A fixed range picked, no pens and no notes.
        h.shown.chart = { ...defaultState(T0), start: T0 - 7_200_000, end: T0 - 3_600_000, live: false };
        h.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        expect(stateOf(h.loc.hash, 'pcu')).toBe(entryOf(h.shown.chart));
        expect(stateOf(new URL(h.address.link()!).hash, 'pcu')).toBe(entryOf(h.shown.chart));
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
        // (As a link opens: the chart cuts it to the limits of the configuration now.)
        expect(h.asked).toEqual(['open c2', 'linked from history']);
        expect(h.address.routeId).toBeNull();
        // The same address again: nothing to do.
        h.address.onPopState();
        expect(h.asked).toHaveLength(2);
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

    test('a write still waiting when Back comes never lands on the entry gone back to', () => {
        const h = harness();
        h.loc.pathname = `${BASE}/trends/c1`;
        h.shown.chart = withPen(defaultState(T0));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        h.address.scheduleUrl();
        // Back to the new-chart page with its own state, before the 400 ms are up.
        const back = withStateInHash('', encodeState(withPen(defaultState(T0, 7_200_000))), 'pcu');
        h.loc.pathname = `${BASE}/trends`;
        h.loc.hash = back;
        h.address.onPopState();
        const writes = h.entries.length;
        jest.advanceTimersByTime(1_000);
        expect(h.entries).toHaveLength(writes);
        expect(h.loc.hash).toBe(back);
        expect(h.asked).toEqual(['linked from history']);
        h.address.release();
    });

    test('Back to the entry it last wrote, while a newer write still waited, still takes that entry\'s chart', () => {
        const h = harness();
        const first = withPen(defaultState(T0));
        h.shown.chart = first;
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        const written = h.loc.hash;
        // The chart changes (cut to a lower limit, say) and its write waits; Back to that same address.
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        jest.advanceTimersByTime(50);
        h.address.scheduleUrl();
        h.loc.hash = written;
        h.address.onPopState();
        expect(h.asked).toEqual(['linked from history']);
        h.address.release();
    });

    test('Back while the chart starts is taken up once it has started', () => {
        const h = harness();
        h.setReady(false);
        h.loc.pathname = `${BASE}/trends`;
        h.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0))), 'pcu');
        h.address.onPopState();
        expect(h.asked).toEqual([]);
        h.setReady(true);
        h.address.started();
        expect(h.asked).toEqual(['linked from history']);
        // (Taken up once.)
        h.address.started();
        expect(h.asked).toHaveLength(1);
        h.address.release();
    });

    test('a link that cannot be read, pasted into the tab (popstate, then hashchange as browsers send them), keeps the chart and says so once', () => {
        for (const path of ['/trends', '/trends/c1']) {
            const h = harness();
            h.loc.pathname = `${BASE}${path}`;
            if (path !== '/trends') h.address.routeId = 'c1';
            h.loc.hash = withStateInHash('', 'not a state', 'pcu');
            h.address.onPopState();
            h.address.onHashChange();
            expect(h.asked).toEqual(['notice The chart in this link could not be read.']);
            h.address.release();
        }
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

describe('two editable charts on one saved chart\'s page, each with its own key', () => {
    /** The page /trends/primary: the first chart owns the path, the second keeps only its entry under "side". */
    function page() {
        const scope = {};
        const primary = harness({}, scope);
        const secondary = harness({ urlKey: 'side' }, scope);
        for (const h of [primary, secondary]) h.loc.pathname = `${BASE}/trends/primary`;
        const saved = withPen(defaultState(T0));
        primary.shown.chart = saved;
        primary.shown.saved = { id: 'primary', state: saved };
        return { primary, secondary, release: () => [primary, secondary].forEach((h) => h.address.release()) };
    }

    test('the second chart\'s link keeps the page\'s path and carries its saved chart in its own entry', () => {
        const { primary, secondary, release } = page();
        expect(primary.address.ownsPath()).toBe(true);
        expect(secondary.address.ownsPath()).toBe(false);
        const theirs = withPen(defaultState(T0, 3_600_000));
        secondary.shown.chart = theirs;
        secondary.shown.saved = { id: 'secondary', state: theirs };
        const link = new URL(secondary.address.link()!);
        expect(link.pathname).toBe(`${BASE}/trends/primary`);
        const entry = decodeEntry(stateOf(link.hash, 'side')!, T0);
        expect(entry).toEqual({ ok: true, entry: { chartId: 'secondary', state: null, unsaved: false } });
        // Changed since it was saved: the state on top of its id.
        secondary.shown.chart = { ...theirs, band: false };
        const changed = decodeEntry(stateOf(new URL(secondary.address.link()!).hash, 'side')!, T0);
        expect(changed.ok && changed.entry.chartId).toBe('secondary');
        expect(changed.ok && changed.entry.state?.band).toBe(false);
        // The address keeps it the same way; the path stays the first chart's.
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(secondary.loc.pathname).toBe(`${BASE}/trends/primary`);
        expect(stateOf(secondary.loc.hash, 'side')).toBe(encodeEntry({ ...theirs, band: false }, 'secondary'));
        // The first chart's link is its page, as before.
        expect(primary.address.link()).toBe(`http://gw${BASE}/trends/primary`);
        release();
    });

    test('the link opened: the first chart opens the path\'s chart, the second the one its entry names, both checked by the gateway', () => {
        const { primary, secondary, release } = page();
        // (Its own chartId without a link's entry.)
        secondary.props.chartId = 'tile';
        expect(asked(secondary)).toBe('tile');
        const hash = withStateInHash('', encodeEntry(null, 'secondary'), 'side');
        for (const h of [primary, secondary]) h.loc.hash = hash;
        expect(primary.address.atStart(T0)).toEqual({ to: { kind: 'saved', id: 'primary', state: null }, refused: null });
        expect(secondary.address.atStart(T0)).toEqual({ to: { kind: 'saved', id: 'secondary', state: null }, refused: null });
        // (The path names the first chart's saved chart, also before its chartId binding came.)
        expect(asked(primary)).toBe('primary');
        primary.props.chartId = 'primary';
        expect(asked(primary)).toBe('primary');
        expect(asked(secondary)).toBe('secondary');
        secondary.props.chartId = '';
        // Pasted into the tab: the saved chart opens through the gateway, as saved or with the state on top.
        secondary.loc.hash = withStateInHash('', encodeEntry(null, 'secondary'), 'side');
        secondary.address.onHashChange();
        secondary.loc.hash = withStateInHash('', encodeEntry(withPen(defaultState(T0)), 'other'), 'side');
        secondary.address.onHashChange();
        expect(secondary.asked).toEqual(['open secondary', 'open other with state']);
        release();
    });

    test('Back past a pasted link takes the second chart back to its own chartId, or to the view\'s chart', () => {
        const { primary, secondary, release } = page();
        secondary.props.chartId = 'tile';
        // A same-page link opens the saved chart its entry names.
        secondary.loc.hash = withStateInHash('', encodeEntry(null, 'pasted'), 'side');
        primary.loc.hash = secondary.loc.hash;
        secondary.address.onPopState();
        secondary.address.onHashChange();
        expect(secondary.asked).toEqual(['open pasted']);
        // Back removes that entry: the chart the page asks for without it, its access checked again.
        secondary.loc.hash = '';
        primary.loc.hash = '';
        secondary.address.onPopState();
        secondary.address.onHashChange();
        expect(secondary.asked).toEqual(['open pasted', 'open tile']);
        // (Once: the address and the chart agree again.)
        secondary.address.onHashChange();
        expect(secondary.asked).toHaveLength(2);
        // The first chart's own Back is its popstate's, as before: nothing for it here.
        primary.address.onHashChange();
        expect(primary.asked).toEqual([]);
        // With no chartId of its own: the view's chart.
        secondary.props.chartId = '';
        secondary.loc.hash = withStateInHash('', encodeEntry(withPen(defaultState(T0)), null), 'side');
        secondary.address.onHashChange();
        secondary.loc.hash = '';
        secondary.address.onHashChange();
        expect(secondary.asked.slice(2)).toEqual(['linked', 'new']);
        release();
    });

    test('an entry the second chart wrote itself and Back takes away: the chart the page asks for without it', () => {
        const { secondary, release } = page();
        secondary.shown.chart = withPen(defaultState(T0, 3_600_000));
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(stateOf(secondary.loc.hash, 'side')).toBeDefined();
        secondary.loc.hash = '';
        secondary.address.onHashChange();
        expect(secondary.asked).toEqual(['new']);
        // A chart with no entry to lose does nothing.
        secondary.address.onHashChange();
        expect(secondary.asked).toEqual(['new']);
        release();
    });

    test('a saved chart its own chartId asks for: the link carries its id all the same, the address only with a state', () => {
        const { secondary, release } = page();
        const theirs = withPen(defaultState(T0));
        secondary.props.chartId = 'secondary';
        secondary.shown.chart = theirs;
        secondary.shown.saved = { id: 'secondary', state: theirs };
        const link = new URL(secondary.address.link()!);
        expect(link.pathname).toBe(`${BASE}/trends/primary`);
        expect(decodeEntry(stateOf(link.hash, 'side')!, T0)).toEqual({ ok: true, entry: { chartId: 'secondary', state: null, unsaved: false } });
        // The address of that chart as saved keeps no entry; changed, the entry names it beside the state.
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(stateOf(secondary.loc.hash, 'side')).toBeUndefined();
        secondary.shown.chart = { ...theirs, band: false };
        jest.advanceTimersByTime(400);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        expect(stateOf(secondary.loc.hash, 'side')).toBe(encodeEntry({ ...theirs, band: false }, 'secondary'));
        release();
    });

    test('sender and recipient bind other chartIds: the recipient opens the sender\'s saved chart with the state', () => {
        const sender = page();
        const theirs = withPen(defaultState(T0));
        sender.secondary.props.chartId = 'mine';
        sender.secondary.shown.chart = { ...theirs, band: false };
        sender.secondary.shown.saved = { id: 'mine', state: theirs };
        const link = new URL(sender.secondary.address.link()!);
        sender.release();
        // The recipient's chartId binding asks for another chart: the link's entry counts first.
        const recipient = page();
        recipient.secondary.props.chartId = 'yours';
        recipient.secondary.loc.hash = link.hash;
        const { to } = recipient.secondary.address.atStart(T0);
        expect(to.kind === 'saved' && to.id).toBe('mine');
        expect(to.kind === 'saved' && to.state?.band).toBe(false);
        expect(asked(recipient.secondary)).toBe('mine');
        // Pasted into a tab that shows the page already: the same.
        recipient.secondary.loc.hash = link.hash;
        recipient.secondary.address.onHashChange();
        expect(recipient.secondary.asked).toEqual(['open mine with state']);
        recipient.release();
    });

    test('a recipient\'s chartId binding that comes after the linked chart opened: the link\'s chart stays, with its state', () => {
        const sender = page();
        const theirs = withPen(defaultState(T0));
        sender.secondary.props.chartId = 'mine';
        sender.secondary.shown.chart = { ...theirs, band: false };
        sender.secondary.shown.saved = { id: 'mine', state: theirs };
        const link = new URL(sender.secondary.address.link()!);
        sender.release();
        // The recipient's chart starts before its binding came: the link's saved chart opens with the state.
        const { secondary, release } = page();
        secondary.loc.hash = link.hash;
        expect(secondary.address.atStart(T0).to).toMatchObject({ kind: 'saved', id: 'mine' });
        secondary.shown.chart = { ...theirs, band: false };
        secondary.shown.saved = { id: 'mine', state: theirs };
        secondary.address.navigate('mine', false);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        // The binding comes: the address names the chart already, so nothing opens and the state stays.
        secondary.props.chartId = 'yours';
        expect(secondary.address.onChartIdChange()).toBeNull();
        expect(asked(secondary)).toBe('mine');
        // (Also after the user changed it further: the entry still names the link's chart.)
        secondary.shown.chart = { ...theirs, band: true, live: false };
        jest.advanceTimersByTime(400);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        secondary.props.chartId = 'yours again';
        expect(secondary.address.onChartIdChange()).toBeNull();
        // The user opens another chart: the link no longer counts, and the chartId does again.
        secondary.shown.saved = { id: 'other', state: theirs };
        secondary.address.navigate('other', true);
        secondary.props.chartId = 'yours';
        expect(secondary.address.onChartIdChange()).toEqual({ kind: 'saved', id: 'yours', state: null });
        expect(secondary.asked).toEqual([]);
        release();
    });

    test('a link\'s chart counts while its entry is the chart\'s: Back past it, the chartId again', () => {
        const { secondary, release } = page();
        secondary.loc.hash = withStateInHash('', encodeEntry(withPen(defaultState(T0)), 'linked'), 'side');
        expect(secondary.address.atStart(T0).to).toMatchObject({ kind: 'saved', id: 'linked' });
        secondary.props.chartId = 'late';
        expect(secondary.address.onChartIdChange()).toBeNull();
        // Back past the link: the entry is gone, so the chart the page asks for opens.
        const linked = withPen(defaultState(T0));
        secondary.shown.saved = { id: 'linked', state: linked };
        secondary.shown.chart = { ...linked, band: false };
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        secondary.loc.hash = '';
        secondary.address.onHashChange();
        expect(secondary.asked).toEqual(['open late']);
        expect(asked(secondary)).toBe('late');
        release();
    });

    test('an entry the chart wrote for the chart its chartId asks for never holds the next chartId back', () => {
        const { secondary, release } = page();
        const theirs = withPen(defaultState(T0));
        secondary.props.chartId = 'first';
        expect(secondary.address.onChartIdChange()).toEqual({ kind: 'saved', id: 'first', state: null });
        secondary.shown.saved = { id: 'first', state: theirs };
        secondary.shown.chart = { ...theirs, band: false };
        secondary.address.navigate('first', false);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(decodeEntry(stateOf(secondary.loc.hash, 'side')!, T0)).toMatchObject({ ok: true, entry: { chartId: 'first' } });
        // (A selector on the view picks another chart: it opens.)
        secondary.props.chartId = 'second';
        expect(secondary.address.onChartIdChange()).toEqual({ kind: 'saved', id: 'second', state: null });
        // (A chart restarting after a switch of configuration reads its own entry as no link.)
        expect(secondary.address.atStart(T0).to).toEqual({ kind: 'saved', id: 'second', state: null });
        expect(asked(secondary)).toBe('second');
        release();
    });

    test('a chart out of the URL links to its saved chart\'s own page', () => {
        const theirs = withPen(defaultState(T0));
        // Behind another chart with its key: no entry, so the link is its saved chart's own page.
        const scope = {};
        const keeper = harness({}, scope);
        const behind = harness({}, scope);
        behind.shown.chart = theirs;
        behind.shown.saved = { id: 'secondary', state: theirs };
        expect(behind.address.link()).toBe(`http://gw${BASE}/trends/secondary`);
        [keeper, behind].forEach((h) => h.address.release());
    });
});

describe('an unsaved chart\'s link to the second chart (no saved chart in its entry)', () => {
    /** The sender's second chart, unsaved (its chartId asks for one of the sender's, shown before New), and its link. */
    function unsavedLink(): string {
        const sender = page2();
        sender.secondary.props.chartId = 'senders';
        sender.secondary.shown.chart = withPen(defaultState(T0, 3_600_000));
        sender.secondary.shown.saved = null;
        const link = new URL(sender.secondary.address.link()!).hash;
        sender.release();
        return link;
    }

    function page2() {
        const scope = {};
        const primary = harness({}, scope);
        const secondary = harness({ urlKey: 'side' }, scope);
        for (const h of [primary, secondary]) h.loc.pathname = `${BASE}/trends/primary`;
        return { primary, secondary, release: () => [primary, secondary].forEach((h) => h.address.release()) };
    }

    test('it carries the unsaved mark, not the sender\'s chartId', () => {
        const entry = decodeEntry(stateOf(unsavedLink(), 'side')!, T0);
        expect(entry.ok && entry.entry).toMatchObject({ chartId: null, unsaved: true });
    });

    test('a recipient whose chartId names a saved chart they may edit: the link opens as an unsaved chart, never on theirs', () => {
        const link = unsavedLink();
        const { secondary, release } = page2();
        secondary.props.chartId = 'yours';
        secondary.loc.hash = link;
        const { to } = secondary.address.atStart(T0);
        // (Not "open yours with state": Save would write the link's state onto the recipient's saved chart.)
        expect(to.kind).toBe('linked');
        expect(to.kind === 'linked' && to.state.end - to.state.start).toBe(3_600_000);
        expect(secondary.address.routeId).toBeNull();
        expect(secondary.address.askedId()).toBeNull();
        // The chart shows it and writes it back (unsaved, marked): a chartId binding that comes then opens nothing.
        secondary.shown.chart = to.kind === 'linked' ? to.state : defaultState(T0);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        secondary.props.chartId = 'yours too';
        expect(secondary.address.onChartIdChange()).toBeNull();
        // Changed further, still the link's unsaved chart.
        secondary.shown.chart = { ...secondary.shown.chart, band: false };
        jest.advanceTimersByTime(400);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        secondary.props.chartId = 'yours';
        expect(secondary.address.onChartIdChange()).toBeNull();
        // Saved as a new chart: the link no longer counts, and the chartId does again.
        secondary.shown.saved = { id: 'new one', state: secondary.shown.chart };
        secondary.address.navigate('new one', false);
        secondary.props.chartId = 'later';
        expect(secondary.address.onChartIdChange()).toEqual({ kind: 'saved', id: 'later', state: null });
        expect(secondary.asked).toEqual([]);
        release();
    });

    test('a recipient whose chartId names a saved chart they may not read: the link opens all the same, that chart is never asked for', () => {
        const link = unsavedLink();
        // As the page starts, and pasted into a tab that shows the page already (its bound chart refused there).
        const { secondary, release } = page2();
        secondary.props.chartId = 'private to someone else';
        secondary.loc.hash = link;
        expect(secondary.address.atStart(T0).to.kind).toBe('linked');
        const pasted = page2();
        pasted.secondary.props.chartId = 'private to someone else';
        pasted.secondary.loc.hash = link;
        pasted.secondary.address.onHashChange();
        expect(pasted.secondary.asked).toEqual(['linked']);
        expect(pasted.secondary.address.routeId).toBeNull();
        // (A link made before the mark: a second chart's entry without a saved chart is an unsaved chart too.)
        const old = page2();
        old.secondary.props.chartId = 'private to someone else';
        old.secondary.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0))), 'side');
        expect(old.secondary.address.atStart(T0).to.kind).toBe('linked');
        old.secondary.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0, 7_200_000))), 'side');
        old.secondary.address.onHashChange();
        expect(old.secondary.asked).toEqual(['linked']);
        for (const p of [{ release }, pasted, old]) p.release();
    });

    test('a saved chart\'s link still opens that chart with its state, over the recipient\'s chartId', () => {
        const { secondary, release } = page2();
        secondary.props.chartId = 'yours';
        secondary.loc.hash = withStateInHash('', encodeEntry(withPen(defaultState(T0)), 'mine'), 'side');
        const { to } = secondary.address.atStart(T0);
        expect(to.kind === 'saved' && to.id).toBe('mine');
        expect(to.kind === 'saved' && to.state?.pens).toHaveLength(1);
        release();
    });

    test('the chart that owns the path: an unsaved chart\'s entry on a saved chart\'s page is that unsaved chart', () => {
        // (A view without a new-chart page keeps the saved chart's path after New.)
        const h = harness({ newChartUrl: '' });
        h.loc.pathname = `${BASE}/trends/abc`;
        h.loc.hash = withStateInHash('', entryOf(withPen(defaultState(T0))), 'pcu');
        expect(h.address.atStart(T0).to.kind).toBe('linked');
        h.props.chartId = 'abc';
        expect(h.address.onChartIdChange()).toBeNull();
        // Back and Forward to it, and pasted into the tab: the same.
        h.loc.hash = withStateInHash('', entryOf(withPen(defaultState(T0, 3_600_000))), 'pcu');
        h.address.onPopState();
        h.loc.hash = withStateInHash('', entryOf(withPen(defaultState(T0, 7_200_000))), 'pcu');
        h.address.onHashChange();
        expect(h.asked).toEqual(['linked from history', 'linked']);
        expect(h.address.routeId).toBeNull();
        h.address.release();
    });
});

describe('the chart\'s one transition closes the editors of the chart before', () => {
    test('a calculated pen\'s draft, then browser Back to a chart with the same pen id: the draft is not that chart\'s', () => {
        const h = harness();
        // (As the chart counts its generations: each Navigation it is asked for moves it on, newGeneration.)
        let gen = 0;
        const chart = { go: () => { gen++; } };
        h.loc.pathname = `${BASE}/trends/a`;
        h.address.navigate('a', false);
        const draft = { kind: 'calc', editId: 'c1', gen };
        expect(editorOn(draft, gen)).toBe(true);
        // Back to chart b, which has a pen c1 too.
        h.loc.pathname = `${BASE}/trends/b`;
        h.address.onPopState();
        expect(h.asked).toEqual(['open b']);
        chart.go();
        // The editor is closed, and its submit refused.
        expect(editorOn(draft, gen)).toBe(false);
        // An editor opened on b is b's.
        const onB = { kind: 'calc', editId: 'c1', gen };
        expect(editorOn(onB, gen)).toBe(true);
        expect(editorOn(null, gen)).toBe(false);
        h.address.release();
    });
});

describe('the entry a chart starts with', () => {
    test('a link\'s entry is read; the one the chart wrote itself (it starts again after a switch of configuration) is not', () => {
        const h = harness();
        h.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0))), 'pcu');
        expect(h.address.atStart(T0).to.kind).toBe('linked');
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(h.address.atStart(T0).to.kind).toBe('view');
        h.address.release();
    });
});

describe('an unsaved chart and a sign-in', () => {
    // (Perspective's sign-in loads the page again on its path, without the fragment: 8.3.6, measured.)
    const built = withPen(defaultState(T0));

    /** The page as an anonymous session leaves it to sign in, then the same page in the same tab signed in. */
    function signIn(anonymous: boolean, after = 60_000, store = new Map<string, string>()) {
        const before = harness({}, {}, store);
        before.loc.hash = `#pcu=${entryOf(built)}`;
        before.address.keepForSignIn(anonymous, T0);
        before.address.release();
        const back = harness({}, {}, store);
        return { back, store, at: T0 + after };
    }

    test('comes back as the address\'s entry once signed in, and opens as the unsaved chart it was', () => {
        const { back, store, at } = signIn(true);
        back.address.takeKeptEntry(true, at);
        expect(stateOf(back.loc.hash, 'pcu')).toBe(entryOf(built));
        expect(store.size).toBe(0);
        const { to } = back.address.atStart(at);
        expect(to.kind).toBe('linked');
        expect(to.kind === 'linked' && to.state.pens.map((p) => p.path)).toEqual([pen.path]);
        back.address.release();
    });

    test('a signed-in session keeps nothing, so a sign-out or another user never gets its chart', () => {
        const { back, store, at } = signIn(false);
        expect(store.size).toBe(0);
        back.address.takeKeptEntry(true, at);
        expect(back.loc.hash).toBe('');
        back.address.release();
    });

    test('is taken once, at the first start, and only by a signed-in session within the time it waits', () => {
        // Still anonymous (the sign-in was cancelled, or the page reloaded): dropped, not kept for later.
        const anon = signIn(true);
        anon.back.address.takeKeptEntry(false, anon.at);
        expect(anon.back.loc.hash).toBe('');
        expect(anon.store.size).toBe(0);
        anon.back.address.release();
        // Too late.
        const late = signIn(true, SIGN_IN_KEEP_MS + 1);
        late.back.address.takeKeptEntry(true, late.at);
        expect(late.back.loc.hash).toBe('');
        late.back.address.release();
    });

    test('never replaces an entry the address has of the chart, nor reaches a chart of another key or page', () => {
        const own = signIn(true);
        const link = entryOf(defaultState(T0));
        own.back.loc.hash = `#pcu=${link}`;
        own.back.address.takeKeptEntry(true, own.at);
        expect(stateOf(own.back.loc.hash, 'pcu')).toBe(link);
        expect(own.store.size).toBe(0);
        own.back.address.release();
        const other = signIn(true);
        const second = harness({ urlKey: 'second' }, {}, other.store);
        second.address.takeKeptEntry(true, other.at);
        expect(second.loc.hash).toBe('');
        second.address.release();
        other.back.loc.pathname = `${BASE}/overview`;
        other.back.address.takeKeptEntry(true, other.at);
        expect(other.back.loc.hash).toBe('');
        other.back.address.release();
    });

    test('an entry this version cannot read is dropped without a word: the user opened no link', () => {
        // (A module downgraded within the wait: the entry reads as from a later version; or one damaged.)
        const payload = (entryOf(built) ?? '').split('.')[1];
        for (const entry of [`99.${payload}`, '1.not-a-chart', 'garbage']) {
            const store = new Map([[`pcu.signIn:${BASE}/trends:pcu`, JSON.stringify({ at: T0, entry })]]);
            const back = harness({}, {}, store);
            back.address.takeKeptEntry(true, T0 + 60_000);
            expect(back.loc.hash).toBe('');
            expect(back.entries).toEqual([]);
            expect(store.size).toBe(0);
            const { to, refused } = back.address.atStart(T0 + 60_000);
            expect(to.kind).toBe('view');
            expect(refused).toBeFalsy();
            expect(back.asked.filter((a) => a.startsWith('notice'))).toEqual([]);
            back.address.release();
        }
    });

    test('entries of other pages and keys past their time are cleared at a start; those still in time wait', () => {
        const store = new Map<string, string>([
            [`pcu.signIn:${BASE}/overview:pcu`, JSON.stringify({ at: T0 - SIGN_IN_KEEP_MS - 1, entry: entryOf(built) })],
            [`pcu.signIn:${BASE}/trends:second`, JSON.stringify({ at: T0 - 1000, entry: entryOf(built) })],
            [`pcu.signIn:${BASE}/dashboard:pcu`, 'not json'],
            ['someone.else', 'kept']
        ]);
        const h = harness({}, {}, store);
        h.address.takeKeptEntry(false, T0);
        expect([...store.keys()].sort()).toEqual([`pcu.signIn:${BASE}/trends:second`, 'someone.else']);
        h.address.release();
    });

    test('keeps nothing in the Designer, with URL state off, or before the chart has started', () => {
        const leave = (h: ReturnType<typeof harness>) => {
            h.loc.hash = `#pcu=${entryOf(built)}`;
            h.address.keepForSignIn(true, T0);
            h.address.release();
        };
        const designer = new Map<string, string>();
        leave(harness({}, {}, designer, true));
        expect(designer.size).toBe(0);
        const off = new Map<string, string>();
        leave(harness({ urlState: false }, {}, off));
        expect(off.size).toBe(0);
        const starting = new Map<string, string>();
        const h = harness({}, {}, starting);
        h.setReady(false);
        leave(h);
        expect(starting.size).toBe(0);
        // (Once started, the same page keeps it.)
        const started = new Map<string, string>();
        leave(harness({}, {}, started));
        expect(started.size).toBe(1);
    });
});
