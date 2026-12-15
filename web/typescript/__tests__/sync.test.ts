import { defaultState, HOUR } from '../chart/state';
import { clipOf, followsProps, followTime, fullTime, joinPlan, sharedTime, SyncGroups, SyncMember, timeKey } from '../chart/sync';
import { emptyHistory, followClock, pickRange, popHistory, pushHistory, restore, tick } from '../chart/timeModel';
import { boundRange, resolveRange } from '../chart/timeRange';
import { routesCharts, UrlKeys } from '../chart/urlKeys';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const MAX = 366 * 24 * HOUR;

function member(): SyncMember & { got: { time: unknown[]; traces: number[][]; hover: Array<number | null> } } {
    const got = { time: [] as unknown[], traces: [] as number[][], hover: [] as Array<number | null> };
    // (Each time told with the history that came with it.)
    return { got, time: (t, h) => got.time.push(h ? [t, h] : t), traces: (t) => got.traces.push(t), brushes: () => undefined, hover: (t) => got.hover.push(t) };
}

describe('the time a sync group shares', () => {
    it('does not change while the clock moves a live range on', () => {
        const live = defaultState(NOW, 8 * HOUR);
        const later = tick(live, NOW + 5000);
        expect(timeKey(sharedTime(later))).toBe(timeKey(sharedTime(live)));
        // A range kept as an expression (Today so far) grows, and is still the same time.
        const today = { ...live, expr: { from: 'now/d', to: 'now' } };
        expect(timeKey(sharedTime({ ...today, end: NOW + HOUR }))).toBe(timeKey(sharedTime(today)));
    });

    it('changes with a zoom, a pan, Live and another span', () => {
        const live = defaultState(NOW, 8 * HOUR);
        const keys = new Set([
            sharedTime(live),
            sharedTime({ ...live, live: false }),
            sharedTime({ ...live, live: false, start: live.start - HOUR, end: live.end - HOUR }),
            sharedTime({ ...live, start: NOW - HOUR })
        ].map(timeKey));
        expect(keys.size).toBe(4);
    });

    it('is followed with the other chart\'s range, Live and expression', () => {
        const mine = defaultState(NOW, HOUR);
        const shared = { start: NOW - 3 * HOUR, end: NOW - HOUR, live: false };
        const fixed = followTime(mine, shared, NOW, MAX);
        expect([fixed.start, fixed.end, fixed.live]).toEqual([shared.start, shared.end, false]);
        // Live and a relative range: ends now here, keeps the expression.
        const live = followTime(fixed, { start: NOW - 7 * 24 * HOUR - 50, end: NOW - 50, live: true,
            expr: { from: 'now-7d', to: 'now' } }, NOW, MAX);
        expect([live.start, live.end, live.live]).toEqual([NOW - 7 * 24 * HOUR, NOW, true]);
        expect(live.expr).toEqual({ from: 'now-7d', to: 'now' });
        // A range picked by hand afterwards drops the expression.
        expect(followTime(live, shared, NOW, MAX).expr).toBeUndefined();
    });

    it('keeps a range that ends later than now, and its own maximum range', () => {
        const mine = defaultState(NOW, HOUR);
        const today = { start: NOW - 12 * HOUR, end: NOW + 12 * HOUR, live: false, expr: { from: 'now/d', to: 'now/d' } };
        expect(followTime(mine, today, NOW, MAX).end).toBe(NOW + 12 * HOUR);
        const r = followTime(mine, { start: NOW - 30 * 24 * HOUR, end: NOW, live: false }, NOW, 7 * 24 * HOUR);
        expect([r.start, r.end]).toEqual([NOW - 7 * 24 * HOUR, NOW]);
    });

    it('leaves a chart that already shows the time as it is, pens and traces untouched', () => {
        const mine = { ...defaultState(NOW, HOUR), traces: [NOW - 60_000] };
        expect(followTime(mine, sharedTime(mine), NOW, MAX)).toBe(mine);
        const moved = followTime(mine, { start: NOW - 2 * HOUR, end: NOW, live: true }, NOW, MAX);
        expect(moved.pens).toBe(mine.pens);
        expect(moved.traces).toBe(mine.traces);
    });
});

