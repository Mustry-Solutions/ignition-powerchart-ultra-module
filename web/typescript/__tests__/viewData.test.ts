import { layoutAxes } from '../chart/axes';
import { CONDITION_GAP, CONDITION_ROW, geometry, TOP } from '../chart/layout';
import type { RenderPen } from '../chart/options';
import { GOOD, PenData, sampleAt, settledAll, UNCERTAIN } from '../chart/series';
import { ChartView, MAX_CAPSULE_COLORS, PALETTE } from '../chart/state';
import {
    brushTimes, capsuleColorRows, capsuleKey, chosenColor, clampWindow, clipTo, headWindows, joinParts, viewAlarms, viewBrushes, viewNotes, viewPens,
    viewBrushReal, viewPlan, viewTraces, withCapsuleColor, movedZoom, NO_ZOOM_BACK, popZoom, pushZoom, viewAxisKey
} from '../chart/viewData';
import { CAPSULE_COLORS } from '../chart/compare';
import { MAX_PICKED } from '../chart/conditions';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 8, 8, 0);
const NOW = T0 + 10 * H;
// Three capsules: 2 h, 1 h, and one still open from T0 + 8 h.
const caps = [{ start: T0, end: T0 + 2 * H }, { start: T0 + 5 * H, end: T0 + 6 * H }, { start: T0 + 8 * H, end: NOW, open: true }];
const chain: ChartView = { mode: 'chain', cond: 'k1', pick: { last: 10 } };
const since: ChartView = { mode: 'capsule', cond: 'k1', pick: { last: 10 } };

/** A line of a value an hour, valued by its hour since T0. */
const hourly = (from: number, to: number): PenData => {
    const t: number[] = [];
    const v: number[] = [];
    for (let x = from; x <= to; x += H) {
        t.push(x);
        v.push((x - T0) / H);
    }
    return { mode: 'raw', t, v };
};

const pen = (over: Partial<RenderPen> = {}): RenderPen => ({ id: 'p1', name: 'Flow', unit: 'm³/h', color: '#2a78d6', dash: 'solid', line: 'linear',
    side: 'left', visible: true, discrete: false, ...over } as RenderPen);

describe('a view\'s plan', () => {
    test('none without a capsule', () => {
        expect(viewPlan(chain, [], NOW, 1000, 'UTC')).toBeNull();
    });

    test('Chain View: a read per closed capsule on its own range along x, the open one left to the live data', () => {
        const plan = viewPlan(chain, caps, NOW, 1000, 'UTC')!;
        expect(plan.windows.map((w) => w.key)).toEqual([capsuleKey(T0), capsuleKey(T0 + 5 * H)]);
        plan.windows.forEach((w, k) => {
            const seg = plan.scale.segments[k];
            expect(w.source).toBe('capsule');
            expect(w.range).toEqual({ start: seg.x0, end: seg.x0 + (seg.end - seg.start) });
            // (Its own time, read with the shift, lands at its place along x.)
            expect(w.range!.start - w.shift).toBe(seg.start);
        });
        // (Each sized by its share of the chain: the 2 h capsule twice as wide as the 1 h one.)
        expect(plan.windows[0].width! / plan.windows[1].width!).toBeCloseTo(2, 1);
    });

    test('Capsule Time: every capsule from the same start, the older ones numbered by age', () => {
        const plan = viewPlan(since, caps, NOW, 1000, 'UTC')!;
        expect(plan.windows.every((w) => w.range!.start === plan.scale.min)).toBe(true);
        expect(plan.windows.map((w) => w.index)).toEqual([1, 0]);
        // (The legend's head: the older ones, newest first; the open one is the pens' own line.)
        expect(headWindows(plan).map((w) => w.key)).toEqual([capsuleKey(T0 + 5 * H), capsuleKey(T0)]);
        expect(headWindows(viewPlan(chain, caps, NOW, 1000, 'UTC')!)).toEqual([]);
    });

    test('a pick of the last one: that one alone', () => {
        const plan = viewPlan({ ...chain, pick: { last: 1 } }, caps, NOW, 1000, 'UTC')!;
        expect(plan.caps).toEqual([caps[2]]);
        expect(plan.windows).toEqual([]);
    });

    test('a zoom: a window within the scale, at least a second wide; the whole scale is none', () => {
        const plan = viewPlan(chain, caps, NOW, 1000, 'UTC')!;
        const s = plan.scale;
        expect(clampWindow(s, null)).toBeNull();
        expect(clampWindow(s, { x0: s.min - H, x1: s.max + H })).toBeNull();
        expect(clampWindow(s, { x0: s.max - 10, x1: s.max + 10 })).toEqual({ x0: s.max - 1000, x1: s.max });
        expect(clampWindow(s, { x0: s.min - H, x1: s.min })).toEqual({ x0: s.min, x1: s.min + H });
    });
});

