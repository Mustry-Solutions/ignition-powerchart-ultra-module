import { BAR_SETTLE_MS, barFlagsAt, barPeriodEnd, barsEnd, barsRefreshFrom, everyFor, MAX_EVERY, mergeBars } from '../chart/bars';
import { startOfDay } from '../chart/format';
import { PenData } from '../chart/series';

describe('how many units a bar covers', () => {
    it('is at most a day of minutes or hours, which start again at midnight', () => {
        expect(MAX_EVERY.hour).toBe(24);
        expect(MAX_EVERY.minute).toBe(1440);
        expect(everyFor('hour', 48)).toBe(24);
        expect(everyFor('minute', 90)).toBe(90);
    });

    it('keeps a whole number of at least one', () => {
        expect(everyFor('day', 0)).toBe(1);
        expect(everyFor('month', 2.6)).toBe(3);
        expect(everyFor('week', 5000)).toBe(999);
    });
});

describe('where the latest bar period ends (the gateway\'s Periods)', () => {
    const at = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
    const BXL = 'Europe/Brussels';

    it('minutes and hours from every midnight in the zone, a period that does not divide the day ending there', () => {
        expect(barPeriodEnd(at(2026, 11, 30, 12, 35), 1, 'hour', 'UTC')).toBe(at(2026, 11, 30, 13));
        expect(barPeriodEnd(at(2026, 11, 30, 12, 35), 15, 'minute', 'UTC')).toBe(at(2026, 11, 30, 12, 45));
        // 7-hour bars: 0, 7, 14, 21, and the last cut at midnight.
        expect(barPeriodEnd(at(2026, 11, 30, 22), 7, 'hour', 'UTC')).toBe(at(2026, 12, 1));
        // Brussels (UTC+1 in winter): hourly bars on its hours, 4-hour bars from its midnight.
        expect(barPeriodEnd(at(2026, 11, 30, 11, 35), 4, 'hour', BXL)).toBe(at(2026, 11, 30, 15));
    });

    it('days, weeks from Monday and months on the calendar since 1970, in the zone', () => {
        expect(barPeriodEnd(at(2026, 11, 30, 12), 1, 'day', BXL)).toBe(at(2026, 11, 30, 23));
        // The day the clocks go forward has 23 hours: it ends at its own midnight.
        expect(barPeriodEnd(at(2026, 3, 29, 12), 1, 'day', BXL)).toBe(at(2026, 3, 29, 22));
        // Monday 30 November 2026: its week runs to Monday 7 December.
        expect(barPeriodEnd(at(2026, 11, 30, 12), 1, 'week', 'UTC')).toBe(at(2026, 12, 7));
        // Every 2 weeks counted from 5 January 1970: 23 November to 7 December 2026.
        expect(barPeriodEnd(at(2026, 11, 24), 2, 'week', 'UTC')).toBe(at(2026, 12, 7));
        // Quarters: January, April, July, October.
        expect(barPeriodEnd(at(2026, 11, 30), 3, 'month', 'UTC')).toBe(at(2027, 1, 1));
        expect(barPeriodEnd(at(2026, 11, 30), 1, 'month', BXL)).toBe(at(2026, 11, 30, 23));
        expect(barPeriodEnd(at(2026, 11, 30), 1, 'fortnight', 'UTC')).toBeNull();
    });

    // The edges the gateway's Periods.edges gives for these ranges (Java 17, read off it).
    const GATEWAY_EDGES: Array<[string, number, string, number[]]> = [
        // Santiago skips midnight on 7 September 2025: that day starts at 01:00 (04:00 UTC).
        ['America/Santiago', 3, 'hour', [1757174400000, 1757185200000, 1757196000000, 1757206800000, 1757217600000,
            1757228400000, 1757239200000, 1757250000000, 1757260800000, 1757271600000, 1757282400000, 1757293200000,
            1757300400000, 1757311200000]],
        ['America/Santiago', 1, 'day', [1757044800000, 1757131200000, 1757217600000, 1757300400000, 1757386800000]],
        ['America/Santiago', 50, 'minute', [1757209200000, 1757212200000, 1757215200000, 1757217600000, 1757220600000,
            1757223600000, 1757226600000]],
        // Havana skips midnight on 9 March 2025 and has it twice on 2 November 2025 (the earlier starts the day).
        ['America/Havana', 1, 'hour', [1741489200000, 1741492800000, 1741496400000, 1741500000000, 1741503600000]],
        ['America/Havana', 1, 'hour', [1762048800000, 1762052400000, 1762056000000, 1762059600000, 1762063200000,
            1762066800000, 1762070400000]],
        ['America/Havana', 1, 'day', [1761883200000, 1761969600000, 1762056000000, 1762146000000, 1762232400000]]
    ];

    it.each(GATEWAY_EDGES)('where the clocks skip or repeat midnight, ends where the gateway\'s periods do (%s, %i %s)',
        (tz, every, unit, edges) => {
            for (let k = 0; k + 1 < edges.length; k++) {
                expect(barPeriodEnd(edges[k], every, unit, tz)).toBe(edges[k + 1]);
                expect(barPeriodEnd(edges[k + 1] - 1, every, unit, tz)).toBe(edges[k + 1]);
            }
        });

    it('a day starts where Java starts it: after a skipped midnight, at the earlier of a repeated one', () => {
        expect(startOfDay(2025, 9, 7, 'America/Santiago')).toBe(1757217600000);
        expect(startOfDay(2025, 9, 8, 'America/Santiago')).toBe(1757300400000);
        expect(startOfDay(2025, 3, 9, 'America/Havana')).toBe(1741496400000);
        expect(startOfDay(2025, 11, 2, 'America/Havana')).toBe(1762056000000);
        expect(startOfDay(2025, 11, 3, 'America/Havana')).toBe(1762146000000);
        expect(startOfDay(2026, 3, 29, BXL)).toBe(at(2026, 3, 28, 23));
    });

    it('a range ending 12:30 with hourly bars has its bars end at 13:00; one ending on a period\'s edge, there', () => {
        const hourly = { every: 1, unit: 'hour' };
        expect(barsEnd(at(2026, 11, 30, 12, 30), [hourly], 'UTC')).toBe(at(2026, 11, 30, 13));
        expect(barsEnd(at(2026, 11, 30, 12), [hourly], 'UTC')).toBe(at(2026, 11, 30, 12));
        expect(barsEnd(at(2026, 11, 30, 12, 30), [hourly, { every: 1, unit: 'day' }], 'UTC')).toBe(at(2026, 12, 1));
        expect(barsEnd(at(2026, 11, 30, 12, 30), [], 'UTC')).toBe(at(2026, 11, 30, 12, 30));
    });
});

