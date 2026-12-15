import { defaultState } from '../chart/state';
import { FromTo, PickerTime, pickerZone, rangeSources, reflectedTime, SharedTime, sharedTime, tickTime, timeKey } from '../chart/sync';
import { emptyHistory, followClock, pickRange, popHistory, pushHistory, restore, zoom } from '../chart/timeModel';
import { SyncHost, SyncLink, SyncState } from '../component/SyncLink';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 30, 12);

/** A chart on a page as its sync link sees it, with what the link did to its state. */
function chart(page: object, over: { group?: string; range?: { from?: string; to?: string; timeZone?: string; source?: string }; maxRange?: number; tz?: string;
    display?: 'full' | 'clean' } = {}) {
    const props = { syncGroup: over.group ?? 'plant', range: over.range ?? {}, display: over.display };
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
        tz: () => over.tz ?? 'UTC',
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

/** A Time Range component on the page: its id, what it wrote, and what the charts wrote back to it. */
let ids = 0;
function timeRange(page: object, from: string, to: string) {
    const written: FromTo = { from, to };
    const reflected: SharedTime[] = [];
    const id = `tr${++ids}`;
    const source = {
        id,
        reflect: (t: SharedTime) => {
            reflected.push(t);
            written.from = `${t.start}`;
            written.to = `${t.end}`;
            return { ...written };
        }
    };
    rangeSources.add(page, source);
    /** Its value as a chart's range prop gets it. */
    const value = () => ({ from: written.from, to: written.to, source: id });
    return { id, reflected, written, value };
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

    test('range brushes go to the group\'s other charts as traces do, and come with joining; Clear all clears them everywhere', () => {
        const page = {};
        const a = chart(page);
        const b = chart(page);
        a.link.join();
        b.link.join();
        const brush = { start: T0 - 2 * H, end: T0 - H };
        a.state.chart = { ...a.state.chart, brushes: [brush] };
        a.link.share();
        expect(b.state.chart.brushes).toEqual([brush]);
        // Taken from the group: not told back.
        const before = a.state.chart;
        b.link.share();
        expect(a.state.chart).toBe(before);
        const c = chart(page);
        c.link.join();
        expect(c.state.chart.brushes).toEqual([brush]);
        const { brushes: _b, ...cleared } = c.state.chart;
        void _b;
        c.state.chart = cleared;
        c.link.share();
        expect(a.state.chart.brushes).toBeUndefined();
        expect(b.state.chart.brushes).toBeUndefined();
        [a, b, c].forEach((x) => x.link.leave());
    });

    test('a dashboard tile neither brings range brushes to the group nor takes them', () => {
        const page = {};
        const a = chart(page);
        a.link.join();
        const brush = { start: T0 - 2 * H, end: T0 - H };
        a.state.chart = { ...a.state.chart, brushes: [brush] };
        a.link.share();
        // A tile showing a saved chart without brushes (or with others) changes nothing in the group.
        const tile = chart(page, { display: 'clean' });
        tile.state.chart = { ...tile.state.chart, brushes: [{ start: T0 - 5 * H, end: T0 - 4 * H }] };
        tile.link.join();
        tile.link.share();
        expect(a.state.chart.brushes).toEqual([brush]);
        expect(tile.state.chart.brushes).toEqual([{ start: T0 - 5 * H, end: T0 - 4 * H }]);
        const { brushes: _b, ...none } = tile.state.chart;
        void _b;
        tile.state.chart = none;
        tile.link.share();
        expect(a.state.chart.brushes).toEqual([brush]);
        // A brush drawn elsewhere is not put on it.
        a.state.chart = { ...a.state.chart, brushes: [brush, { start: T0 - H, end: T0 }] };
        a.link.share();
        expect(tile.state.chart.brushes).toBeUndefined();
        a.link.leave();
        tile.link.leave();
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

    test('a maximum range lowered in place cuts only that chart: the group keeps its range, a Time Range too', () => {
        // Two charts synced on the last 30 days; one's configuration is lowered to 7 days.
        const page = {};
        const a = chart(page);
        const b = chart(page);
        a.link.join();
        a.state.chart = { ...a.state.chart, start: T0 - 30 * 24 * H, end: T0, live: true };
        a.link.share();
        b.link.join();
        expect(b.state.chart.end - b.state.chart.start).toBe(30 * 24 * H);
        const before = a.state.chart;
        const cut = a.link.onLimits(before, { maxPens: 8, maxRange: 7 * 24 * H, tz: 'UTC' }, T0)!;
        expect(cut.cutSpan).toBe(30 * 24 * H);
        a.state.chart = cut.state;
        expect(a.state.chart.end - a.state.chart.start).toBe(7 * 24 * H);
        // (Its state changed: the chart shares as it does after any change.)
        a.link.share();
        expect(b.state.chart.end - b.state.chart.start).toBe(30 * 24 * H);
        expect(a.link.limited(a.state.chart)).toBe(true);
        expect(a.link.fullOf(a.state.chart).start).toBe(T0 - 30 * 24 * H);
        // A chart that joins later still takes the group's 30 days.
        const c = chart(page);
        c.link.join();
        expect(c.state.chart.end - c.state.chart.start).toBe(30 * 24 * H);
        // A limit it fits leaves it as it is.
        expect(b.link.onLimits(b.state.chart, { maxPens: 8, maxRange: 31 * 24 * H, tz: 'UTC' }, T0)).toBeNull();
        [a, b, c].forEach((x) => x.link.leave());
    });

    test('a maximum range lowered in place on a chart bound to a Time Range writes nothing back to it', () => {
        const page = {};
        const tr = timeRange(page, 'now-30d', 'now');
        const c = chart(page, { group: '', range: tr.value() });
        c.link.follow();
        const before = c.state.chart;
        c.state.chart = c.link.onLimits(before, { maxPens: 8, maxRange: 7 * 24 * H, tz: 'UTC' }, T0)!.state;
        c.link.reflect(before);
        expect(tr.reflected).toEqual([]);
        expect(c.state.chart.end - c.state.chart.start).toBe(7 * 24 * H);
    });
});

describe('a Time Range component', () => {
    test('each change of the range prop moves the chart once; its own time is not written back', () => {
        const page = {};
        const tr = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: tr.value() });
        c.link.follow();
        c.link.follow();
        expect(c.picks).toEqual(['8h live']);
        const prev = c.state.chart;
        c.link.reflect(prev);
        expect(tr.reflected).toEqual([]);
    });

    test('a range in words without a zone of its own moves when the chart\'s zone changes; one with its own zone does not', () => {
        const page = {};
        const o = { group: '', tz: 'UTC', range: { from: '2026-11-30 08:00:00', to: '2026-11-30 10:00:00' } };
        const c = chart(page, o);
        c.link.follow();
        expect([c.state.chart.start, c.state.chart.end]).toEqual([Date.UTC(2026, 10, 30, 8), Date.UTC(2026, 10, 30, 10)]);
        o.tz = 'Europe/Brussels';
        c.link.follow();
        expect([c.state.chart.start, c.state.chart.end]).toEqual([Date.UTC(2026, 10, 30, 7), Date.UTC(2026, 10, 30, 9)]);
        c.link.follow();
        expect(c.picks).toHaveLength(2);
        const own = { group: '', tz: 'UTC', range: { from: '2026-11-30 08:00:00', to: '2026-11-30 10:00:00', timeZone: 'Asia/Tokyo' } };
        const d = chart(page, own);
        d.link.follow();
        own.tz = 'Europe/Brussels';
        d.link.follow();
        expect(d.picks).toHaveLength(1);
        expect(d.state.chart.start).toBe(Date.UTC(2026, 10, 29, 23));
    });

    test('a zoom in the chart is written back; the range prop coming back with it (or a late older one) is no new pick', () => {
        const page = {};
        const tr = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: tr.value() });
        c.link.follow();
        const prev = c.state.chart;
        c.state.chart = { ...prev, start: T0 - 2 * H, end: T0 - H, live: false, expr: undefined };
        c.link.clipTo(c.state.chart, null);
        c.link.reflect(prev);
        expect(tr.reflected).toHaveLength(1);
        // The binding brings the old value once more, then the one written: neither moves the chart.
        c.link.follow();
        c.props.range = tr.value();
        c.link.follow();
        expect(c.picks).toEqual(['8h live']);
        // A new pick in the Time Range does.
        c.props.range = { from: 'now-1h', to: 'now', source: tr.id };
        c.link.follow();
        expect(c.picks).toEqual(['8h live', '1h live']);
    });

    /** A zoom in the chart (a new time, not the range prop's): the link may write it back. */
    const zoom = (c: ReturnType<typeof chart>, start: number, end: number) => {
        const prev = c.state.chart;
        c.state.chart = { ...prev, start, end, live: false, expr: undefined };
        c.link.clipTo(c.state.chart, null);
        c.link.reflect(prev);
    };

    test('bound to a range no Time Range wrote, the chart writes its time back to none, also not to the one it followed before', () => {
        const page = {};
        const a = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: a.value() });
        c.link.follow();
        zoom(c, T0 - 3 * H, T0 - 2 * H);
        expect(a.reflected).toHaveLength(1);
        c.props.range = a.value();
        c.link.follow();
        // The view now binds the range to its own expression, not to the Time Range.
        c.props.range = { from: 'now-2h', to: 'now' };
        c.link.follow();
        expect(c.picks).toEqual(['8h live', '2h live']);
        zoom(c, T0 - 5 * H, T0 - 4 * H);
        expect(a.reflected).toHaveLength(1);
    });

    test('bound to another Time Range, the chart writes its time back to that one only', () => {
        const page = {};
        const a = timeRange(page, 'now-8h', 'now');
        const b = timeRange(page, 'now-1d', 'now');
        const c = chart(page, { group: '', range: a.value() });
        c.link.follow();
        c.props.range = b.value();
        c.link.follow();
        zoom(c, T0 - 3 * H, T0 - 2 * H);
        expect(a.reflected).toEqual([]);
        expect(b.reflected).toHaveLength(1);
    });

    test('two fixed ranges of a Time Range with the same From and To in the hour that comes twice are two ranges', () => {
        const page = {};
        const a = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: a.value() });
        c.link.follow();
        // Brussels, 25 October 2026: the first 02:10 to the second 02:10 (one hour), then the
        // second 02:10 to the second 03:10 written as the same words would be, here from 02:10 to
        // 02:30 in each: the first 02:10 to 02:30 (20 minutes) and the second (20 minutes).
        const words = { from: '2026-10-25 02:10:00', to: '2026-10-25 02:30:00', timeZone: 'Europe/Brussels', source: a.id };
        c.props.range = { ...words, start: Date.UTC(2026, 9, 25, 0, 10), end: Date.UTC(2026, 9, 25, 0, 30) } as typeof c.props.range;
        c.link.follow();
        c.props.range = { ...words, start: Date.UTC(2026, 9, 25, 1, 10), end: Date.UTC(2026, 9, 25, 1, 30) } as typeof c.props.range;
        c.link.follow();
        expect(c.picks).toEqual(['8h live', `${1 / 3}h`, `${1 / 3}h`]);
        expect(c.state.chart.start).toBe(Date.UTC(2026, 9, 25, 1, 10));
        // A zoom in the repeated hour, written back: its value coming back is no new pick.
        zoom(c, Date.UTC(2026, 9, 25, 0, 50), Date.UTC(2026, 9, 25, 1, 10));
        expect(a.reflected).toHaveLength(1);
        c.props.range = { ...a.value(), timeZone: 'Europe/Brussels', start: Date.UTC(2026, 9, 25, 0, 50), end: Date.UTC(2026, 9, 25, 1, 10) } as typeof c.props.range;
        c.link.follow();
        expect(c.picks).toHaveLength(3);
    });

    test('a range with a start and end only (no From and To) is followed, and no Time Range is written to', () => {
        const page = {};
        const a = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: a.value() });
        c.link.follow();
        c.props.range = { start: T0 - 4 * H, end: T0 - 2 * H } as typeof c.props.range;
        c.link.follow();
        expect(c.picks).toEqual(['8h live', '2h']);
        zoom(c, T0 - 5 * H, T0 - 4 * H);
        expect(a.reflected).toEqual([]);
        // Back on the Time Range's value: written to it again.
        c.props.range = a.value();
        c.link.follow();
        zoom(c, T0 - 3 * H, T0 - 2 * H);
        expect(a.reflected).toHaveLength(1);
    });

    test('a chart\'s own range with the same From and To as a Time Range is not that Time Range\'s: a zoom moves no picker', () => {
        const page = {};
        const a = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: { from: 'now-8h', to: 'now' } });
        c.link.follow();
        expect(c.picks).toEqual(['8h live']);
        zoom(c, T0 - 3 * H, T0 - 2 * H);
        expect(a.reflected).toEqual([]);
        // (Nor one that names a Time Range not on this page.)
        const other = timeRange({}, 'now-8h', 'now');
        c.props.range = other.value();
        c.link.follow();
        zoom(c, T0 - 5 * H, T0 - 4 * H);
        expect(a.reflected).toEqual([]);
        expect(other.reflected).toEqual([]);
    });

    test('two Time Ranges that show the same range: the chart writes back only to the one its value names', () => {
        const page = {};
        const a = timeRange(page, 'now-8h', 'now');
        const b = timeRange(page, 'now-8h', 'now');
        const c = chart(page, { group: '', range: b.value() });
        c.link.follow();
        zoom(c, T0 - 3 * H, T0 - 2 * H);
        expect(a.reflected).toEqual([]);
        expect(b.reflected).toHaveLength(1);
        // Bound to the other one now (the same From and To): that one from here on.
        c.props.range = { from: 'now-8h', to: 'now', source: a.id };
        c.link.follow();
        zoom(c, T0 - 5 * H, T0 - 4 * H);
        expect(a.reflected).toHaveLength(1);
        expect(b.reflected).toHaveLength(1);
    });
});

