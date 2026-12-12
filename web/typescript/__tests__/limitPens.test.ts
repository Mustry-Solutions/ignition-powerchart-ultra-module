import { beyondTime, brushGroups } from '../chart/brushStats';
import { penDependencies } from '../chart/calc';
import type { PenData } from '../chart/series';
import {
    Limit, limitAt, limitConflicts, limitExcursions, limitPenIds, limitsOf, limitTimePieces, limitValuesIn, LIMIT_INK, levelsAt,
    limitBreach, periodLevels, resolveLimits, stepsOf, stepTimes, unitsAgree, withPenLevels
} from '../chart/limits';
import { limitDrawing, limitSeries } from '../chart/limitSeries';
import type { RenderPen } from '../chart/options';
import { newPenId, normalizeState } from '../chart/state';

/** A Hi that follows a setpoint: 10 from 0, 20 from 100, none from 200 (a gap), 15 from 300. */
const steps: Array<[number, number | null]> = [[0, 10], [100, 20], [200, null], [300, 15]];
const hi: Limit = { level: 'hi', value: 15, typed: false, pen: 'p2', penName: 'Setpoint', steps };

describe('a limit that follows a pen', () => {
    test('is kept per level by the pen\'s id, before a typed value, and only while the limits are on', () => {
        expect(limitsOf({ hi: 5, pens: { hi: 'p2', lo: '', hihi: 7 } })).toEqual({ hi: 5, pens: { hi: 'p2' } });
        expect(limitPenIds({ limits: { pens: { hi: 'p2', lo: 'p2', hihi: 'p3' } } })).toEqual(['p2', 'p3']);
        expect(limitPenIds({ limits: { off: true, pens: { hi: 'p2' } } })).toEqual([]);
        const r = resolveLimits({ hi: 5, lo: 1, pens: { hi: 'p2' } }, undefined)!;
        expect(r.levels.map((l) => l.level)).toEqual(['lo']);
        expect(r.fromPens).toEqual({ hi: 'p2' });
        // (Laid on from the pen's values, its latest as its value; a pen with none is not drawn.)
        const laid = withPenLevels(r, (id) => (id === 'p2' ? { name: 'Setpoint', steps } : undefined));
        expect(laid.levels.map((l) => [l.level, l.value, l.penName])).toEqual([['hi', 15, 'Setpoint'], ['lo', 1, undefined]]);
        expect(withPenLevels(r, () => ({ name: 'Empty', steps: [[0, null]] })).levels.map((l) => l.level)).toEqual(['lo']);
        expect(withPenLevels(r, () => undefined).levels.map((l) => l.level)).toEqual(['lo']);
    });

    test('takes a pen\'s values as steps: a run of one value once, bad quality and gaps none, held to where the pen is', () => {
        expect(stepsOf({ t: [0, 10, 20, 30, 40], v: [5, 5, 'x', 7, 8], q: [0, 0, 0, 2, 0] }))
            .toEqual([[0, 5], [20, null], [40, 8]]);
        expect(stepsOf({ t: [0, 10], v: [5, 6], heldUntil: 25 })).toEqual([[0, 5], [10, 6], [25, null]]);
        // (A row after where the binding answered for, kept for the line's way there, holds nothing.)
        expect(stepsOf({ t: [0, 10, 30], v: [5, 6, 9], heldUntil: 25 })).toEqual([[0, 5], [10, 6], [25, null]]);
        // (A value stored at heldUntil itself: known there, unknown from right after.)
        expect(stepsOf({ t: [0, 25], v: [5, 30], heldUntil: 25 })).toEqual([[0, 5], [25, 30], [26, null]]);
        // (Read from a historian at 20: known to then, also with a planned row of the binding's after it, nor past heldUntil.)
        expect(stepsOf({ t: [0, 10, 30], v: [5, 6, 9] }, 20)).toEqual([[0, 5], [10, 6], [20, null]]);
        expect(stepsOf({ t: [0, 10], v: [5, 6], heldUntil: 15 }, 20)).toEqual([[0, 5], [10, 6], [15, null]]);
    });

    test('has its value at each moment: none before its first, none in a gap', () => {
        expect([-1, 0, 99, 100, 250, 300, 1e9].map((t) => limitAt(hi, t))).toEqual([null, 10, 10, 20, null, 15, 15]);
        expect(levelsAt([hi], 50)[0].value).toBe(10);
        expect(levelsAt([hi], 250)).toEqual([]);
        expect(stepTimes([hi], 50, 350)).toEqual([50, 100, 200, 300, 350]);
        // (The axis takes in its lowest and highest in the range, the one held at its start too.)
        expect(limitValuesIn([hi], 50, 150)).toEqual([10, 20]);
        expect(limitValuesIn([hi], 120, 180)).toEqual([20]);
    });

    test('is never out of order as a whole with the levels around it', () => {
        const lo: Limit = { level: 'lo', value: 18, typed: true };
        expect(limitConflicts([hi, lo])).toEqual([]);
    });

    test('marks the line beyond it at each moment: the shape steps with it, starts or ends where it steps past the line', () => {
        // A line at 12: beyond Hi 10, inside once it steps to 20 at 100, none from 200, inside 15 from 300.
        const x = limitExcursions([[0, 12], [150, 12], [400, 12]], [hi]);
        expect(x).toEqual([{ level: 'hi', points: [[0, 10], [0, 12], [100, 12], [100, 10]], line: [[0, 12], [100, 12]] }]);
        // A line climbing through a limit that steps up while it is beyond: one shape, its edge on the limit stepping.
        const y = limitExcursions([[0, 0], [50, 30], [150, 30]], [{ ...hi, steps: [[0, 10], [100, 20]] }]);
        expect(y).toHaveLength(1);
        expect(y[0].line[0][0]).toBeCloseTo(50 / 3);
        expect(y[0].points.slice(-3)).toEqual([[150, 20], [100, 20], [100, 10]]);
    });

    test('colours the line by its times, where it is beyond the limit as it was then', () => {
        const pieces = limitTimePieces([[0, 12], [150, 12], [400, 12]], [hi]);
        expect(pieces).toEqual([{ gte: 0, lte: 100, color: LIMIT_INK.hi }]);
        // (A crossing inside a segment cuts it there.)
        expect(limitTimePieces([[0, 0], [100, 20]], [{ ...hi, steps: [[0, 10]] }])).toEqual([{ gte: 50, lte: 100, color: LIMIT_INK.hi }]);
    });

    test('is drawn as its steps over the plot, its bands with them, and labelled with its pen and its value at the left end', () => {
        const pen: RenderPen = { id: 'p1', name: 'Flow', unit: '%', color: '#1f77b4', dash: 'solid', visible: true, discrete: false, line: 'linear' };
        const lim = { levels: [hi], draw: 'both' as const, outside: true };
        const d = limitDrawing(pen, lim, { min: 0, max: 100 }, 200, false, 0, { start: 50, end: 350 });
        expect(d.lines.map((l) => l.value)).toEqual([10]);
        expect(d.labels[0].texts[0]).toContain('{c|(Setpoint)} 10');
        expect(d.bands).toEqual([
            { level: 'hi', from: 10, to: 100, t0: 50, t1: 100 },
            { level: 'hi', from: 20, to: 100, t0: 100, t1: 200 },
            { level: 'hi', from: 15, to: 100, t0: 300, t1: 350 }
        ]);
        const [shapes] = limitSeries(pen, d, { min: 0, max: 100, plot: 0 }, 0, 50);
        expect(shapes).toMatchObject({ clip: true, pcuLimits: { stepped: 1 } });
        const api = { coord: ([t, v]: [number, number]) => [t, 200 - (v / 100) * 200] };
        const drawn = (shapes.renderItem as (p: unknown, a: unknown) => { children: any[] })({ coordSys: { x: 50, y: 0, width: 300, height: 200 } }, api);
        const lines = drawn.children.filter((c) => c.type === 'polyline');
        // (Two runs: up to the gap, and after it.)
        expect(lines).toHaveLength(2);
        expect(lines[0].shape.points.map((p: number[]) => p[0])).toEqual([50, 100, 100, 200]);
        expect(lines[1].shape.points.map((p: number[]) => p[0])).toEqual([300, 350]);
    });
});

