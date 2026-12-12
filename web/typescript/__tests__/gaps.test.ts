import { appendLive, BAD, badPeriods, GAP, GOOD, hasDataIn, hasPointIn, markGaps, PenData, readSeries, sampleAt, withLiveTail } from '../chart/series';
import { linePoints } from '../chart/options';
import { segments } from '../chart/discrete';
import { calculate } from '../chart/expr';
import { parseBoundPens, parseDuration } from '../chart/boundPens';
import { compareValueText } from '../chart/compare';

const MIN = 60_000;
const DAY = 86_400_000;

/** A minute-by-minute pen with nothing stored for two days after its third value, as the gateway sends it. */
function withHole(): PenData {
    const r = readSeries({
        mode: 'raw',
        t: [0, MIN, 2 * MIN, 4 * MIN, 2 * DAY, 2 * DAY + MIN],
        v: [1, 2, 3, null, 5, 6],
        q: [0, 0, 0, GAP, 0, 0],
        gap: 2 * MIN
    });
    return r.data!;
}

describe('gaps', () => {
    test('the gateway sends where a pen stores at most, and its gap points', () => {
        const d = withHole();
        expect(d.gapAfter).toBe(2 * MIN);
        expect(d.q![3]).toBe(GAP);
    });

    test('the line breaks at a gap and never runs across it', () => {
        const pts = linePoints(withHole(), 0, 2 * DAY + MIN, 2 * DAY + MIN);
        const i = pts.findIndex((p) => p[0] === 4 * MIN);
        expect(pts[i]).toEqual([4 * MIN, null]);
        expect(pts[i - 1]).toEqual([2 * MIN, 3]);
        expect(pts[i + 1]).toEqual([2 * DAY, 5]);
    });

    test('a gap is no bad quality: nothing is shaded', () => {
        expect(badPeriods(withHole(), 2 * DAY + MIN)).toEqual([]);
    });

    test('the trace holds the last value up to the gap, then reads no value', () => {
        const d = withHole();
        // (Not a line towards the value two days later.)
        const before = sampleAt(d, 3 * MIN, true)!;
        expect(before.v).toBe(3);
        expect(before.interpolated).toBe(false);
        const inside = sampleAt(d, DAY, true)!;
        expect(inside.v).toBeNull();
        expect(inside.q).toBe(GAP);
        expect(sampleAt(d, 2 * DAY + 30_000, true)!.interpolated).toBe(true);
    });

    test('a range inside a gap has no data, one that reaches a value has', () => {
        const d = withHole();
        expect(hasDataIn(d, DAY, DAY + 3_600_000)).toBe(false);
        expect(hasDataIn(d, DAY, 2 * DAY)).toBe(true);
        // (A value held into the range from before it.)
        expect(hasDataIn(d, MIN + 1, 3 * MIN)).toBe(true);
        // (Points and bars on stored points draw no value held in: only a stored point in the range counts.)
        expect(hasDataIn(d, 2 * MIN + 1, 4 * MIN - 1)).toBe(true);
        expect(hasPointIn(d, 2 * MIN + 1, 4 * MIN - 1)).toBe(false);
        expect(hasPointIn(d, DAY, DAY + 3_600_000)).toBe(false);
        expect(hasPointIn(d, MIN, 3 * MIN)).toBe(true);
        // (A bad point draws no mark either.)
        const bad: PenData = { mode: 'raw', t: [0, MIN], v: [null, 5], q: [BAD, BAD] };
        expect(hasPointIn(bad, 0, MIN - 1)).toBe(false);
        expect(hasPointIn(bad, 0, MIN)).toBe(true);
    });

    test('a step lane is empty in a gap, not bad', () => {
        const d: PenData = { mode: 'raw', t: [0, 10, 20, 100], v: [1, 0, null, 1], q: [0, 0, GAP, 0] };
        const segs = segments(d, 0, 120, 120);
        expect(segs.map((s) => [s.start, s.end, s.value, s.bad])).toEqual([[0, 10, 1, false], [10, 20, 0, false], [100, 120, 1, false]]);
    });

    test('a calculated pen has the gap of its input', () => {
        const a = withHole();
        const out = calculate('{a} * 2', () => a);
        const k = out.t.indexOf(4 * MIN);
        expect(out.v[k]).toBeNull();
        expect(out.q![k]).toBe(GAP);
        expect(out.v[k + 1]).toBe(10);
    });

    test('a comparison in a gap reads no value', () => {
        expect(compareValueText({ t: 0, v: null, q: GAP, interpolated: false }, { format: '0.0', unit: 'bar' })).toBeNull();
        expect(compareValueText({ t: 0, v: null, q: GAP, interpolated: false }, { discrete: true })).toBe('no data');
    });

    test('live values keep the gap before them, and are themselves never split by spacing', () => {
        const d = withHole();
        // (A live value an hour after the last one: the value held, no gap.)
        const out = appendLive(d, { mode: 'raw', t: [2 * DAY + 61 * MIN], v: [7] }, 0);
        expect(out.gapAfter).toBe(2 * MIN);
        expect(out.q!.filter((x) => x === GAP)).toHaveLength(1);
        expect(out.v[out.v.length - 1]).toBe(7);
    });

    test('live values the history does not have cover a gap it ends on', () => {
        // (Nothing stored for a while before the read: the history ends on a gap, the live values
        // cover that time and stay.)
        const history: PenData = { mode: 'raw', t: [0, MIN, 3 * MIN], v: [1, 2, null], q: [0, 0, GAP], storedUntil: MIN, gapAfter: 2 * MIN };
        const current: PenData = { mode: 'raw', t: [0, MIN, 90_000, 4 * MIN], v: [1, 2, 2.5, 3] };
        const merged = withLiveTail(history, current, 4 * MIN);
        expect(merged.t).toEqual([0, MIN, 90_000, 4 * MIN]);
        expect(merged.q ?? merged.t.map(() => GOOD)).not.toContain(GAP);
    });

    test('bound pens give gapAfter as ms or as text', () => {
        expect(parseDuration(900_000)).toBe(900_000);
        expect(parseDuration('15m')).toBe(900_000);
        expect(parseDuration('2h')).toBe(7_200_000);
        expect(parseDuration('90 s')).toBe(90_000);
        expect(parseDuration('soon')).toBeUndefined();
        expect(parseDuration(-1)).toBeUndefined();
        const T0 = 1_764_000_000_000;
        const H = 3_600_000;
        const [pen] = parseBoundPens([{ id: 'lab', gapAfter: '6h', data: [[T0, 7.1], [T0 + 4 * H, 7.2], [T0 + 2 * DAY, 7.3]] }]);
        expect(pen.gapAfter).toBe(6 * H);
        expect(pen.data.t).toEqual([T0, T0 + 4 * H, T0 + 10 * H, T0 + 2 * DAY]);
        expect(pen.data.q).toEqual([GOOD, GOOD, GAP, GOOD]);
        // (Without it, rows far apart are values holding.)
        expect(parseBoundPens([{ id: 'lab', data: [[T0, 7.1], [T0 + 2 * DAY, 7.3]] }])[0].data.q).toBeUndefined();
    });

    test('a bad row is a break already: no gap point after it', () => {
        const d = markGaps({ mode: 'raw', t: [0, DAY], v: [null, 1], q: [2, 0] }, MIN);
        expect(d.t).toEqual([0, DAY]);
    });
});

test('bars read from the historian\'s own aggregates keep saying so', () => {
    const r = readSeries({ mode: 'raw', t: [0], v: [1], ends: [10], counts: [4], barValue: 'sum', qualityMixed: true });
    expect(r.data?.qualityMixed).toBe(true);
    const exact = readSeries({ mode: 'raw', t: [0], v: [1], ends: [10], counts: [4], barValue: 'sum' });
    expect(exact.data?.qualityMixed).toBeFalsy();
    expect(exact.data?.incomplete).toBeFalsy();
    // (Periods left out for a part the historian gives no aggregate for: said, not a bar of the rest.)
    expect(readSeries({ mode: 'raw', t: [0], v: [1], ends: [10], counts: [4], barValue: 'sum', incomplete: true }).data?.incomplete)
        .toBe(true);
});
