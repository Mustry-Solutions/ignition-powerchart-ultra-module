import { capsulesOf, capsuleSteps, durationText, pickedCapsules, pickOf, togglePick } from '../chart/conditions';
import { BAD, GAP, PenData } from '../chart/series';

const MIN = 60_000;
const none = { minMs: 0, bridgeMs: 0 };

describe('a condition\'s periods (capsules)', () => {
    test('over raw data: from the point it turns true to the point it turns false', () => {
        const d: PenData = { mode: 'raw', t: [0, 10, 20, 30, 40], v: [0, 1, 1, 0, 1] };
        expect(capsulesOf(d, none, 50)).toEqual([{ start: 10, end: 30 }, { start: 40, end: 50, after: true }]);
        // (Live, the last still true is open: it grows as values come.)
        expect(capsulesOf(d, none, 50, true)[1]).toEqual({ start: 40, end: 50, open: true });
    });

    test('a row at the range\'s end that is still true turns the period false nowhere; one that is false does', () => {
        expect(capsulesOf({ mode: 'raw', t: [0, 10, 20], v: [0, 1, 1] }, none, 20)).toEqual([{ start: 10, end: 20, after: true }]);
        expect(capsulesOf({ mode: 'raw', t: [0, 10, 20], v: [0, 1, 0] }, none, 20)).toEqual([{ start: 10, end: 20 }]);
        // (A bad value or a gap there: no value known, so not turned false either.)
        expect(capsulesOf({ mode: 'raw', t: [0, 10, 20], v: [0, 1, null], q: [0, 0, GAP] }, none, 20)).toEqual([{ start: 10, end: 20, after: true, unsure: true }]);
        expect(capsulesOf({ mode: 'raw', t: [0, 10, 20], v: [0, 1, 0], q: [0, 0, BAD] }, none, 20)).toEqual([{ start: 10, end: 20, after: true, unsure: true }]);
    });

    test('bad values and gaps are no part of a period', () => {
        const d: PenData = { mode: 'raw', t: [0, 10, 20, 30], v: [1, 1, null, 1], q: [0, 2, GAP, 0] };
        expect(capsulesOf(d, none, 40)).toEqual([{ start: 0, end: 10, unsure: true }, { start: 30, end: 40, after: true, unsure: true }]);
    });

    test('a period that turns true after a time of no value, or ends in one, turned at a time not known', () => {
        // (True at 10, unreadable at 15, first known false at 20: it ended somewhere from 15 to 20.)
        const d: PenData = { mode: 'raw', t: [0, 10, 15, 20, 30, 40], v: [0, 1, null, 0, 1, 0], q: [0, 0, BAD, 0, 0, 0] };
        expect(capsulesOf(d, none, 50)).toEqual([{ start: 10, end: 15, unsure: true }, { start: 30, end: 40 }]);
        // (A gap before it turns true: when it did is not known either.)
        const g: PenData = { mode: 'raw', t: [0, 10, 20, 30], v: [0, null, 1, 0], q: [0, GAP, 0, 0] };
        expect(capsulesOf(g, none, 40)).toEqual([{ start: 20, end: 30, unsure: true }]);
        // (Bridged over the bad value: its edges are its own, known.)
        expect(capsulesOf({ mode: 'raw', t: [0, 10, 15, 20, 30], v: [0, 1, null, 1, 0], q: [0, 0, BAD, 0, 0] }, { minMs: 0, bridgeMs: 10 }, 40))
            .toEqual([{ start: 10, end: 30 }]);
    });

    test('gaps under the bridge are joined first, then periods under the minimum left out', () => {
        const d: PenData = { mode: 'raw', t: [0, 1, 2, 3, 4, 10, 11], v: [1, 0, 1, 0, 0, 1, 0].map((x) => x) };
        const t = d.t.map((x) => x * MIN);
        const data = { ...d, t };
        expect(capsulesOf(data, { minMs: 0, bridgeMs: 2 * MIN }, 12 * MIN)).toEqual([{ start: 0, end: 3 * MIN }, { start: 10 * MIN, end: 11 * MIN }]);
        expect(capsulesOf(data, { minMs: 2 * MIN, bridgeMs: 2 * MIN }, 12 * MIN)).toEqual([{ start: 0, end: 3 * MIN }]);
    });

    test('over aggregated data: a slice inside when its min and max both meet it, outside when neither, an edge when they straddle', () => {
        // Slices of a minute: out, edge, in, in, edge, out.
        const d: PenData = { mode: 'agg', t: [0, 1, 2, 3, 4, 5].map((x) => x * MIN), v: [0, 0.5, 1, 1, 0.5, 0],
            min: [0, 0, 1, 1, 0, 0], max: [0, 1, 1, 1, 1, 0] };
        const caps = capsulesOf(d, none, 6 * MIN);
        // (Each edge to within its slice: the half on the side of the inside.)
        expect(caps).toEqual([{ start: 1.5 * MIN, end: 4.5 * MIN, rough: 0.5 * MIN }]);
    });

    test('an edge slice alone is the middle of it', () => {
        const d: PenData = { mode: 'agg', t: [0, MIN, 2 * MIN], v: [0, 0.5, 0], min: [0, 0, 0], max: [0, 1, 0] };
        expect(capsulesOf(d, none, 3 * MIN)).toEqual([{ start: 1.25 * MIN, end: 1.75 * MIN, rough: 0.5 * MIN }]);
    });

    test('as steps: 1 inside, 0 outside, an open period without its end', () => {
        expect(capsuleSteps([{ start: 10, end: 20 }, { start: 30, end: 40, open: true }], 0))
            .toEqual({ mode: 'raw', t: [0, 10, 20, 30], v: [0, 1, 0, 1] });
        expect(capsuleSteps([{ start: 0, end: 5 }], 0)).toEqual({ mode: 'raw', t: [0, 5], v: [1, 0] });
        expect(capsuleSteps([], 7)).toEqual({ mode: 'raw', t: [7], v: [0] });
    });
});