describe('a bar per period against a level that follows a pen', () => {
    test('at its start, or where the level is first known within its period (a period cut by the chart\'s start)', () => {
        const at = (levels: Limit[], from: number, to: number) => periodLevels(levels, from, to).map((l) => [l.level, l.value]);
        expect(at([hi], 50, 150)).toEqual([['hi', 10]]);
        // (Known only from 0: a period from -60 is held against it from there.)
        expect(at([hi], -60, 40)).toEqual([['hi', 10]]);
        // (In a gap, known again within the period: from there.)
        expect(at([hi], 250, 350)).toEqual([['hi', 15]]);
        // (Not known within the period at all: none.)
        expect(at([hi], -200, -100)).toEqual([]);
        // (A typed level is known everywhere.)
        expect(at([{ level: 'lo', value: 1, typed: true }], -60, 40)).toEqual([['lo', 1]]);
        // (Each at its own moment: a Lo known only from 10 never moves a Hi known at the start, which steps to 40 at 5.)
        const hiAt = { level: 'hi' as const, value: 10, typed: false, steps: [[0, 10], [5, 40]] as Array<[number, number | null]> };
        const loLater = { level: 'lo' as const, value: 0, typed: false, steps: [[10, 0]] as Array<[number, number | null]> };
        expect(at([hiAt, loLater], 0, 60)).toEqual([['hi', 10], ['lo', 0]]);
        expect(limitBreach(20, periodLevels([hiAt, loLater], 0, 60))?.level).toBe('hi');
    });
});