describe('a chart with a shorter maximum range than its group', () => {
    const DAY = 24 * HOUR;
    const week = { start: NOW - 7 * DAY, end: NOW, live: false };

    it('shows the latest part of the group\'s range and stands for all of it', () => {
        const mine = defaultState(NOW, HOUR);
        const shown = followTime(mine, week, NOW, DAY);
        expect([shown.start, shown.end]).toEqual([NOW - DAY, NOW]);
        const clip = clipOf(shown, week);
        expect(clip).not.toBeNull();
        // Shared on (or kept in the group's history), it is the whole week.
        expect(fullTime(shown, clip)).toEqual(week);
        // A range it shows whole needs no clip; one it moved to since is its own.
        expect(clipOf(followTime(mine, { start: NOW - HOUR, end: NOW, live: false }, NOW, DAY), { start: NOW - HOUR, end: NOW, live: false })).toBeNull();
        const moved = { ...shown, start: shown.start - HOUR, end: shown.end - HOUR };
        expect(fullTime(moved, clip)).toEqual(sharedTime(moved));
    });

    it('Back after another change restores the group\'s full range, cut to the chart\'s own limit', () => {
        const mine = followTime(defaultState(NOW, HOUR), week, NOW, DAY);
        const clip = clipOf(mine, week);
        // The next change pushes the full week, not the day this chart showed.
        const h = pushHistory(emptyHistory(), fullTime(mine, clip));
        const back = popHistory(h)!;
        expect(back.range).toEqual(week);
        // Restored here within the limit; the other charts get the whole week.
        const { chart: restored, full } = restore(mine, back.range, NOW, DAY, 'UTC');
        expect([restored.start, restored.end, restored.live]).toEqual([NOW - DAY, NOW, false]);
        expect(full).toEqual(week);
        expect(fullTime(restored, clipOf(restored, full))).toEqual(week);
    });

    it('a live range is restored at now within the limit', () => {
        const r = restore(defaultState(NOW, HOUR), { start: NOW - 9 * HOUR, end: NOW - HOUR, live: true }, NOW, 3 * 60_000, 'UTC').chart;
        expect([r.start, r.end, r.live]).toEqual([NOW - 3 * 60_000, NOW, true]);
        // (Without a limit, as before.)
        const all = restore(defaultState(NOW, HOUR), { start: NOW - 9 * HOUR, end: NOW - HOUR, live: true }, NOW, Infinity, 'UTC').chart;
        expect([all.start, all.end]).toEqual([NOW - 8 * HOUR, NOW]);
    });

    it('a bound Time Range longer than the chart\'s limit is shown cut and shared whole', () => {
        // A seven-day chart bound to now-30d..now: resolved whole, not refused for its length.
        const b = boundRange({ from: 'now-30d', to: 'now' }, 'UTC', NOW)!;
        expect(b).toEqual({ start: NOW - 30 * DAY, end: NOW, live: true, expr: { from: 'now-30d', to: 'now' } });
        // The chart shows its newest seven days (as onRange does) and stands for the 30 days.
        const shown = { ...pickRange(defaultState(NOW, HOUR), b.start, b.end, b.live, NOW, 7 * DAY), expr: b.expr };
        expect([shown.start, shown.end, shown.live]).toEqual([NOW - 7 * DAY, NOW, true]);
        expect(fullTime(shown, clipOf(shown, b))).toEqual(b);
        // Start and end in epoch milliseconds likewise; nothing given or a reversed range: none.
        expect(boundRange({ start: NOW - 30 * DAY, end: NOW - DAY }, 'UTC', NOW)).toEqual({ start: NOW - 30 * DAY, end: NOW - DAY, live: false });
        expect(boundRange({}, 'UTC', NOW)).toBeNull();
        expect(boundRange({ start: NOW, end: NOW - DAY }, 'UTC', NOW)).toBeNull();
        expect(boundRange({ from: 'nonsense', to: 'now' }, 'UTC', NOW)).toBeNull();
    });

    it('a bound Time Range\'s From and To are worked out in its zone, a fixed one at the instants it wrote', () => {
        const at = Date.UTC(2026, 10, 30, 12);
        // A Brussels picker on Today so far; the chart is in UTC.
        expect(boundRange({ from: 'now/d', to: 'now', timeZone: 'Europe/Brussels' }, 'UTC', at))
            .toEqual({ start: Date.UTC(2026, 10, 29, 23), end: at, live: true, expr: { from: 'now/d', to: 'now' } });
        // An unknown zone: the chart's.
        expect(boundRange({ from: 'now/d', to: 'now', timeZone: 'Mars/Olympus' }, 'UTC', at)!.start).toBe(Date.UTC(2026, 10, 30));
        // Yesterday as the picker resolved it when it wrote it (start and end beside From and To).
        const y = { from: 'now-1d/d', to: 'now-1d/d', timeZone: 'Europe/Brussels', start: Date.UTC(2026, 10, 28, 23), end: Date.UTC(2026, 10, 29, 23) };
        expect(boundRange(y, 'UTC', at)).toEqual({ start: y.start, end: y.end, live: false, expr: { from: 'now-1d/d', to: 'now-1d/d' } });
    });

    it('a fixed Time Range in the hour that comes twice (Brussels, 25 October 2026) is the instants it wrote', () => {
        const at = Date.UTC(2026, 9, 26, 12);
        // From the first 02:50 (summer time) to the second 02:10 (winter time): 20 minutes, said
        // without an offset as 02:50 to 02:10.
        const first0250 = Date.UTC(2026, 9, 25, 0, 50);
        const second0210 = Date.UTC(2026, 9, 25, 1, 10);
        const r = { from: '2026-10-25 02:50:00', to: '2026-10-25 02:10:00', timeZone: 'Europe/Brussels', start: first0250, end: second0210 };
        expect(boundRange(r, 'UTC', at)).toEqual({ start: first0250, end: second0210, live: false });
        // The first 02:10 to the second 02:10, one hour and the same labels: its own instants too.
        const hour = { ...r, from: '2026-10-25 02:10:00', start: Date.UTC(2026, 9, 25, 0, 10) };
        expect(boundRange(hour, 'UTC', at)).toEqual({ start: hour.start, end: second0210, live: false });
        // Without its instants, the text alone: 02:50 to 02:10 is no range.
        expect(boundRange({ from: r.from, to: r.to, timeZone: r.timeZone }, 'UTC', at)).toBeNull();
        // A live one is worked out from its expression, not the instants it was written with.
        expect(boundRange({ from: 'now-1h', to: 'now', start: first0250, end: second0210 }, 'UTC', at))
            .toEqual({ start: at - HOUR, end: at, live: true, expr: { from: 'now-1h', to: 'now' } });
    });

    it('a live expression keeps to the limit on every tick', () => {
        const eight = { start: NOW - 8 * HOUR, end: NOW, live: true, expr: { from: 'now-8h', to: 'now' } };
        const mine = followTime(defaultState(NOW, HOUR), eight, NOW, 3 * 60_000);
        expect(mine.end - mine.start).toBe(3 * 60_000);
        const later = followClock(mine, NOW + 1000, 'UTC', 3 * 60_000);
        expect([later.start, later.end]).toEqual([NOW + 1000 - 3 * 60_000, NOW + 1000]);
        expect(later.expr).toEqual(eight.expr);
        // Within the limit the expression gives the start, as before (Today so far grows).
        const today = { ...defaultState(NOW, HOUR), expr: { from: 'now/d', to: 'now' }, start: Date.UTC(2026, 10, 27), end: NOW };
        expect(followClock(today, NOW + HOUR, 'UTC', 366 * DAY)).toMatchObject({ start: Date.UTC(2026, 10, 27), end: NOW + HOUR });
        // A plain live range moves on with its span.
        const plain = defaultState(NOW, HOUR);
        expect(followClock(plain, NOW + 1000, 'UTC', DAY)).toMatchObject({ start: NOW + 1000 - HOUR, end: NOW + 1000 });
    });
});