describe('the capsules a view shows', () => {
    const caps = Array.from({ length: 30 }, (_, i) => ({ start: i * 100, end: i * 100 + 50 }));

    test('the last few, or those ticked, at most 20', () => {
        expect(pickedCapsules(caps, { last: 3 }).map((c) => c.start)).toEqual([2700, 2800, 2900]);
        expect(pickedCapsules(caps, { last: 99 })).toHaveLength(20);
        expect(pickedCapsules(caps, { starts: [100, 500, 12345] }).map((c) => c.start)).toEqual([100, 500]);
        // (A finer read moved a ticked one's start: found again after the capsule before it ended.)
        const finer = caps.map((c) => (c.start === 500 ? { ...c, start: 512 } : c));
        expect(pickedCapsules(finer, { starts: [500] }).map((c) => c.start)).toEqual([512]);
        expect(pickedCapsules(finer, { starts: [440] }).map((c) => c.start)).toEqual([400]);
        // (A ticked capsule that is gone hands its tick to neither neighbour.)
        const gone = caps.filter((c) => c.start !== 500);
        expect(pickedCapsules(gone, { starts: [500] })).toEqual([]);
    });

    test('a tick from the last few keeps them and adds or takes one', () => {
        const p = togglePick(caps, { last: 3 }, 100);
        expect(p).toEqual({ starts: [100, 2700, 2800, 2900] });
        expect(togglePick(caps, p, 2800)).toEqual({ starts: [100, 2700, 2900] });
    });

    test('a pick from a link is read safely', () => {
        expect(pickOf({ last: 5 })).toEqual({ last: 5 });
        expect(pickOf('x')).toEqual({ last: 10 });
        expect(pickOf({ starts: [3, 'x', 1] })).toEqual({ starts: [1, 3] });
    });

    test('durations in words', () => {
        expect(durationText(45_000)).toBe('45 s');
        expect(durationText(12 * MIN)).toBe('12 min');
        expect(durationText(147 * MIN)).toBe('2 h 27 min');
        expect(durationText((3 * 24 + 4) * 60 * MIN)).toBe('3 d 4 h');
    });
});

describe('ticked capsules', () => {
    const { pickedCapsules, togglePick } = require('../chart/conditions') as typeof import('../chart/conditions');
    const caps = [{ start: 1000, end: 2000 }, { start: 5000, end: 6000, rough: 300 }];
    test('a ticked start picks the capsule it falls in, also once its start moved', () => {
        expect(pickedCapsules(caps, { starts: [1000] })).toEqual([caps[0]]);
        // (Read finer: the capsule now starts at 1200, the tick at 1000 falls in its rough edge only when it has one.)
        expect(pickedCapsules([{ start: 1200, end: 2000 }], { starts: [1000] })).toEqual([]);
        expect(pickedCapsules([{ start: 1200, end: 2000, rough: 300 }], { starts: [1000] })).toHaveLength(1);
        expect(pickedCapsules(caps, { starts: [5500] })).toEqual([caps[1]]);
    });
    test('unticking keeps the others by their starts now', () => {
        expect(togglePick(caps, { starts: [1000, 5000] }, 1000)).toEqual({ starts: [5000] });
    });
});
