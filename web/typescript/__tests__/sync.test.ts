import { defaultState, HOUR } from '../chart/state';
import { followTime, sharedTime, SyncGroups, SyncMember, timeKey } from '../chart/sync';
import { emptyHistory, pushHistory, tick } from '../chart/timeModel';
import { UrlKeys } from '../chart/urlKeys';

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const MAX = 366 * 24 * HOUR;

function member(): SyncMember & { got: { time: unknown[]; traces: number[][]; hover: Array<number | null> } } {
    const got = { time: [] as unknown[], traces: [] as number[][], hover: [] as Array<number | null> };
    // (Each time told with the history that came with it.)
    return { got, time: (t, h) => got.time.push(h ? [t, h] : t), traces: (t) => got.traces.push(t), hover: (t) => got.hover.push(t) };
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
        expect(groups.join(page, 'plant', a)).toEqual({ time: null, history: null, traces: null, others: 0 });
        const history = pushHistory(emptyHistory(), { start: 0, end: 5, live: false });
        groups.shareTime(page, 'plant', a, { start: 1, end: 2, live: false }, history);
        groups.shareTraces(page, 'plant', a, [1.5]);
        expect(groups.join(page, 'plant', b)).toEqual({ time: { start: 1, end: 2, live: false }, history, traces: [1.5], others: 1 });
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