describe('a chart joining a group', () => {
    const time = { start: NOW - HOUR, end: NOW, live: true };
    const group = { time, history: null, traces: [NOW - 60_000], others: 2 };

    it('takes the group\'s time and traces', () => {
        expect(joinPlan(group, false)).toEqual({ time: 'take', traces: 'take' });
    });

    it('with a bound range, brings its time (the range moves the group) and still takes the traces pinned there', () => {
        expect(joinPlan(group, true)).toEqual({ time: 'bring', traces: 'take' });
        // (Also when no trace is pinned: the group's empty list stays empty, not this chart's own.)
        expect(joinPlan({ ...group, traces: [] }, true)).toEqual({ time: 'bring', traces: 'take' });
    });

    it('as the first of its group, brings both', () => {
        const empty = { time: null, history: null, traces: null, others: 0 };
        expect(joinPlan(empty, false)).toEqual({ time: 'bring', traces: 'bring' });
        expect(joinPlan(empty, true)).toEqual({ time: 'bring', traces: 'bring' });
    });

    it('in a group whose charts are still starting (nothing shared yet), brings both', () => {
        expect(joinPlan({ time: null, history: null, traces: null, others: 1 }, true)).toEqual({ time: 'bring', traces: 'bring' });
    });

    it('end to end: the traces pinned in the group stay when a range-bound chart joins', () => {
        const groups = new SyncGroups();
        const scope = {};
        const a = member();
        groups.join(scope, 'plant', a);
        groups.shareTime(scope, 'plant', a, time);
        groups.shareTraces(scope, 'plant', a, [NOW - 60_000]);
        const b = member();
        const snap = groups.join(scope, 'plant', b);
        const plan = joinPlan(snap, true);
        expect(plan.traces).toBe('take');
        // b shares only its time; a keeps its trace.
        groups.shareTime(scope, 'plant', b, { start: NOW - 2 * HOUR, end: NOW, live: true });
        expect(a.got.traces).toEqual([]);
        expect(snap.traces).toEqual([NOW - 60_000]);
    });
});