describe('a Time Range in another zone than the chart', () => {
    test('a UTC chart bound to a Brussels picker\'s Today so far reads Brussels\' today, also as the clock moves', () => {
        const page = {};
        // 30 November, 12:00 UTC: Brussels' day started at 29 November 23:00 UTC.
        const c = chart(page, { group: '', range: { from: 'now/d', to: 'now', timeZone: 'Europe/Brussels' } });
        c.link.follow();
        const midnight = Date.UTC(2026, 10, 29, 23);
        expect([c.state.chart.start, c.state.chart.end, c.state.chart.live]).toEqual([midnight, T0, true]);
        expect(c.link.exprZone()).toBe('Europe/Brussels');
        // The chart's clock keeps the picker's zone: still from 23:00 UTC an hour later.
        const later = followClock(c.state.chart, T0 + H, c.link.exprZone(), Infinity);
        expect([later.start, later.end]).toEqual([midnight, T0 + H]);
        // Without a zone in the value (a range typed in the view), the chart's own.
        const own = chart({}, { group: '', range: { from: 'now/d', to: 'now' } });
        own.link.follow();
        expect(own.state.chart.start).toBe(Date.UTC(2026, 10, 30));
        expect(own.link.exprZone()).toBe('UTC');
        // A chart bound to no range: its own zone.
        expect(chart({}, { group: '' }).link.exprZone()).toBe('UTC');
    });

    test('another zone with the same From and To moves the chart again; the value echoed back does not', () => {
        const page = {};
        const r = timeRange(page, 'now/d', 'now');
        const c = chart(page, { group: '', range: { ...r.value(), timeZone: 'Europe/Brussels' } });
        c.link.follow();
        expect(c.picks).toHaveLength(1);
        c.props.range = { ...r.value(), timeZone: 'UTC' };
        c.link.follow();
        expect(c.picks).toHaveLength(2);
        expect(c.state.chart.start).toBe(Date.UTC(2026, 10, 30));
        // A zoom in the chart is written back; its echo (with the picker's zone) is no new pick.
        const prev = c.state.chart;
        c.state.chart = { ...prev, start: T0 - 2 * H, end: T0 - H, live: false, expr: undefined };
        c.link.reflect(prev);
        expect(r.reflected).toHaveLength(1);
        c.props.range = { ...r.value(), timeZone: 'UTC' };
        c.link.follow();
        expect(c.picks).toHaveLength(2);
    });
});


