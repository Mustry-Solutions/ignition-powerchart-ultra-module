import { Address, AddressHost, AddressProps } from '../component/Address';
import { ChartState, defaultState, PenState } from '../chart/state';
import { decodeEntry, encodeEntry, encodeState, stateOf, withStateInHash } from '../chart/urlState';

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
    // (A browser that refuses address writes: WebKit after too many, an address past its longest.)
    let refuse = false;
    const write = (kind: string, url?: string | URL | null) => {
        if (refuse) throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError');
        entries.push(`${kind} ${url}`);
        go(String(url));
    };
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
            pushState: (_s: unknown, _t: string, url?: string | URL | null) => write('push', url),
            replaceState: (_s: unknown, _t: string, url?: string | URL | null) => write('replace', url)
        }),
        openChart: (id, state) => asked.push(`open ${id}${state ? ' with state' : ''}`),
        // (As the chart does: a new chart with the address left as it is has no saved chart's route.)
        newChart: () => { asked.push('new'); address.routeId = null; },
        linked: (_s, history) => asked.push(history ? 'linked from history' : 'linked'),
        notice: (text) => asked.push(`notice ${text}`),
        redraw: () => asked.push('redraw')
    };
    const address = new Address(host);
    address.claim();
    return { address, props, loc, entries, shown, asked, setReady: (r: boolean) => { ready = r; }, setRefuse: (r: boolean) => { refuse = r; } };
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

    test('a chartId binding that comes after the chart started: the path on the chart\'s route names the chart already', () => {
        const h = harness({ chartId: '' });
        h.loc.pathname = `${BASE}/trends/abc`;
        h.loc.hash = withStateInHash('', encodeEntry(withPen(defaultState(T0)), null), 'pcu');
        // The link's chart and its state, as the chart starts with the binding still empty.
        expect(h.address.requestedChartId()).toBe('abc');
        const entry = h.address.linkedEntry(T0);
        expect(entry?.ok && entry.entry.state?.pens).toHaveLength(1);
        // The binding comes: the same chart, nothing to open again.
        h.props.chartId = 'abc';
        expect(h.address.requestedChartId()).toBe('abc');
        // The new-chart page and any other page of the project name none.
        h.props.chartId = '';
        h.loc.pathname = `${BASE}/trends`;
        expect(h.address.requestedChartId()).toBe('');
        h.loc.pathname = `${BASE}/overview`;
        expect(h.address.requestedChartId()).toBe('');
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
        expect(stateOf(h.loc.hash, 'pcu')).toBe(encodeState(h.shown.chart));
        warn.mockRestore();
        h.address.release();
    });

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
        const link = new URL(secondary.address.link());
        expect(link.pathname).toBe(`${BASE}/trends/primary`);
        const entry = decodeEntry(stateOf(link.hash, 'side')!, T0);
        expect(entry).toEqual({ ok: true, entry: { chartId: 'secondary', state: null } });
        // Changed since it was saved: the state on top of its id.
        secondary.shown.chart = { ...theirs, band: false };
        const changed = decodeEntry(stateOf(new URL(secondary.address.link()).hash, 'side')!, T0);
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
        expect(secondary.address.requestedChartId()).toBe('tile');
        const hash = withStateInHash('', encodeEntry(null, 'secondary'), 'side');
        for (const h of [primary, secondary]) h.loc.hash = hash;
        expect(primary.address.linkedEntry(T0)).toBeNull();
        expect(secondary.address.linkedEntry(T0)).toEqual({ ok: true, entry: { chartId: 'secondary', state: null } });
        // (The path names the first chart's saved chart, also before its chartId binding came.)
        expect(primary.address.requestedChartId()).toBe('primary');
        primary.props.chartId = 'primary';
        expect(primary.address.requestedChartId()).toBe('primary');
        expect(secondary.address.requestedChartId()).toBe('secondary');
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
        const link = new URL(secondary.address.link());
        expect(link.pathname).toBe(`${BASE}/trends/primary`);
        expect(decodeEntry(stateOf(link.hash, 'side')!, T0)).toEqual({ ok: true, entry: { chartId: 'secondary', state: null } });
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
        const link = new URL(sender.secondary.address.link());
        sender.release();
        // The recipient's chartId binding asks for another chart: the link's entry counts first.
        const recipient = page();
        recipient.secondary.props.chartId = 'yours';
        recipient.secondary.loc.hash = link.hash;
        const entry = recipient.secondary.address.linkedEntry(T0);
        expect(entry?.ok && entry.entry.chartId).toBe('mine');
        expect(entry?.ok && entry.entry.state?.band).toBe(false);
        expect(recipient.secondary.address.requestedChartId()).toBe('mine');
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
        const link = new URL(sender.secondary.address.link());
        sender.release();
        // The recipient's chart starts before its binding came: the link's saved chart opens with the state.
        const { secondary, release } = page();
        secondary.loc.hash = link.hash;
        expect(secondary.address.linkedEntry(T0)?.ok).toBe(true);
        expect(secondary.address.reroute()).toEqual({ id: 'mine', changed: true });
        secondary.shown.chart = { ...theirs, band: false };
        secondary.shown.saved = { id: 'mine', state: theirs };
        secondary.address.navigate('mine', false);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        // The binding comes: the address names the chart already, so nothing opens and the state stays.
        secondary.props.chartId = 'yours';
        expect(secondary.address.reroute()).toEqual({ id: 'mine', changed: false });
        expect(secondary.address.requestedChartId()).toBe('mine');
        // (Also after the user changed it further: the entry still names the link's chart.)
        secondary.shown.chart = { ...theirs, band: true, live: false };
        jest.advanceTimersByTime(400);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(400);
        secondary.props.chartId = 'yours again';
        expect(secondary.address.reroute()).toEqual({ id: 'mine', changed: false });
        // The user opens another chart: the link no longer counts, and the chartId does again.
        secondary.shown.saved = { id: 'other', state: theirs };
        secondary.address.navigate('other', true);
        secondary.props.chartId = 'yours';
        expect(secondary.address.reroute()).toEqual({ id: 'yours', changed: true });
        expect(secondary.asked).toEqual([]);
        release();
    });

    test('a link\'s chart counts while its entry is the chart\'s: Back past it, the chartId again', () => {
        const { secondary, release } = page();
        secondary.loc.hash = withStateInHash('', encodeEntry(withPen(defaultState(T0)), 'linked'), 'side');
        secondary.address.linkedEntry(T0);
        expect(secondary.address.reroute().id).toBe('linked');
        secondary.props.chartId = 'late';
        expect(secondary.address.reroute()).toEqual({ id: 'linked', changed: false });
        // Back past the link: the entry is gone, so the chart the page asks for opens.
        const linked = withPen(defaultState(T0));
        secondary.shown.saved = { id: 'linked', state: linked };
        secondary.shown.chart = { ...linked, band: false };
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        secondary.loc.hash = '';
        secondary.address.onHashChange();
        expect(secondary.asked).toEqual(['open late']);
        expect(secondary.address.requestedChartId()).toBe('late');
        release();
    });

    test('an entry the chart wrote for the chart its chartId asks for never holds the next chartId back', () => {
        const { secondary, release } = page();
        const theirs = withPen(defaultState(T0));
        secondary.props.chartId = 'first';
        expect(secondary.address.reroute()).toEqual({ id: 'first', changed: true });
        secondary.shown.saved = { id: 'first', state: theirs };
        secondary.shown.chart = { ...theirs, band: false };
        secondary.address.navigate('first', false);
        secondary.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(decodeEntry(stateOf(secondary.loc.hash, 'side')!, T0)).toMatchObject({ ok: true, entry: { chartId: 'first' } });
        // (A selector on the view picks another chart: it opens.)
        secondary.props.chartId = 'second';
        expect(secondary.address.reroute()).toEqual({ id: 'second', changed: true });
        // (A chart restarting after a switch of configuration reads its own entry as no link.)
        expect(secondary.address.linkedEntry(T0)).toBeNull();
        expect(secondary.address.requestedChartId()).toBe('second');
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

describe('the entry a chart starts with', () => {
    test('a link\'s entry is read; the one the chart wrote itself (it starts again after a switch of configuration) is not', () => {
        const h = harness();
        h.loc.hash = withStateInHash('', encodeState(withPen(defaultState(T0))), 'pcu');
        expect(h.address.linkedEntry(T0)?.ok).toBe(true);
        h.shown.chart = withPen(defaultState(T0, 3_600_000));
        h.address.scheduleUrl();
        jest.advanceTimersByTime(0);
        expect(h.address.linkedEntry(T0)).toBeNull();
        h.address.release();
    });
});