describe('sync groups', () => {
    it('tell the other charts of the group, not the chart that shared, nor other groups', () => {
        const groups = new SyncGroups();
        const page = {};
        const [a, b, c] = [member(), member(), member()];
        groups.join(page, 'plant', a);
        groups.join(page, 'plant', b);
        groups.join(page, 'other', c);
        const t = { start: 1, end: 2, live: false };
        groups.shareTime(page, 'plant', a, t);
        groups.shareTraces(page, 'plant', a, [5]);
        groups.shareHover(page, 'plant', a, 3);
        groups.shareHover(page, 'plant', a, null);
        expect(a.got).toEqual({ time: [], traces: [], hover: [] });
        expect(b.got).toEqual({ time: [t], traces: [[5]], hover: [3, null] });
        expect(c.got).toEqual({ time: [], traces: [], hover: [] });
    });

    it('hand a chart that joins later the time and traces the group shares', () => {
        const groups = new SyncGroups();
        const page = {};
        const [a, b] = [member(), member()];
        expect(groups.join(page, 'plant', a)).toEqual({ time: null, history: null, traces: null, brushes: null, others: 0 });
        const history = pushHistory(emptyHistory(), { start: 0, end: 5, live: false });
        groups.shareTime(page, 'plant', a, { start: 1, end: 2, live: false }, history);
        groups.shareTraces(page, 'plant', a, [1.5]);
        groups.shareBrushes(page, 'plant', a, [{ start: 1.2, end: 1.4 }]);
        expect(groups.join(page, 'plant', b)).toEqual({ time: { start: 1, end: 2, live: false }, history, traces: [1.5],
            brushes: [{ start: 1.2, end: 1.4 }], others: 1 });
    });

    it('keep pages apart, and end with their last chart', () => {
        const groups = new SyncGroups();
        const [p1, p2] = [{}, {}];
        const [a, b] = [member(), member()];
        groups.join(p1, 'plant', a);
        groups.join(p2, 'plant', b);
        groups.shareHover(p1, 'plant', a, 1);
        expect(b.got.hover).toEqual([]);
        groups.shareTime(p1, 'plant', a, { start: 1, end: 2, live: false });
        groups.leave(p1, 'plant', a);
        expect(groups.join(p1, 'plant', member()).time).toBeNull();
    });

    it('ignore a chart that is not in the group', () => {
        const groups = new SyncGroups();
        const page = {};
        const [a, b] = [member(), member()];
        groups.join(page, 'plant', b);
        groups.shareTime(page, 'plant', a, { start: 1, end: 2, live: false });
        expect(b.got.time).toEqual([]);
    });
});

