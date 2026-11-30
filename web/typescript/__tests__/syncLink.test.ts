import { defaultState } from '../chart/state';
import { FromTo, rangeSources, SharedTime } from '../chart/sync';
import { emptyHistory, pickRange } from '../chart/timeModel';
import { SyncHost, SyncLink, SyncState } from '../component/SyncLink';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 30, 12);

/** A chart on a page as its sync link sees it, with what the link did to its state. */
function chart(page: object, over: { group?: string; range?: { from?: string; to?: string }; maxRange?: number } = {}) {
    const props = { syncGroup: over.group ?? 'plant', range: over.range ?? {} };
    const state: SyncState = { chart: defaultState(T0), history: emptyHistory(), hoverT: null, groupHoverT: null };
    const picks: string[] = [];
    let link: SyncLink;
    const host: SyncHost = {
        props: () => props,
        pageScope: () => page,
        mounted: () => true,
        ready: () => true,
        state: () => state,
        update: (fn) => { const p = fn(state); if (p) Object.assign(state, p); },
        now: () => T0,
        maxRange: () => over.maxRange ?? Infinity,
        tz: () => 'UTC',
        pick: (start, end, live, expr) => {
            picks.push(`${(end - start) / H}h${live ? ' live' : ''}`);
            const next = { ...pickRange(state.chart, start, end, live, T0, over.maxRange ?? Infinity), expr };
            state.chart = next;
            link.clipTo(next, { start, end, live, expr });
            return next;
        }
    };
    link = new SyncLink(host);
    return { link, state, props, picks };
}

/** A Time Range component on the page: what it wrote, and what the charts wrote back to it. */
function timeRange(page: object, from: string, to: string) {
    const written: FromTo = { from, to };
    const reflected: SharedTime[] = [];
    const source = {
        written: () => written,
        reflect: (t: SharedTime) => {
            reflected.push(t);
            written.from = `${t.start}`;
            written.to = `${t.end}`;
            return { ...written };
        }
    };
    rangeSources.add(page, source);
    return { reflected, written };
}

describe('the sync group', () => {
    test('a chart that joins takes the group\'s time; a change is told to the others once, never echoed back', () => {
        const page = {};
        const a = chart(page);
        a.link.join();
        a.state.chart = { ...a.state.chart, start: T0 - 2 * H, end: T0, live: false };
        a.link.share();
        const b = chart(page);
        b.link.join();
        expect([b.state.chart.start, b.state.chart.end, b.state.chart.live]).toEqual([T0 - 2 * H, T0, false]);
        // b took it from the group: sharing again tells nothing (a keeps its own state as it is).
        const before = a.state.chart;
        b.link.share();
        expect(a.state.chart).toBe(before);
        // A zoom in b moves a.
        b.state.chart = { ...b.state.chart, start: T0 - H };
        b.link.share();
        expect(a.state.chart.start).toBe(T0 - H);
        a.link.leave();
        b.link.leave();
    });

    test('traces pinned in the group are taken on joining; the pointer\'s time goes to the others until the chart leaves', () => {
        const page = {};
        const a = chart(page);
        const b = chart(page);
        a.link.join();
        b.link.join();
        a.state.chart = { ...a.state.chart, traces: [T0 - H] };
        a.link.share();
        expect(b.state.chart.traces).toEqual([T0 - H]);
        a.link.hover(T0 - 30 * 60_000);
        expect(b.state.groupHoverT).toBe(T0 - 30 * 60_000);
        a.state.hoverT = T0 - 30 * 60_000;
        a.link.leave();
        expect(b.state.groupHoverT).toBeNull();
        const c = chart(page);
        c.link.join();
        expect(c.state.chart.traces).toEqual([T0 - H]);
        b.link.leave();
        c.link.leave();
    });

    test('a chart with a shorter maximum range shows the newest part of the group\'s range and stands for all of it', () => {
        const page = {};
        const a = chart(page);
        a.link.join();
        a.state.chart = { ...a.state.chart, start: T0 - 30 * 24 * H, end: T0, live: true };
        a.link.share();
        const week = chart(page, { maxRange: 7 * 24 * H });
        week.link.join();
        expect(week.state.chart.end - week.state.chart.start).toBe(7 * 24 * H);
        expect(week.link.limited(week.state.chart)).toBe(true);
        expect(week.link.fullOf(week.state.chart).start).toBe(T0 - 30 * 24 * H);
        a.link.leave();
        week.link.leave();
    });
});

describe('a Time Range component', () => {
    test('each change of the range prop moves the chart once; its own time is not written back', () => {
        const page = {};
        const tr = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: { from: 'now-8h', to: 'now' } });
        c.link.follow();
        c.link.follow();
        expect(c.picks).toEqual(['8h live']);
        const prev = c.state.chart;
        c.link.reflect(prev);
        expect(tr.reflected).toEqual([]);
    });

    test('a zoom in the chart is written back; the range prop coming back with it (or a late older one) is no new pick', () => {
        const page = {};
        const tr = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: { from: 'now-8h', to: 'now' } });
        c.link.follow();
        const prev = c.state.chart;
        c.state.chart = { ...prev, start: T0 - 2 * H, end: T0 - H, live: false, expr: undefined };
        c.link.clipTo(c.state.chart, null);
        c.link.reflect(prev);
        expect(tr.reflected).toHaveLength(1);
        // The binding brings the old value once more, then the one written: neither moves the chart.
        c.link.follow();
        c.props.range = { from: tr.written.from, to: tr.written.to };
        c.link.follow();
        expect(c.picks).toEqual(['8h live']);
        // A new pick in the Time Range does.
        c.props.range = { from: 'now-1h', to: 'now' };
        c.link.follow();
        expect(c.picks).toEqual(['8h live', '1h live']);
    });
});