describe('the pens as a view draws them', () => {
    const plan = viewPlan(chain, caps, NOW, 1000, 'UTC')!;
    const curves = plan.windows.map((w) => ({ key: w.key, label: w.label, tag: w.tag, shift: w.shift, index: w.index, source: 'capsule' as const,
        data: clipTo(hourly(w.range!.start - w.shift - H, w.range!.end - w.shift + H), w.range!.start, w.range!.end, w.shift) }));
    const main = { p1: { data: hourly(T0, NOW) } };

    test('a capsule\'s data cut to its range along x, its last value held to its end', () => {
        const d = clipTo(hourly(T0, T0 + 3 * H), T0 + 0.5 * H, T0 + 2.5 * H);
        expect(d.t[0]).toBe(T0 + 0.5 * H);
        expect(d.t[d.t.length - 1]).toBe(T0 + 2.5 * H);
        expect(d.v[d.v.length - 1]).toBe(2);
        // (A value stored at its very end is the one after it: the one before is held to the end.)
        const e = clipTo(hourly(T0, T0 + 3 * H), T0 + 0.5 * H, T0 + 2 * H);
        expect(e.t[e.t.length - 1]).toBe(T0 + 2 * H);
        expect(e.v[e.v.length - 1]).toBe(1);
        // (Aggregated: its band held the same way.)
        const agg: PenData = { mode: 'agg', t: [T0, T0 + H, T0 + 2 * H], v: [1, 2, 9], min: [0, 1, 8], max: [2, 3, 10] };
        const f = clipTo(agg, T0, T0 + 2 * H);
        expect([f.t, f.v, f.min, f.max]).toEqual([[T0, T0 + H, T0 + 2 * H], [1, 2, 2], [0, 1, 1], [2, 3, 3]]);
        // (A part whose only row is at its end has no value in the capsule.)
        expect(clipTo({ mode: 'raw', t: [T0 + H], v: [5] }, T0, T0 + H).t).toEqual([]);
        // (The rows held in from before and on to the end are said to be drawn only, no value stored there.)
        expect(e.drawnOnly).toEqual([T0 + 0.5 * H, T0 + 2 * H]);
        expect(f.drawnOnly).toEqual([T0 + 2 * H]);
        // (Never held past what a pen's values are known to, moved onto x with them.)
        const known = clipTo({ ...hourly(T0, T0 + 3 * H), heldUntil: T0 + 1.5 * H }, T0 + 10 * H, T0 + 12 * H, 10 * H - 0);
        expect(known.t[known.t.length - 1]).toBe(T0 + 11.5 * H);
        expect(known.heldUntil).toBe(T0 + 11.5 * H);
    });

    test.each([1.5, 2, 4])('a linear pen known through one hour keeps its slope and quality towards a row at %s h', (next) => {
        const a = plan.scale.segments[0].x0;
        const data: PenData = { mode: 'raw', t: [a, a + next * H], v: [0, next], q: [GOOD, UNCERTAIN], heldUntil: a + H };
        const compare = [{ ...curves[0], data }, curves[1]];
        const [p] = viewPens([pen({ compare })], plan, main);
        expect(sampleAt(p.data!, a + H / 2, true)).toMatchObject({ v: 0.5, q: UNCERTAIN });
        expect(p.data!.drawnOnly).toContain(a + H);
        expect(p.data!.t.slice(0, 3)).toEqual([a, a + H, a + H + 1]);
        const [step] = viewPens([pen({ compare, line: 'step' })], plan, main);
        expect(sampleAt(step.data!, a + H / 2, false)).toMatchObject({ v: 0, q: GOOD });
    });

    test('parts joined with a gap where one ends', () => {
        const a: PenData = { mode: 'raw', t: [0, 10], v: [1, 1] };
        const b: PenData = { mode: 'raw', t: [20, 30], v: [2, 2] };
        const d = joinParts([{ data: a, end: 15 }, { data: b, end: 30 }])!;
        expect(d.t).toEqual([0, 10, 16, 20, 30]);
        expect(d.v).toEqual([1, 1, null, 2, 2]);
        expect(joinParts([{ data: undefined, end: 1 }])).toBeUndefined();
        expect(d.heldUntil).toBeUndefined();
        // (A later part without data yet: the line ends with the last part that has some.)
        expect(joinParts([{ data: a, end: 15 }, { data: undefined, end: 30 }])!.heldUntil).toBe(15);
        // (A part known only to a time inside it, a binding's rows: its line breaks there, a gap from then, not carried to its end.)
        const cut = joinParts([{ data: { ...a, heldUntil: 5 }, end: 15 }, { data: b, end: 30 }])!;
        expect(cut.t).toEqual([0, 5, 20, 30]);
        expect(cut.v).toEqual([1, null, 2, 2]);
        // (A row at that time itself, stored there or the hold row clipTo ends the part with: kept, the gap right after it.)
        const at = joinParts([{ data: { mode: 'raw', t: [0, 5], v: [10, 90], heldUntil: 5 }, end: 15 }, { data: b, end: 30 }])!;
        expect(at.t).toEqual([0, 5, 6, 20, 30]);
        expect(at.v).toEqual([10, 90, null, 2, 2]);
        // (A line straight to its next value, known to 40 of the way from 0 at 0 to 80 at 80: it reaches 40 there, a point
        // drawn only, then the gap.)
        const part = clipTo({ mode: 'raw', t: [0, 80], v: [0, 80], heldUntil: 40 }, 0, 90, 0, true);
        const straight = joinParts([{ data: part, end: 90 }, { data: { ...b, t: [100, 110] }, end: 110 }])!;
        expect(straight.t.slice(0, 3)).toEqual([0, 40, 41]);
        expect(straight.v.slice(0, 3)).toEqual([0, 40, null]);
        expect(straight.drawnOnly).toEqual([40]);
        // (Held, not straight: the last row, as before.)
        expect(joinParts([{ data: { mode: 'raw', t: [0, 80], v: [0, 80], heldUntil: 40 }, end: 90 }, { data: b, end: 30 }])!.v.slice(0, 2)).toEqual([0, null]);
    });

    test('Chain View: one line over every capsule, broken at each cut, and no comparison', () => {
        const [p] = viewPens([pen({ data: main.p1.data, compare: curves })], plan, main);
        expect(p.compare).toBeUndefined();
        const d = p.data!;
        // (Every value from inside a capsule, at its place along x.)
        for (let i = 0; i < d.t.length; i++) {
            if (d.v[i] === null) continue;
            const t = plan.scale.toTime(d.t[i]);
            expect(t).not.toBeNull();
            expect(caps.some((c) => t! >= c.start && t! <= c.end)).toBe(true);
        }
        expect(d.v.filter((v) => v === null)).toHaveLength(2);
        // (A capsule whose own read has not come, one that just closed: the chart's own data stands in.)
        const [q] = viewPens([pen({ data: main.p1.data, compare: [] })], plan, main);
        expect(q.data!.t.length).toBeGreaterThan(0);
        expect(q.data!.v.filter((v) => v === null)).toHaveLength(2);
        // (Never slices still read for their quality: what the pen held under them, here nothing (the chart's data is settled).)
        const quick = settledAll({ p1: { data: { ...main.p1.data!, provisional: true }, provisional: { was: undefined } } });
        const [r] = viewPens([pen({ data: quick.p1?.data, compare: [] })], plan, quick);
        expect(r.data).toBeUndefined();
    });

    test('Capsule Time: the open capsule as the line, each older one a curve from the same start', () => {
        const sPlan = viewPlan(since, caps, NOW, 1000, 'UTC')!;
        const sCurves = sPlan.windows.map((w) => ({ key: w.key, label: w.label, tag: w.tag, shift: w.shift, index: w.index, source: 'capsule' as const,
            data: clipTo(hourly(w.range!.start - w.shift, w.range!.end - w.shift), w.range!.start, w.range!.end, w.shift) }));
        const [p] = viewPens([pen({ data: main.p1.data, compare: sCurves })], sPlan, main);
        expect(p.data!.t[0]).toBe(sPlan.scale.min);
        expect(p.data!.v[0]).toBe(8);
        expect(p.compare!.map((c) => [c.key, c.index, c.data.v[0]])).toEqual([[capsuleKey(T0 + 5 * H), 0, 5], [capsuleKey(T0), 1, 0]]);
        // (Each line ends with its capsule, never held on to the end of the longest.)
        const lengths = sPlan.scale.segments.map((g) => g.end - g.start);
        expect(p.data!.heldUntil).toBe(sPlan.scale.min + lengths[lengths.length - 1]);
        expect(p.compare!.map((c) => c.data.heldUntil)).toEqual(lengths.slice(0, -1).reverse().map((l) => sPlan.scale.min + l));
    });

    test('a condition keeps its lane on the view\'s axis; bars per period draw nothing in a view', () => {
        const [c, b, centred] = viewPens([pen({ id: 'k1', condition: { capsules: caps } }), pen({ id: 'b', style: 'bar', data: main.p1.data }),
            pen({ id: 'p1', style: 'bar', data: main.p1.data })], plan, main, (id) => id === 'b');
        expect(c.condition!.capsules.map((x) => [x.start, x.end])).toEqual(plan.scale.segments.map((g) => [g.x0, g.x0 + g.end - g.start]));
        expect(c.data).toBeUndefined();
        expect(b.data).toBeUndefined();
        // (Bars on a pen's stored points are laid as its line is.)
        expect(centred.data?.t.length).toBeGreaterThan(0);
        // (Capsule Time: the viewed condition's capsules from the common start; another condition's none.)
        const since = viewPlan({ ...chain, mode: 'capsule' }, caps, NOW, 1000, 'UTC')!;
        const [v, other] = viewPens([pen({ id: 'k1', condition: { capsules: caps } }), pen({ id: 'k2', condition: { capsules: caps } })], since, main);
        expect(v.condition!.capsules.every((x) => x.start === since.scale.min)).toBe(true);
        expect(other.condition!.capsules).toEqual([]);
        // (No row for either: every capsule starts at the same place.)
        expect([v.condition!.row, other.condition!.row]).toEqual([false, false]);
        expect(c.condition!.row).toBeUndefined();
    });

    test('Capsule Time: each older capsule a solid line in a colour of its own, the same on every pen and none a pen\'s; one chosen kept', () => {
        const sPlan = viewPlan(since, caps, NOW, 1000, 'UTC')!;
        const older = sPlan.windows.map((w) => w.color);
        expect(new Set(older).size).toBe(older.length);
        expect(older.every((c) => c && !PALETTE.includes(c))).toBe(true);
        // (As many as a view shows, none twice, none a pen's default.)
        expect(new Set(CAPSULE_COLORS).size).toBe(MAX_PICKED - 1);
        expect(CAPSULE_COLORS.some((c) => PALETTE.includes(c))).toBe(false);
        const curves = sPlan.windows.map((w) => ({ key: w.key, label: w.label, tag: w.tag, shift: w.shift, index: w.index, source: 'capsule' as const,
            data: clipTo(hourly(w.range!.start - w.shift, w.range!.end - w.shift), w.range!.start, w.range!.end, w.shift) }));
        const [a, b] = viewPens([pen({ data: main.p1.data, compare: curves }), pen({ id: 'p2', color: '#eb6834', data: main.p1.data, compare: curves })], sPlan, main);
        expect([a.color, b.color]).toEqual(['#2a78d6', '#eb6834']);
        expect(a.compare!.map((c) => c.color)).toEqual(b.compare!.map((c) => c.color));
        const chosen = viewPlan(since, caps, NOW, 1000, 'UTC', null, { [String(T0)]: '#123456' })!;
        const [c] = viewPens([pen({ data: main.p1.data, compare: curves })], chosen, main);
        expect(c.color).toBe('#2a78d6');
        expect(c.compare!.find((x) => x.key === capsuleKey(T0))!.color).toBe('#123456');
        // (Chain View: one line in the pen's colour.)
        expect(viewPlan(chain, caps, NOW, 1000, 'UTC')!.windows.every((w) => w.color === undefined)).toBe(true);
    });

    test('the Pens tab\'s colours: each older capsule\'s and whether chosen, the newest the pens\' own; none in Chain View', () => {
        const plan = viewPlan(since, caps, NOW, 1000, 'UTC', null, { [String(T0)]: '#123456' })!;
        const rows = capsuleColorRows(plan, { [String(T0)]: '#123456' });
        expect(rows.get(T0)).toEqual({ color: '#123456', chosen: true });
        expect(rows.get(T0 + 5 * H)).toEqual({ color: plan.windows[1].color, chosen: false });
        expect(rows.get(T0 + 8 * H)).toEqual({ chosen: false, own: true });
        expect(capsuleColorRows(viewPlan(chain, caps, NOW, 1000, 'UTC')!, undefined).size).toBe(0);
    });

    test('a chosen colour is found again while its start moves within what it is known to, or after a finer read; set and reset by one key', () => {
        const rough = { start: T0 + 600_000.5, end: T0 + 2 * H, rough: 900_000 };
        expect(chosenColor({ [String(T0)]: '#123456' }, [rough], rough)).toBe('#123456');
        const plain = { start: T0 + 1000, end: T0 + H };
        expect(chosenColor({ [String(T0)]: '#123456' }, [plain], plain)).toBeUndefined();
        // (A finer read moved its start past that: still its own while after the capsule before it.)
        const before = { start: T0 - 3 * H, end: T0 - H };
        const fine = { start: T0 + 42_000, end: T0 + 2 * H };
        expect(chosenColor({ [String(T0 + 30_000)]: '#123456' }, [before, fine], fine)).toBe('#123456');
        expect(chosenColor({ [String(T0 - 2 * H)]: '#123456' }, [before, fine], fine)).toBeUndefined();
        // (The capsule before is one the view may pick, ticked or not: an unticked one keeps its colour.)
        const b = { start: T0 + 3 * H, end: T0 + 4 * H };
        const c = { start: T0 + 5 * H, end: T0 + 6 * H };
        expect(chosenColor({ [String(b.start)]: '#123456' }, [before, fine, b, c], c)).toBeUndefined();
        // (Its start moved earlier by a finer read, the oldest too: the key within it is still its own.)
        expect(chosenColor({ [String(fine.start + 60_000)]: '#654321' }, [fine], fine)).toBe('#654321');
        // (A capsule that is gone hands its colour to neither neighbour.)
        expect(chosenColor({ [String(b.start)]: '#123456' }, [before, fine, c], c)).toBeUndefined();
        // (Set under its start in whole ms, an older key of it replaced; null takes it away.)
        const set = withCapsuleColor({ [String(T0)]: '#123456', '5': '#000000' }, [rough], rough, '#abcdef', [rough])!;
        expect(set).toEqual({ '5': '#000000', [String(Math.round(rough.start))]: '#abcdef' });
        expect(withCapsuleColor(set, [rough], rough, null, [rough])).toEqual({ '5': '#000000' });
        expect(withCapsuleColor({ [String(T0)]: '#123456' }, caps, caps[0], null, caps)).toBeUndefined();
        // (Past what a chart keeps, only those of the capsules shown.)
        const many: Record<string, string> = {};
        for (let i = 0; i < MAX_CAPSULE_COLORS; i++) many[String(i)] = '#111111';
        expect(Object.keys(withCapsuleColor(many, caps, caps[1], '#222222', caps)!)).toEqual([String(T0 + 5 * H)]);
    });

    test('a capsule true since before the range is in neither view: its start moves with a live range', () => {
        const cut = [{ start: T0 - H, end: T0, before: true as const }, ...caps];
        expect(viewPlan(since, cut, NOW, 1000, 'UTC')!.caps).toEqual(viewPlan(since, caps, NOW, 1000, 'UTC')!.caps);
        expect(viewPlan(since, [cut[0]], NOW, 1000, 'UTC')).toBeNull();
    });

    test('Capsule Time: a brush over the newest capsule, from before it to after it, is that capsule; over an older one, hidden', () => {
        const closed = caps.slice(0, 2);
        const plan = viewPlan(since, closed, NOW, 1000, 'UTC')!;
        const [b] = viewBrushes([{ start: T0 + 4.9 * H, end: T0 + 6.1 * H }], plan.scale)!;
        expect(b).toEqual({ start: plan.scale.min, end: plan.scale.min + H });
        // (x stands for the newest capsule's times: one over an older capsule would say them beside its numbers.)
        const [old] = viewBrushes([{ start: T0 - 0.1 * H, end: T0 + 2.1 * H }], plan.scale)!;
        expect(old.end).toBeLessThan(plan.scale.min);
    });

    test('a brush the view does not show is said by its own times; in Capsule Time its length is its one capsule\'s', () => {
        const plan = viewPlan(since, caps, NOW, 1000, 'UTC')!;
        const own = { start: T0 - 5 * H, end: T0 - 4 * H };
        expect(viewBrushReal(plan, { start: plan.scale.min - 2, end: plan.scale.min - 1 }, own)).toEqual({ brush: own, ms: H, hidden: true });
        const r = viewBrushReal(plan, { start: plan.scale.min, end: plan.scale.min + 600_000 }, undefined)!;
        expect(r.ms).toBe(600_000);
        expect(r.brush.end - r.brush.start).toBe(600_000);
    });

    test('a plot width that changes moves no capsule along Chain View\'s x, so their reads stay', () => {
        const a = viewPlan(chain, caps, NOW, 1000, 'UTC')!;
        const b = viewPlan(chain, caps, NOW, 1371, 'UTC')!;
        expect(b.windows.map((w) => [w.key, w.shift, w.range])).toEqual(a.windows.map((w) => [w.key, w.shift, w.range]));
    });
});