describe('a refresh of bars that still grow', () => {
    const H = 3_600_000;
    const T = Date.UTC(2026, 10, 30, 12, 0, 0);
    const hours = (from: number, n: number, v: number[]): PenData =>
        ({ mode: 'raw', t: [...Array(n)].map((_, i) => from + i * H), v, ends: [...Array(n)].map((_, i) => from + (i + 1) * H),
            counts: v.map(() => 10) });

    it('starts at the oldest period still open when the bars were read, finished ones are kept', () => {
        const d = hours(T - 3 * H, 4, [1, 2, 3, 4]);
        // Read at 12:20: the bar of 12:00 to 13:00 was open.
        expect(barsRefreshFrom(d, T + 20 * 60_000)).toBe(T);
        // Read at 12:00:30: the bar that ended at 12:00 may still get values (store and forward).
        expect(barsRefreshFrom(d, T + 30_000)).toBe(T - H);
        expect(barsRefreshFrom(d, T + BAR_SETTLE_MS + 1)).toBe(T);
    });

    it('reads again a bar cut at the end of a range read, not one that ended long before it was read', () => {
        const d = hours(T - 3 * H, 3, [1, 2, 3]);
        // A range to 11:30, read at 14:00: the bar of 11:00 holds only half its hour.
        expect(barsRefreshFrom(d, T - 30 * 60_000, T + 2 * H)).toBe(T - H);
        // Yesterday's whole day as a comparison, read long after: nothing again (from after its last bar).
        expect(barsRefreshFrom(d, T, T + 2 * H)).toBe(T);
    });

    it('starts after the last bar when every bar was finished, and reads all again with nothing to build on', () => {
        expect(barsRefreshFrom(hours(T - 3 * H, 2, [1, 2]), T)).toBe(T - H);
        expect(barsRefreshFrom(undefined, T)).toBeNull();
        expect(barsRefreshFrom({ mode: 'raw', t: [], v: [], ends: [] }, T)).toBeNull();
        expect(barsRefreshFrom({ mode: 'raw', t: [T], v: [1] }, T)).toBeNull();
    });

    it('adds the bars read again to the finished ones kept, with their quality and exact values', () => {
        const kept: PenData = { ...hours(T - 3 * H, 4, [1, 2, 3, 4]), q: [0, 2, 0, 0], exact: { 1: '9007199254740993' } };
        const fresh: PenData = { ...hours(T, 2, [5, 6]), truncated: undefined };
        const m = mergeBars(kept, fresh, T);
        expect(m.t).toEqual([T - 3 * H, T - 2 * H, T - H, T, T + H]);
        expect(m.v).toEqual([1, 2, 3, 5, 6]);
        expect(m.ends).toEqual([T - 2 * H, T - H, T, T + H, T + 2 * H]);
        expect(m.counts).toEqual([10, 10, 10, 10, 10]);
        expect(m.q).toEqual([0, 2, 0, 0, 0]);
        expect(m.exact).toEqual({ 1: '9007199254740993' });
    });

    it('replaces every kept bar ending after the refresh start: the gateway read its whole period, which may now have no value', () => {
        // (A refresh from 12:30 for another pen's 90-minute bar: this hourly pen was read from 12:00.)
        const kept = hours(T - 2 * H, 3, [1, 2, 3]);
        const half = T + H / 2;
        expect(mergeBars(kept, hours(T, 1, [5]), half).t).toEqual([T - 2 * H, T - H, T]);
        expect(mergeBars(kept, hours(T, 1, [5]), half).v).toEqual([1, 2, 5]);
        // The period of 11:00 now has no value: its bar goes.
        const m = mergeBars(kept, hours(T, 1, [5]), T - H / 2);
        expect(m.t).toEqual([T - 2 * H, T]);
        expect(m.ends).toEqual([T - H, T + H]);
    });

    it('leaves out kept bars that ended before the view (a live chart moved on), and keeps a flag either part has', () => {
        const kept: PenData = { ...hours(T - 3 * H, 4, [1, 2, 3, 4]), truncated: true };
        const m = mergeBars(kept, hours(T, 1, [7]), T, T - 2 * H + 1);
        expect(m.t).toEqual([T - 2 * H, T - H, T]);
        expect(m.v).toEqual([2, 3, 7]);
        expect(m.truncated).toBe(true);
    });

    it('keeps a quality flag only with the bars it was said of: gone once they are read again or out of view', () => {
        // A rolling window of hourly bars: the first read gave the historian's aggregates (qualityMixed) and left a period out (incomplete).
        const first: PenData = { ...hours(T - 3 * H, 4, [1, 2, 3, 4]), qualityMixed: true, incomplete: true };
        // A refresh from 12:00, a whole raw read: the bars before it still are the first read's.
        const m1 = mergeBars(first, hours(T, 1, [5]), T, T - 3 * H);
        expect(m1.qualityMixed).toBe(true);
        expect(m1.incomplete).toBe(true);
        // Bar by bar: the bar ending where the refresh starts is the first read's, the refreshed one says nothing.
        expect(barFlagsAt(m1, 2)).toEqual({ qualityMixed: true, incomplete: true });
        expect(barFlagsAt(m1, 3)).toEqual({ qualityMixed: false, incomplete: false });
        // Bars of one read say it of every bar.
        expect(barFlagsAt(first, 0)).toEqual({ qualityMixed: true, incomplete: true });
        // An hour on, the window starts at 12:00: every bar of the first read left the view, the rest came whole.
        const m2 = mergeBars(m1, hours(T + H, 1, [6]), T + H, T);
        expect(m2.t).toEqual([T, T + H]);
        expect(m2.qualityMixed).toBeUndefined();
        expect(m2.incomplete).toBeUndefined();
        expect(m2.barFlags).toBeUndefined();
        // Read again from where the view and the flagged bars start: the refresh's word counts there too.
        expect(mergeBars(first, hours(T - 3 * H, 5, [1, 2, 3, 4, 5]), T - 3 * H, T - 3 * H).qualityMixed).toBeUndefined();
        // A refresh that says so itself keeps its flag, also after the bars before it left the view.
        const m3 = mergeBars(hours(T - 3 * H, 3, [1, 2, 3]), { ...hours(T, 1, [5]), qualityMixed: true }, T, T - 3 * H);
        expect(m3.qualityMixed).toBe(true);
        expect(mergeBars(m3, hours(T + H, 1, [6]), T + H, T - H).qualityMixed).toBe(true);
        expect(mergeBars(m3, hours(T + H, 1, [6]), T + H, T + H).qualityMixed).toBeUndefined();
        // An empty incomplete answer (every period left out) says so for the time it read.
        const m4 = mergeBars(hours(T - 3 * H, 3, [1, 2, 3]), { mode: 'raw', t: [], v: [], ends: [], incomplete: true }, T);
        expect(m4.incomplete).toBe(true);
    });
});