describe('the pen a limit follows', () => {
    test('is read while the pen whose limit it is shows, hidden or not', () => {
        const pens = [{ id: 'p1', kind: 'tag', visible: true, limits: { pens: { hi: 'p2' } } }, { id: 'p2', kind: 'tag', visible: false },
            { id: 'p3', kind: 'tag', visible: false, limits: { pens: { hi: 'p4' } } }, { id: 'p4', kind: 'tag', visible: false }];
        expect([...penDependencies(pens)].sort()).toEqual(['p1', 'p2']);
        // (An export's file holds no limits: it reads no pen a level follows.)
        expect([...penDependencies(pens, [], { limits: false })]).toEqual(['p1']);
    });

    test('keeps its id from a link, follows a pen given a new one, and its id is never given to another pen', () => {
        const s = normalizeState({
            pens: [{ id: 'p1', kind: 'tag', path: '[default]A', limits: { pens: { hi: 'x-2', lo: 'p1', lolo: 'p9' } } },
                { id: 'x-2', kind: 'tag', path: '[default]B' }]
        }, 0);
        const b = s.pens[1].id;
        // (Its own id and one of no pen's form left out.)
        expect(s.pens[0].limits?.pens).toEqual({ hi: b, lolo: 'p9' });
        expect(newPenId(s.pens)).not.toBe('p9');
        // (Nor while its limits are off: switched on again, they follow the pen removed, not a new one given its id.)
        const three = normalizeState({ pens: [{ id: 'p1', kind: 'tag', path: '[default]A', limits: { pens: { hi: 'p3' } } },
            { id: 'p2', kind: 'tag', path: '[default]B' }, { id: 'p3', kind: 'tag', path: '[default]C' }] }, 0);
        // (Switched off in the editor: the levels and the pens they follow stay with it.)
        three.pens[0] = { ...three.pens[0], limits: { ...three.pens[0].limits, off: true as const } };
        expect(three.pens[0].limits).toEqual({ off: true, pens: { hi: 'p3' } });
        // (p3 removed, as the editor does: the level keeps naming it.)
        expect(newPenId(three.pens.filter((p) => p.id !== 'p3'))).toBe('p4');
    });
});