describe('what is laid on a view\'s scale', () => {
    const s = viewPlan(chain, caps, NOW, 1000, 'UTC')!.scale;

    test('traces in a capsule, none in a cut', () => {
        expect(viewTraces([T0 + H, T0 + 3 * H], s)).toEqual([T0 + H]);
    });

    test('a note in a cut is left out; a range note is cut to what the view shows', () => {
        const notes = viewNotes([{ id: 'a', t: T0 + 3 * H, text: 'cut' }, { id: 'b', t: T0 + H, t2: T0 + 5.5 * H, text: 'range' }] as never, s);
        expect(notes.map((n) => n.id)).toEqual(['b']);
        expect(notes[0].t).toBe(T0 + H);
        expect(notes[0].t2).toBe(s.toX(T0 + 5.5 * H));
    });

    test('an alarm across a cut keeps its place on both sides', () => {
        const [a] = viewAlarms([{ active: T0 + H, clear: T0 + 5.5 * H } as never], s, NOW);
        expect(a.active).toBe(T0 + H);
        expect(a.clear).toBe(s.toX(T0 + 5.5 * H));
    });

    test('a brush drawn across a cut is real times inside the capsules, and laid back where it was', () => {
        const x0 = s.toX(T0 + H)!;
        const x1 = s.toX(T0 + 5.5 * H)!;
        expect(brushTimes(s, x0, x1)).toEqual({ start: T0 + H, end: T0 + 5.5 * H });
        expect(brushTimes(s, s.cuts[0].x0 + 1, s.cuts[0].x1 - 1)).toBeNull();
        expect(viewBrushes([{ id: 'b1', start: T0 + H, end: T0 + 5.5 * H }] as never, s)![0]).toMatchObject({ start: x0, end: x1 });
    });

    test('Capsule Time: a brush reaching past the newest capsule\'s end ends with it', () => {
        const sc = viewPlan(since, [{ start: T0, end: T0 + 2 * H }, { start: T0 + 5 * H, end: T0 + 6 * H }], NOW, 1000, 'UTC')!.scale;
        expect(brushTimes(sc, sc.min + 0.5 * H, sc.min + 1.5 * H)).toEqual({ start: T0 + 5.5 * H, end: T0 + 6 * H });
    });
});