describe('url keys', () => {
    const claimant = () => {
        const c = { changes: 0, changed: () => { c.changes++; } };
        return c;
    };

    it('keep a key for the first chart; a second with the same key stays out', () => {
        const keys = new UrlKeys();
        const page = {};
        const [a, b, c] = [claimant(), claimant(), claimant()];
        expect(keys.claim(page, 'pcu', a)).toBe(true);
        expect(keys.claim(page, 'pcu', b)).toBe(false);
        expect(keys.claim(page, 'line2', c)).toBe(true);
        expect(keys.keeps(page, 'pcu', b)).toBe(false);
        expect(keys.sharedWith(page, 'pcu', b)).toBe(true);
        expect(keys.sharedWith(page, 'pcu', a)).toBe(false);
        expect(keys.sharedWith(page, 'line2', c)).toBe(false);
        // Another page has its own keys.
        expect(keys.claim({}, 'pcu', b)).toBe(true);
    });

    it('hand the key to the next in line when the keeper goes', () => {
        const keys = new UrlKeys();
        const page = {};
        const [a, b, c] = [claimant(), claimant(), claimant()];
        keys.claim(page, 'pcu', a);
        keys.claim(page, 'pcu', b);
        keys.claim(page, 'pcu', c);
        keys.release(page, 'pcu', c);
        expect(b.changes).toBe(0);
        keys.release(page, 'pcu', a);
        expect(b.changes).toBe(1);
        expect(keys.keeps(page, 'pcu', b)).toBe(true);
        expect(keys.sharedWith(page, 'pcu', b)).toBe(false);
    });

    it('claim a key once per chart', () => {
        const keys = new UrlKeys();
        const page = {};
        const a = claimant();
        keys.claim(page, 'pcu', a);
        keys.claim(page, 'pcu', a);
        keys.release(page, 'pcu', a);
        expect(keys.claim(page, 'pcu', claimant())).toBe(true);
    });
});

describe('the Time Range a chart is bound to', () => {
    const { RangeSources, clipShown, clipOf } = require('../chart/sync') as typeof import('../chart/sync');
    const source = (id: string) => ({ id, reflect: () => ({ from: '', to: '' }) });

    test('is found by the id its value names, on the chart\'s own page', () => {
        const sources = new RangeSources();
        const page = {};
        const other = {};
        const a = source('a');
        const b = source('b');
        sources.add(page, a);
        sources.add(page, b);
        sources.add(other, source('c'));
        expect(sources.find(page, 'a')).toBe(a);
        expect(sources.find(page, 'b')).toBe(b);
        expect(sources.find(page, 'c')).toBeNull();
        // A range that names none came from none.
        expect(sources.find(page, undefined)).toBeNull();
        expect(sources.find(page, '')).toBeNull();
        sources.remove(page, a);
        expect(sources.has(page, a)).toBe(false);
        expect(sources.find(page, 'a')).toBeNull();
    });

    test('a new Time Range gets an id of its own', () => {
        const { newSourceId } = require('../chart/sync') as typeof import('../chart/sync');
        const ids = new Set(Array.from({ length: 50 }, () => newSourceId(Date.now(), Math.random())));
        expect(ids.size).toBe(50);
        // (The time and the random number make it: the same two, the same id.)
        expect(newSourceId(1000, 0.5)).toBe(newSourceId(1000, 0.5));
        expect(newSourceId(1000, 0.5)).not.toBe(newSourceId(1001, 0.5));
    });

    test('a chart cut to its maximum range knows it while it shows the cut', () => {
        const full = { start: 0, end: 30, live: true, expr: { from: 'now-30d', to: 'now' } };
        const cut = { start: 23, end: 30, live: true, expr: { from: 'now-30d', to: 'now' } };
        const clip = clipOf(cut, full);
        expect(clipShown(cut, clip)).toBe(true);
        // A range picked since (shorter, its own) is no cut.
        expect(clipShown({ start: 28, end: 30, live: true }, clip)).toBe(false);
        expect(clipShown(full, clipOf(full, full))).toBe(false);
    });
});