describe('the time beyond a limit that follows a pen', () => {
    test('is against the limit at each moment, held or straight to where the line crosses it', () => {
        // (A held 18: beyond the Hi of 10 until 100, inside the 20 after it, no limit 200 to 300, beyond 15 after.)
        const held: PenData = { mode: 'raw', t: [0], v: [18] };
        expect(beyondTime(held, 0, 400, [hi], false)).toEqual({ ms: 100 + 100, worst: 'hi', unknown: 100, judged: 300 });
        // (Straight from 0 at 0 to 40 at 400: at or under 10 to 100, under the 20 to 200, no limit to 300, above the 15 after.)
        const ramp: PenData = { mode: 'raw', t: [0, 400], v: [0, 40] };
        expect(beyondTime(ramp, 0, 400, [hi], true).ms).toBeCloseTo(100);
        // (A constant Hi and Lo: above the one, below the other, a bad value none.)
        const levels: Limit[] = [{ level: 'hi', value: 10, typed: true }, { level: 'lo', value: 0, typed: true }, { level: 'hihi', value: 20, typed: true }];
        const d: PenData = { mode: 'raw', t: [0, 10, 20, 30], v: [25, 5, -5, 12], q: [0, 0, 0, 2] };
        expect(beyondTime(d, 0, 40, levels, false)).toMatchObject({ ms: 20, worst: 'hihi', unknown: 0 });
        expect(beyondTime({ mode: 'raw', t: [0], v: [5] }, 0, 40, levels, false)).toEqual({ ms: 0, worst: null, unknown: 0, judged: 40 });
        // (Levels that cross, a Hi of 80 that follows a pen under a Lo of 90: a value of 85 is beyond, its time once.)
        const crossed: Limit[] = [{ level: 'hi', value: 80, typed: false, steps: [[0, 80]] }, { level: 'lo', value: 90, typed: true }];
        expect(beyondTime({ mode: 'raw', t: [0], v: [85] }, 0, 10_000, crossed, false).ms).toBe(10_000);
        // (A Hi and a Lo of one value: only a value off it is beyond, never one on it.)
        const met: Limit[] = [{ level: 'hi', value: 50, typed: false, steps: [[0, 50]] }, { level: 'lo', value: 50, typed: true }];
        expect(beyondTime({ mode: 'raw', t: [0], v: [50] }, 0, 60_000, met, false).ms).toBe(0);
        expect(beyondTime({ mode: 'raw', t: [0], v: [51] }, 0, 60_000, met, false).ms).toBe(60_000);
        // (A typed Hi of 80 above a HiHi of 50 that follows a pen: 90 is beyond both, and the outermost by value is the
        // Hi, as the x-trace names it; 60 beyond the HiHi alone; over both, the one past more levels.)
        const swapped: Limit[] = [{ level: 'hi', value: 80, typed: true }, { level: 'hihi', value: 50, typed: false, steps: [[0, 50]] }];
        expect(limitBreach(90, swapped)?.level).toBe('hi');
        expect(beyondTime({ mode: 'raw', t: [0], v: [90] }, 0, 60_000, swapped, false).worst).toBe('hi');
        expect(beyondTime({ mode: 'raw', t: [0], v: [60] }, 0, 60_000, swapped, false).worst).toBe('hihi');
        expect(beyondTime({ mode: 'raw', t: [0, 30_000], v: [60, 90] }, 0, 60_000, swapped, false).worst).toBe('hi');
        // (Levels that cross, a Hi of 50 under a Lo of 80 and a LoLo of 70: 60 is above the Hi as the x-trace names it.)
        const across: Limit[] = [{ level: 'hi', value: 50, typed: false, steps: [[0, 50]] }, { level: 'lo', value: 80, typed: true },
            { level: 'lolo', value: 70, typed: true }];
        expect(limitBreach(60, across)?.level).toBe('hi');
        expect(beyondTime({ mode: 'raw', t: [0], v: [60] }, 0, 60_000, across, false).worst).toBe('hi');
        // (The tag's setpoint now, over a range reaching further back: said so.)
        const now: Limit[] = [{ level: 'hi', value: 10, typed: false, current: true }];
        expect(beyondTime({ mode: 'raw', t: [0], v: [18] }, 0, 100, now, false)).toEqual({ ms: 100, worst: 'hi', worstCurrent: true, current: true, unknown: 0, judged: 100 });
    });

    test('walks a level of many steps beside many values once (no step list scanned per value)', () => {
        const n = 30_000;
        const t = Array.from({ length: n }, (_, i) => i * 1000);
        const dense: Limit = { level: 'hi', value: 10, typed: false, steps: t.map((x, i) => [x + 500, i % 2 ? 10 : 30] as [number, number]) };
        const d: PenData = { mode: 'raw', t, v: t.map(() => 20) };
        const at = Date.now();
        const r = beyondTime(d, 0, n * 1000, [dense], false);
        expect(Date.now() - at).toBeLessThan(400);
        // (Every other second beyond the 10, from half past; the last one cut at the end by half.)
        expect(r.ms).toBe((n / 2) * 1000 - 500);
    });

    test('a level follows a pen of the same unit, or where one of them has none', () => {
        expect(unitsAgree('bar', 'bar')).toBe(true);
        expect(unitsAgree('bar', 'kPa')).toBe(false);
        expect(unitsAgree('', 'kPa')).toBe(true);
        expect(unitsAgree('bar', undefined)).toBe(true);
    });

    test('is a brush column with its share and the outermost level, empty with why for a pen without limits', () => {
        const pen = { id: 'p1', name: 'Flow', color: '#2a78d6', unit: '', discrete: false, line: 'step' as const, bars: false,
            calculated: false, fromAggregated: false, data: { mode: 'raw' as const, t: [0, 100], v: [18, 18] } };
        const input = { brushes: [{ start: 0, end: 400 }], held: { start: 0, end: 400 }, now: 400, tz: 'UTC', ref: 0 };
        const [withLimits] = brushGroups({ ...input, pens: [{ ...pen, limits: [hi] }] })[0].rows;
        // (200 ms of 400: said as the brush's own length is, to the second; the Setpoint has no value 200 to 300, said after it.)
        expect(withLimits.cells.beyond).toBe('1 s (50%), Hi, no level for 1 s');
        // (A brush wholly in the Setpoint's gap: no level known, so nothing said of it, with why.)
        const [unjudged] = brushGroups({ ...input, brushes: [{ start: 200, end: 300 }], pens: [{ ...pen, limits: [hi] }] })[0].rows;
        expect([unjudged.cells.beyond, unjudged.tips?.beyond]).toEqual(['', 'No level was known in the brush: each follows a pen that has no value here']);
        const inside = { ...pen, limits: [hi], data: { mode: 'raw' as const, t: [0], v: [5] } };
        expect(brushGroups({ ...input, pens: [inside] })[0].rows[0].cells.beyond).toBe('none, no level for 1 s');
        const [none] = brushGroups({ ...input, pens: [pen], columns: ['beyond'] })[0].rows;
        expect(none.cells.beyond).toBe('');
        expect(none.tips?.beyond).toBe('This pen has no limits');
        // (Limits whose levels all follow a pen that gives none here: no level known, not no limits.)
        const [following] = brushGroups({ ...input, pens: [{ ...pen, limits: [], followsPens: true }], columns: ['beyond'] })[0].rows;
        expect(following.tips?.beyond).toBe('No level was known in the brush: each follows a pen that has no value here');
        // (Not worked out while the column is not shown.)
        expect(brushGroups({ ...input, pens: [{ ...pen, limits: [hi] }], columns: ['min'] })[0].rows[0].cells.beyond).toBe('');
        // (Against a level that follows a pen read aggregated: near only, whatever this pen's data, and said so.)
        const [rough] = brushGroups({ ...input, pens: [{ ...pen, limits: [{ ...hi, rough: true as const }] }] })[0].rows;
        expect(rough.cells.beyond).toBe('≈ 1 s (50%), Hi, no level for 1 s');
        // (The tag's Hi now, over a range reaching further back: the cell and its tip say so, as the plot and the x-trace do.)
        const [current] = brushGroups({ ...input, pens: [{ ...pen, limits: [{ level: 'hi' as const, value: 10, typed: false, current: true as const }] }] })[0].rows;
        expect([current.cells.beyond, current.tips?.beyond]).toEqual(['1 s (100%), current Hi',
            'Against the tag\'s limits now: the chart reaches back further than they are known to have held']);
        expect(rough.tips?.beyond).toMatch(/^Near only/);
    });
});