describe('Back in a view', () => {
    const plan = viewPlan(chain, caps, NOW, 1000, 'UTC')!;
    const axis = viewAxisKey(plan);
    const w1 = { x0: T0, x1: T0 + H };
    const w2 = { x0: T0, x1: T0 + 0.5 * H };

    test('goes back through the zooms made on this axis, one wheel turn as one', () => {
        let b = pushZoom(NO_ZOOM_BACK, axis, null, w1, false);
        b = pushZoom(b, axis, w1, w2, false);
        // (Notches of one wheel turn: one step back.)
        b = pushZoom(b, axis, w2, { x0: T0, x1: T0 + 0.4 * H }, false);
        b = pushZoom(b, axis, { x0: T0, x1: T0 + 0.4 * H }, { x0: T0, x1: T0 + 0.3 * H }, true);
        // (A zoom that leaves the window as it was is none.)
        b = pushZoom(b, axis, w1, { ...w1 }, false);
        const p1 = popZoom(b, axis)!;
        expect(p1.window).toEqual(w2);
        const p2 = popZoom(p1.back, axis)!;
        expect(p2.window).toEqual(w1);
        expect(popZoom(p2.back, axis)!.window).toBeNull();
    });

    test('a zoom and its Back keep their real times as the capsules are laid out anew', () => {
        const from = plan.scale;
        // (The same capsules, a wider cut: the second one further along x.)
        const to = { ...from, toX: (t: number) => { const x = from.toX(t); return x === null ? null : t >= caps[1].start ? x + H : x; },
            toTime: (x: number) => (x >= from.segments[1].x0 + H ? from.toTime(x - H) : from.toTime(x)),
            segments: from.segments.map((g, k) => (k >= 1 ? { ...g, x0: g.x0 + H } : g)), max: from.max + H };
        const w = { x0: from.segments[1].x0, x1: from.segments[1].x0 + 0.5 * H };
        const moved = movedZoom(w, { axis, stack: [null, w] }, from, to);
        expect(moved.window).toEqual({ x0: w.x0 + H, x1: w.x1 + H });
        expect(moved.back.stack).toEqual([null, { x0: w.x0 + H, x1: w.x1 + H }]);
    });

    test('takes no zoom of another axis: another pick, or the capsules moved', () => {
        const b = pushZoom(NO_ZOOM_BACK, axis, null, w1, false);
        const other = viewAxisKey(viewPlan({ ...chain, pick: { last: 1 } }, caps, NOW, 1000, 'UTC')!);
        expect(popZoom(b, other)).toBeNull();
        // (The open capsule growing is the same axis.)
        expect(viewAxisKey(viewPlan(chain, caps, NOW + H, 1000, 'UTC')!)).toBe(axis);
    });
});