describe('the chart that owns the page path', () => {
    it('is a full, editable chart with a saved-chart route; a dashboard tile or a fixed trend is not', () => {
        expect(routesCharts({ display: 'full', readOnly: false, chartUrl: '/trends/{chartId}' })).toBe(true);
        expect(routesCharts({ display: 'clean', readOnly: false, chartUrl: '/trends/{chartId}' })).toBe(false);
        expect(routesCharts({ display: 'full', readOnly: true, chartUrl: '/trends/{chartId}' })).toBe(false);
        expect(routesCharts({ display: 'full', readOnly: false, chartUrl: '' })).toBe(false);
        expect(routesCharts({ display: 'full', readOnly: false, chartUrl: '/trends' })).toBe(false);
    });
});

describe('a Time Range whose From, To or zone change from outside', () => {
    const fixed = { from: '2026-11-20 08:00:00', to: '2026-11-20 16:00:00' };
    const shownFixed = { start: Date.UTC(2026, 10, 20, 8), end: Date.UTC(2026, 10, 20, 16), live: false };

    test('a zone-only change of a fixed range reads its times again in the new zone, also right after its own write', () => {
        const prev = { ...fixed, timeZone: 'UTC' };
        const next = { ...fixed, timeZone: 'Europe/Brussels' };
        // (What it shows written as times in the new zone differs; within the echo window, or not, it follows.)
        expect(followsProps(prev, next, fixed, true, shownFixed)).toBe(true);
        expect(followsProps(prev, next, fixed, false, shownFixed)).toBe(true);
        const r = resolveRange(next.from, next.to, next.timeZone, NOW);
        // (08:00 in Brussels in November is 07:00 UTC: the range moved by the zone's offset.)
        expect(r.ok && [r.start, r.end]).toEqual([Date.UTC(2026, 10, 20, 7), Date.UTC(2026, 10, 20, 15)]);
    });

    test('an expression a chart in another zone wrote back keeps that zone', () => {
        const expr = { from: 'now/d', to: 'now' };
        const shown = { start: 0, end: 1, live: true, expr, zone: 'UTC' };
        expect(followsProps({ ...expr, timeZone: 'Asia/Kolkata' }, { ...expr, timeZone: 'Europe/Brussels' }, expr, false, shown)).toBe(false);
        // (Its own expression is worked out in the new zone.)
        expect(followsProps({ ...expr, timeZone: 'Asia/Kolkata' }, { ...expr, timeZone: 'Europe/Brussels' }, expr, false,
            { ...shown, zone: undefined })).toBe(true);
    });

    test('From and To: followed when set from outside, not when they echo its own write or say what it shows', () => {
        const prev = { from: 'now-8h', to: 'now', timeZone: 'UTC' };
        const next = { from: 'now-1h', to: 'now', timeZone: 'UTC' };
        const shown = { start: 0, end: 1, live: true, expr: { from: 'now-8h', to: 'now' } };
        expect(followsProps(prev, next, { from: 'now-8h', to: 'now' }, false, shown)).toBe(true);
        expect(followsProps(prev, next, { from: 'now-8h', to: 'now' }, true, shown)).toBe(false);
        expect(followsProps(prev, next, { from: 'now-1h', to: 'now' }, false, shown)).toBe(false);
        expect(followsProps(prev, prev, { from: 'now-8h', to: 'now' }, false, shown)).toBe(false);
    });
});