describe('a sync group of charts in different zones', () => {
    test('Today so far of a Brussels Time Range is Brussels\' today on an unbound UTC chart of the group too, as the clock moves', () => {
        const page = {};
        const midnight = Date.UTC(2026, 10, 29, 23);
        const bound = chart(page, { tz: 'UTC', range: { from: 'now/d', to: 'now', timeZone: 'Europe/Brussels' } });
        bound.link.follow();
        bound.link.join();
        const utc = chart(page, { tz: 'UTC' });
        utc.link.join();
        expect([utc.state.chart.start, utc.state.chart.end, utc.state.chart.live]).toEqual([midnight, T0, true]);
        expect(utc.state.chart.expr).toEqual({ from: 'now/d', to: 'now' });
        // Its clock works the expression out where it was shared: still Brussels' midnight later on.
        expect(utc.link.exprZone()).toBe('Europe/Brussels');
        const later = followClock(utc.state.chart, T0 + H, utc.link.exprZone(), Infinity);
        expect([later.start, later.end]).toEqual([midnight, T0 + H]);
        // The clock moving it on is no new time for the group, so nothing is shared back.
        utc.state.chart = later;
        const before = bound.state.chart;
        utc.link.share();
        expect(bound.state.chart).toBe(before);
        // Today so far picked in the UTC chart itself is its own: UTC's today, and the group follows it there.
        utc.state.chart = { ...utc.state.chart, start: Date.UTC(2026, 10, 30), end: T0, live: true, expr: { from: 'now/d', to: 'now' } };
        expect(utc.link.exprZone()).toBe('UTC');
        utc.link.share();
        const other = chart(page, { tz: 'Asia/Tokyo' });
        other.link.join();
        expect(other.link.exprZone()).toBe('UTC');
        expect(followClock(other.state.chart, T0 + H, other.link.exprZone(), Infinity).start).toBe(Date.UTC(2026, 10, 30));
        bound.link.leave();
        utc.link.leave();
        other.link.leave();
    });

    test('Today so far taken in Brussels, a zoom, Back, then a tick: Brussels\' today again, and the group gets it in that zone', () => {
        const page = {};
        const midnight = Date.UTC(2026, 10, 29, 23);
        const bound = chart(page, { tz: 'UTC', range: { from: 'now/d', to: 'now', timeZone: 'Europe/Brussels' } });
        bound.link.follow();
        bound.link.join();
        const utc = chart(page, { tz: 'UTC' });
        utc.link.join();
        // A zoom (as the chart does it): the range it leaves goes into the history with its zone, the expression goes.
        const was = utc.link.fullOf(utc.state.chart);
        expect(was.zone).toBe('Europe/Brussels');
        utc.state.history = pushHistory(utc.state.history, was);
        utc.state.chart = { ...zoom(utc.state.chart, 0.25, 0.5, T0, Infinity), expr: undefined };
        utc.link.share();
        expect(bound.state.chart.expr).toBeUndefined();
        // Back an hour later: the history entry as it is now, in its own zone, not the chart's (UTC).
        const p = popHistory(utc.state.history)!;
        const r = restore(utc.state.chart, p.range, T0 + H, Infinity, utc.link.ownZone());
        utc.link.restored(r.chart, r.full);
        utc.state.chart = r.chart;
        utc.state.history = p.history;
        expect([r.chart.start, r.chart.end, r.chart.expr]).toEqual([midnight, T0 + H, { from: 'now/d', to: 'now' }]);
        expect(utc.link.exprZone()).toBe('Europe/Brussels');
        // The tick that follows keeps it at Brussels' midnight.
        const later = followClock(utc.state.chart, T0 + 2 * H, utc.link.exprZone(), Infinity);
        expect([later.start, later.end]).toEqual([midnight, T0 + 2 * H]);
        // The group gets Today so far back, in Brussels.
        utc.link.share();
        expect(bound.state.chart.expr).toEqual({ from: 'now/d', to: 'now' });
        expect(followClock(bound.state.chart, T0 + 2 * H, bound.link.exprZone(), Infinity).start).toBe(midnight);
        // A chart joining now takes it in Brussels too.
        const tokyo = chart(page, { tz: 'Asia/Tokyo' });
        tokyo.link.join();
        expect(tokyo.link.exprZone()).toBe('Europe/Brussels');
        tokyo.link.leave();
        bound.link.leave();
        utc.link.leave();
    });

    test('a UTC Time Range keeps Today so far of a Brussels chart in Brussels: as reflected, as it ticks and in its value', () => {
        const page = {};
        const midnight = Date.UTC(2026, 10, 29, 23);
        // The picker in UTC, as TimeRange.tsx keeps it (reflectedTime, tickTime, pickerZone).
        const id = `tr${++ids}`;
        let shown: PickerTime = { start: T0 - 8 * H, end: T0, live: true, expr: { from: 'now-8h', to: 'now' } };
        const value = () => ({ from: shown.expr!.from, to: shown.expr!.to, timeZone: pickerZone(shown, 'UTC'), source: id });
        rangeSources.add(page, { id, reflect: (t: SharedTime) => {
            shown = reflectedTime(t, 'UTC');
            return { from: shown.expr?.from ?? '', to: shown.expr?.to ?? '', timeZone: pickerZone(shown, 'UTC') };
        } });
        const bound = chart(page, { tz: 'UTC', range: value() });
        bound.link.follow();
        bound.link.join();
        const brussels = chart(page, { tz: 'Europe/Brussels' });
        brussels.link.join();
        // Today so far picked in the Brussels chart: the group, and the bound chart, from 23:00 UTC.
        const prev = bound.state.chart;
        brussels.state.chart = { ...brussels.state.chart, start: midnight, end: T0, live: true, expr: { from: 'now/d', to: 'now' } };
        brussels.link.share();
        expect(bound.state.chart.start).toBe(midnight);
        bound.link.reflect(prev);
        // Reflected: the picker shows Brussels' today and says so in its value.
        expect([shown.start, shown.end, shown.expr]).toEqual([midnight, T0, { from: 'now/d', to: 'now' }]);
        expect(value().timeZone).toBe('Europe/Brussels');
        // Its clock moves it on in Brussels, not in its own zone: still from 23:00 UTC.
        shown = tickTime(shown, 'UTC', T0 + H, Infinity);
        expect([shown.start, shown.end]).toEqual([midnight, T0 + H]);
        expect(value().timeZone).toBe('Europe/Brussels');
        // Its value coming back is no new pick: the bound chart keeps Brussels' midnight.
        const picks = bound.picks.length;
        bound.props.range = value();
        bound.link.follow();
        expect(bound.picks).toHaveLength(picks);
        expect(bound.state.chart.start).toBe(midnight);
        expect(followClock(bound.state.chart, T0 + H, bound.link.exprZone(), Infinity).start).toBe(midnight);
        // A range of its own zone, or none, drops the other zone.
        expect(pickerZone(reflectedTime({ start: 0, end: 1, live: true, expr: { from: 'now/d', to: 'now' }, zone: 'UTC' }, 'UTC'), 'UTC'))
            .toBe('UTC');
        expect(reflectedTime({ start: 0, end: 1, live: false, zone: 'Europe/Brussels' }, 'UTC').zone).toBeUndefined();
        bound.link.leave();
        brussels.link.leave();
    });

    test('the same expression in another zone is another time', () => {
        const a = { start: 0, end: 1, live: true, expr: { from: 'now/d', to: 'now' } };
        expect(timeKey(sharedTime(a, 'UTC'))).not.toBe(timeKey(sharedTime(a, 'Europe/Brussels')));
        expect(timeKey(sharedTime(a, 'UTC'))).toBe(timeKey(sharedTime({ ...a, end: 5 }, 'UTC')));
    });
});