describe('a view\'s line through its capsules', () => {
    test('Chain View keeps where the last capsule\'s pen is known to', () => {
        const d = joinParts([{ data: { mode: 'raw', t: [0, 10], v: [1, 1] }, end: 15 }, { data: { mode: 'raw', t: [20, 25], v: [2, 2], heldUntil: 25 }, end: 30 }])!;
        expect(d.heldUntil).toBe(25);
    });

    test('changes reduced to two per slice stay so in a capsule\'s part and the line through them (no Count of rows)', () => {
        const reduced: PenData = { mode: 'raw', t: [T0, T0 + H, T0 + 2 * H], v: [0, 1, 0], reduced: true };
        expect(clipTo(reduced, T0, T0 + 2 * H).reduced).toBe(true);
        expect(clipTo(hourly(T0, T0 + 3 * H), T0, T0 + 2 * H).reduced).toBeUndefined();
        expect(joinParts([{ data: clipTo(reduced, T0, T0 + H), end: T0 + H }, { data: hourly(T0 + 2 * H, T0 + 3 * H), end: T0 + 3 * H }])!.reduced).toBe(true);
        // (A read cut short, or live values skipped: the part says so too, so its Count is "at least".)
        const cut: PenData = { ...hourly(T0, T0 + 3 * H), truncated: true };
        const skipped: PenData = { ...hourly(T0, T0 + 3 * H), overrun: true };
        expect(clipTo(cut, T0, T0 + 2 * H).truncated).toBe(true);
        expect(clipTo(skipped, T0, T0 + 2 * H).overrun).toBe(true);
        const joined = joinParts([{ data: clipTo(cut, T0, T0 + H), end: T0 + H }, { data: clipTo(skipped, T0 + H, T0 + 2 * H), end: T0 + 2 * H }])!;
        expect(joined.truncated && joined.overrun).toBe(true);
    });

    test('Capsule Time: past every capsule, where only a longer reference reaches, x is no time of the chart\'s', () => {
        const ref = { name: 'Golden', start: T0 - 30 * H, end: T0 - 24 * H };
        const plan = viewPlan({ ...since, refs: [ref] }, caps.slice(0, 2), NOW, 1000, 'UTC')!;
        // (The longest capsule is 2 h; the reference 6 h.)
        expect(plan.scale.max - plan.scale.min).toBe(6 * H);
        // (No note, alarm or trace of the chart at a time after the newest capsule lands there.)
        expect(plan.scale.toTime(plan.scale.min + 3 * H)).toBeNull();
        expect(plan.scale.toX(T0 + 5 * H + 3 * H)).toBeNull();
        // (Within the capsules, as before.)
        expect(plan.scale.toTime(plan.scale.min + 0.5 * H)).toBe(T0 + 5.5 * H);
    });
});

describe('conditions in the layout', () => {
    test('a thin row each above the plots, which start below them', () => {
        const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'left', visible: true, discrete: false, data: hourly(T0, NOW) }], T0, NOW, false, {});
        const plain = geometry(800, 400, layout);
        const g = geometry(800, 400, layout, 0, undefined, 2);
        expect(plain.conditions).toEqual([]);
        expect(g.conditions.map((r) => [r.top, r.height])).toEqual([[TOP + CONDITION_GAP, CONDITION_ROW],
            [TOP + 2 * CONDITION_GAP + CONDITION_ROW, CONDITION_ROW]]);
        expect(g.plots[0].top).toBe(plain.plots[0].top + 2 * (CONDITION_ROW + CONDITION_GAP) + CONDITION_GAP);
        expect(g.conditions[0].width).toBe(g.plotWidth);
    });
});
