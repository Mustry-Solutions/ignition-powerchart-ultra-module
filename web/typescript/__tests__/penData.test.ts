import { parseBoundPens } from '../chart/boundPens';
import { colorFor } from '../chart/discrete';
import { Comparison, comparisonsOf } from '../chart/compare';
import { CalcTooLarge, coverStates, compareData, evaluateCalcs, heldTo, penData, PenDataCache, withinCover } from '../chart/penData';
import { PenFacts, PenFactsInput, TagNodeInfo } from '../chart/penFacts';
import { BAD, PenData, PenResult, previews, sampleAt, settledAll } from '../chart/series';
import { PenState } from '../chart/state';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 30, 12);

const tagInfo = (over: Partial<TagNodeInfo> = {}): TagNodeInfo => ({
    path: '[default]Line1/Flow', name: 'Flow', friendlyName: '', unit: 'm³/h', format: '0.0', dataType: 'Float8', discrete: false,
    history: true, historyProvider: 'Core', ...over
});

const facts = (over: Partial<PenFactsInput> = {}) => new PenFacts({ tagInfo: {}, tagLimits: {}, bound: [], tz: 'UTC', stateColors: [], ...over });

const tag = (id: string, path: string, over: Partial<PenState> = {}): PenState =>
    ({ id, kind: 'tag', path, color: '#2a78d6', visible: true, axis: 'auto', line: 'linear', ...over });
const bound = (id: string, ref: string, over: Partial<PenState> = {}): PenState =>
    ({ id, kind: 'bound', ref, color: '#eb6834', visible: true, axis: 'auto', line: 'linear', ...over });
/** A calculated pen: its inputs by name, each the pen of that id ({ A: 'p1' }). */
const calc = (id: string, expr: string, inputs: Record<string, string> = {}, over: Partial<PenState> = {}): PenState =>
    ({ id, kind: 'calc', expr, inputs: Object.entries(inputs).map(([name, pen]) => ({ pen, name })), color: '#1baf7a', visible: true,
        axis: 'auto', line: 'linear', ...over });
const cond = (id: string, expr: string, inputs: Record<string, string>, over: Partial<PenState> = {}): PenState =>
    ({ ...calc(id, expr, inputs, over), kind: 'cond', line: 'step' });

const raw = (t: number[], v: number[]): PenData => ({ mode: 'raw', t, v });

describe('pen facts', () => {
    test('a pen\'s own setting first, then its tag\'s info or its binding', () => {
        const f = facts({
            tagInfo: { '[default]line1/flow': tagInfo({ friendlyName: 'Line 1 flow' }), '[default]line2/flow': { error: 'Not allowed here.' } },
            bound: parseBoundPens([{ id: 'lab', name: 'Lab pH', unit: 'pH', format: '0.00', style: 'points', data: [] }])
        });
        const flow = tag('p1', '[default]Line1/Flow');
        expect([f.name(flow), f.unit(flow), f.format(flow)]).toEqual(['Line 1 flow', 'm³/h', '0.0']);
        expect(f.name({ ...flow, name: 'Mine', unit: 'l/s' })).toBe('Mine');
        expect(f.unit({ ...flow, unit: '' })).toBe('');
        // A tag whose info could not be read: its path's last part, and why.
        const other = tag('p2', '[default]Line2/Flow');
        expect(f.name(other)).toBe('Flow');
        expect(f.info(other)).toBeUndefined();
        expect(f.infoError(other)).toBe('Not allowed here.');
        const lab = bound('p3', 'lab');
        expect([f.name(lab), f.unit(lab), f.format(lab), f.style(lab)]).toEqual(['Lab pH', 'pH', '0.00', 'points']);
        expect(f.name(bound('p4', 'gone'))).toBe('gone');
        expect(f.name(calc('c1', '{p1} * 2'))).toBe('{p1} * 2');
    });

    test('a Boolean tag is a lane of False and True; bars per period only for a numeric tag drawn as bars', () => {
        const f = facts({ tagInfo: { '[default]pump': tagInfo({ dataType: 'Boolean', discrete: true }), '[default]line1/flow': tagInfo() } });
        const pump = tag('p1', '[default]Pump');
        expect(f.discrete(pump)).toBe(true);
        expect(f.states(pump)).toEqual({ 0: 'False', 1: 'True' });
        const bars = { every: 1, unit: 'hour' as const, value: 'sum' as const };
        const flow = tag('p2', '[default]Line1/Flow', { style: 'bar', bars });
        expect(f.barsKey(flow)).toBe(JSON.stringify(['[default]Line1/Flow', bars, 'UTC']));
        // (Its unit as shown: a rate added up is no amount in m³/h.)
        expect(f.shownUnit(flow)).not.toBe('m³/h');
        expect(f.barsKey({ ...flow, style: 'line' })).toBeNull();
        expect(f.barsKey({ ...pump, style: 'bar', bars })).toBeNull();
    });

    test('state colours by layer, the strongest first: the binding\'s, the chart\'s, the configuration\'s', () => {
        const f = facts({ stateColors: ['Auto = #00aa00', 'Cleaning = #2f6fb0', '2 = #222222'],
            bound: parseBoundPens([{ id: 'mode', states: { 1: { label: 'Auto', color: '#111111' }, 2: { label: 'Cleaning', color: '#333333' } },
                data: [] }]) });
        const chartPen = tag('p1', '[x]Mode', { stateColors: { cleaning: '#ffffff' } });
        expect(f.stateColors(chartPen)).toEqual([{ cleaning: '#ffffff' }, { Auto: '#00aa00', Cleaning: '#2f6fb0', 2: '#222222' }]);
        // The gateway's "Cleaning" does not win over the chart's "cleaning" (another key, the same state).
        expect(colorFor('Cleaning', undefined, f.stateColors(chartPen))).toBe('#ffffff');
        // The gateway's entry keyed by 2 does not win over a stronger layer's keyed by the label of 2
        // (the chart's, as the pen settings write it, or the binding's).
        const labelled = tag('p4', '[x]Mode', { stateColors: { Cleaning: '#444444' } });
        expect(colorFor(2, { 2: 'Cleaning' }, f.stateColors(labelled))).toBe('#444444');
        const states = f.states(bound('p2', 'mode'));
        expect(states).toEqual({ 1: 'Auto', 2: 'Cleaning' });
        expect(f.stateColors(bound('p2', 'mode'))).toEqual([{ 1: '#111111', 2: '#333333' }, { Auto: '#00aa00', Cleaning: '#2f6fb0', 2: '#222222' }]);
        expect(colorFor(2, states, f.stateColors(bound('p2', 'mode')))).toBe('#333333');
        expect(colorFor(1, states, f.stateColors(bound('p2', 'mode')))).toBe('#111111');
        // A state no stronger layer names keeps the configuration's.
        expect(colorFor('Auto', undefined, f.stateColors(tag('p3', '[x]Mode')))).toBe('#00aa00');
        expect(facts().stateColors(tag('p1', '[x]Mode'))).toBeUndefined();
    });

    test('a tag\'s limits once read; a tag that could not be read offers none', () => {
        const f = facts({ tagInfo: { '[x]a': tagInfo({ path: '[x]A' }), '[x]b': { error: 'gone' } },
            tagLimits: { '[x]a': { levels: { hi: { value: 80, alarm: 'High' } }, eng: { low: 0, high: 100 } } } });
        expect(f.limitSource(tag('p1', '[x]A'))).toEqual({ levels: { hi: { value: 80, from: 'alarm High' } }, eng: { low: 0, high: 100 } });
        expect(f.limitSource(tag('p2', '[x]B'))).toEqual({ levels: {} });
        expect(f.limitSource(tag('p3', '[x]C'))).toBeUndefined();
    });

    test('a calculation\'s reference: an id first, a name only when one pen has it', () => {
        const f = facts();
        const pens = [tag('p1', '[x]A', { name: 'Flow' }), tag('p2', '[x]B', { name: 'Same' }), tag('p3', '[x]C', { name: 'Same' })];
        expect(f.resolve(pens, 'p2')?.id).toBe('p2');
        expect(f.resolve(pens, 'flow')?.id).toBe('p1');
        expect(f.resolve(pens, 'Same')).toBeUndefined();
        expect(f.resolve(pens, '#p9')).toBeUndefined();
        // (A stored id reference never matches a pen merely named like it.)
        expect(f.resolve([tag('p1', '[x]A', { name: '#p2' })], '#p2')).toBeUndefined();
    });
});

describe('the data a chart draws per pen', () => {
    test('a tag pen shows its history, or its bars once read for its setting (nothing until then)', () => {
        const bars = { every: 1, unit: 'hour' as const, value: 'sum' as const };
        const f = facts();
        const line = tag('p1', '[x]A');
        const asBars = tag('p2', '[x]B', { style: 'bar', bars });
        const spec = f.barsKey(asBars)!;
        const history = { p1: { data: raw([1], [5]) }, p2: { data: raw([1], [6]) } };
        const chart = { pens: [line, asBars], start: 0, end: 10 };
        expect(penData({ chart, facts: f, data: history, barData: {}, coverWanted: 10 })).toEqual({ p1: history.p1, p2: {} });
        const stale = { p2: { data: raw([1], [7]), spec: 'another' } };
        expect(penData({ chart, facts: f, data: history, barData: stale, coverWanted: 10 }).p2).toEqual({});
        const read = { p2: { data: raw([1], [8]), spec } };
        expect(penData({ chart, facts: f, data: history, barData: read, coverWanted: 10 }).p2).toBe(read.p2);
    });

    test('a bound pen shows its rows only for the range its binding covers', () => {
        const rows = [[T0 - 3 * H, 1], [T0 - 2 * H, 2], [T0 - H, 3]];
        const def = (start: number, end: number) => parseBoundPens([{ id: 'lab', data: rows, start, end }]);
        const chart = { pens: [bound('p1', 'lab'), bound('p2', 'gone')], start: T0 - 4 * H, end: T0 };
        const run = (b: ReturnType<typeof def>) => penData({ chart, facts: facts({ bound: b }), data: {}, barData: {}, coverWanted: T0 });
        // Rows for another range (the binding has not caught up yet): nothing for now.
        expect(run(def(T0 - 10 * H, T0 - 6 * H)).p1).toEqual({ awaitingBinding: true });
        // Covering only up to an hour ago: drawn to there, not held beyond.
        const part = run(def(T0 - 4 * H, T0 - 90 * 60_000)).p1.data!;
        expect(part.heldUntil).toBe(T0 - 90 * 60_000);
        expect(run(def(T0 - 4 * H, T0)).p1.data!.heldUntil).toBeUndefined();
        expect(run(def(T0 - 4 * H, T0)).p2.error?.code).toBe('notFound');
        expect(coverStates(def(T0 - 10 * H, T0 - 6 * H), chart.start, T0)).toBe('1');
        expect(coverStates(def(T0 - 4 * H, T0 - H), chart.start, T0)).toBe('2');
        expect(coverStates(def(T0 - 4 * H, T0), chart.start, T0)).toBe('0');
        expect(withinCover(raw([1, 2, 3], [1, 2, 3]), 2.5, 10_000)).toMatchObject({ heldUntil: 2.5 });
    });

    test('zooming out draws the old window while its binding reloads, clipped at both edges', () => {
        const a = T0 - 3 * H, b = T0 - H;
        const values = [[a - H, 5], [a + H, 15], [b + H, 25]];
        const pens = [bound('p1', 'flow'), bound('p2', 'flow', { line: 'step' }), calc('c1', '{A} * 2', { A: 'p1' })];
        const f = facts({ bound: parseBoundPens([{ id: 'flow', data: values, start: a, end: b }]) });
        const cache = new PenDataCache();
        const show = (start: number, end: number) => cache.penData({ chart: { pens, start, end }, facts: f, data: {}, barData: {}, coverWanted: end });
        const full = show(a, b);
        expect(full.p1.awaitingBinding).toBeUndefined();
        const wide = show(a - H, b + H);
        const line = wide.p1.data!;
        expect(wide.p1.awaitingBinding).toBe(true);
        expect(sampleAt(line, a - 1, true)).toBeNull();
        expect(sampleAt(line, a, true)?.v).toBe(10);
        expect(sampleAt(line, b, true)?.v).toBe(20);
        expect(sampleAt(line, b + 1, true)).toBeNull();
        expect(line.drawnOnly).toEqual([a]);
        expect(sampleAt(wide.p2.data!, a, false)?.v).toBe(5);
        expect(wide.c1.awaitingBinding).toBe(true);
        expect(wide.c1.data?.heldUntil).toBe(b);
        expect(show(a - H, b).p1.data?.heldUntil).toBeUndefined();
        expect(show(a, b + H).p1.data?.t[0]).toBe(a - H);
        expect(show(a - 2 * H, a - 1).p1).toEqual({ awaitingBinding: true });
        expect(show(b + 1, b + H).c1).toEqual({ awaitingBinding: true });
        expect(show(a, b).p1.data).toBe(full.p1.data);
        expect(full.p1.data?.t[0]).toBe(a - H);
    });

    test('the left edge respects gaps, bad quality and a point exactly on the edge', () => {
        const a = T0 - 2 * H;
        const chart = { pens: [bound('p1', 'flow')], start: a - H, end: T0 };
        const data = (rows: unknown[], gapAfter?: number) => penData({ chart, data: {}, barData: {}, coverWanted: T0,
            facts: facts({ bound: parseBoundPens([{ id: 'flow', start: a, end: T0, data: rows, gapAfter }]) }) }).p1.data!;
        const gap = data([[a - H, 5], [a + H, 10]], 60_000);
        expect(sampleAt(gap, a, true)).toBeNull();
        const bad = data([[a - H, 5], [a + H, 10, 'Bad']]);
        expect(sampleAt(bad, a, true)).toMatchObject({ v: null, q: BAD });
        expect(sampleAt(bad, a - 1, true)).toBeNull();
        const exact = data([[a - H, 5], [a, 8], [a + H, 10]]);
        expect(exact.t).toEqual([a, a + H]);
        expect(exact.drawnOnly).toBeUndefined();
    });

    test('an empty binding waits for the wider range, then its empty answer is final', () => {
        const chart = { pens: [bound('p1', 'lab')], start: T0 - 4 * H, end: T0 };
        const read = (range: object) => penData({ chart, data: {}, barData: {}, coverWanted: T0,
            facts: facts({ bound: parseBoundPens([{ id: 'lab', data: [], ...range }]) }) }).p1;
        expect(read({ start: T0 - 2 * H, end: T0 }).awaitingBinding).toBe(true);
        expect(read({ start: chart.start, end: T0 - H }).awaitingBinding).toBe(true);
        expect(read({ start: chart.start, end: T0 }).awaitingBinding).toBeUndefined();
        expect(read({}).awaitingBinding).toBeUndefined();
        expect(read({ start: chart.start, end: null }).error?.code).toBe('badCover');
    });

    test('the earlier curve keeps only its overlap with the binding after a zoom', () => {
        const shift = 24 * H;
        const day: Comparison = { key: 'day', index: 0, shift, label: '1 day earlier', tag: '-1d', source: 'preset' };
        const chart = { pens: [bound('p1', 'lab')], start: T0 - 4 * H, end: T0 };
        const a = T0 - 3 * H - shift;
        const b = parseBoundPens([{ id: 'lab', data: [[a - H, 5], [a + H, 15]], start: a, end: T0 }]);
        const d = compareData({ chart, facts: facts({ bound: b }), comparisons: [day], compare: {}, compareBars: {} }).p1[0].data;
        expect(sampleAt(d, a + shift - 1, true)).toBeNull();
        expect(sampleAt(d, a + shift, true)?.v).toBe(10);
        expect(d.drawnOnly).toEqual([a + shift]);
    });

    test('a bound pen whose range is not one shows none of its rows and says why, also in a comparison', () => {
        const rows = [[T0 - 3 * H, 1], [T0 - H, 3]];
        const b = parseBoundPens([{ id: 'lab', data: rows, start: T0 - 4 * H, end: null }]);
        const chart = { pens: [bound('p1', 'lab')], start: T0 - 4 * H, end: T0 };
        const r = penData({ chart, facts: facts({ bound: b }), data: {}, barData: {}, coverWanted: T0 }).p1;
        expect(r.data).toBeUndefined();
        expect(r.error).toEqual({ code: 'badCover', message: expect.stringMatching(/Bound pen 'lab': it gives a start but no end for its rows/) });
        expect(coverStates(b, chart.start, T0)).toBe('3');
        const day: Comparison = { key: 'day', index: 0, shift: 24 * H, label: '1 day earlier', tag: '-1d', source: 'preset' };
        const earlier = [[T0 - 27 * H, 1], [T0 - 25 * H, 3]];
        const cmp = (o: object) => compareData({ chart, facts: facts({ bound: parseBoundPens([{ id: 'lab', data: earlier, ...o }]) }),
            comparisons: [day], compare: {}, compareBars: {} }).p1;
        expect(cmp({ start: T0 - 28 * H, end: T0 })?.[0].data.v.length).toBeGreaterThan(0);
        expect(cmp({ start: T0 - 28 * H, end: null })).toBeUndefined();
    });

    test('a calculation over a pen drawn from provisional slices works from what that pen showed before them', () => {
        const pens = [tag('p1', '[x]A', { name: 'A' }), calc('c1', '{A} * 2', { A: 'p1' })];
        const slices = { data: { ...raw([1, 2], [7, 7]), provisional: true }, provisional: { was: { data: raw([1, 2], [3, 4]) } } };
        // (The chart's data is the history settled: series.settledAll, the slices apart for drawing alone.)
        expect(evaluateCalcs(pens, settledAll({ p1: slices }), facts()).c1.data!.v).toEqual([6, 8]);
        expect(previews({ p1: slices }).p1.v).toEqual([7, 7]);
        // (Slices over a pen that showed nothing yet: as a pen with no data yet.)
        const first = { p1: { ...slices, provisional: {} } };
        expect(settledAll(first)).toEqual({});
        expect(evaluateCalcs(pens, settledAll(first), facts()).c1.error?.message).toBe('{A} has no data yet.');
        // (Slices that come change no data: the settled history before, so no calculation is worked out again.)
        const was = settledAll({ p1: slices });
        const more = { p1: { ...slices, data: { ...slices.data, v: [8, 8] } } };
        expect(settledAll(more, was)).toBe(was);
        const cache = new PenDataCache();
        const f = facts();
        const chart = { start: 0, end: 10, live: false, pens } as never;
        const barData = {};
        const at = (data: Record<string, PenResult>) => cache.penData({ chart, facts: f, data, barData, coverWanted: 10 });
        expect(at(settledAll(more, was))).toBe(at(was));
        // (A pen's own answer is another history.)
        expect(settledAll({ p1: { data: raw([1, 2], [5, 5]) } }, was)).not.toBe(was);
        // (Nothing provisional: the same object, so nothing worked out again.)
        const plain = { p1: { data: raw([1], [1]) } };
        expect(settledAll(plain)).toBe(plain);
        expect(previews(plain)).toEqual({});
    });

    test.each(['truncated', 'overrun', 'reduced'])('a calculation cut to its input coverage keeps the %s warning', (mark) => {
        const pens = [tag('p1', '[x]A'), calc('c1', '{A} * 2', { A: 'p1' }), calc('c2', '{X} + 1', { X: 'c1' })];
        const data = { ...raw([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]), heldUntil: 3, [mark]: true };
        const out = evaluateCalcs(pens, { p1: { data } }, facts());
        expect(out.c2.data).toMatchObject({ t: [1, 2, 3, 4], heldUntil: 3, [mark]: true });
    });

    test('calculated pens over their inputs: in order, a missing input, a loop and a cut said', () => {
        const pens = [tag('p1', '[x]A', { name: 'A' }), calc('c1', '{A} * 2', { A: 'p1' }), calc('c2', '{X} + {a}', { X: 'c1', A: 'p1' }),
            calc('c3', '{Me} + 1', { Me: 'c3' }), calc('c4', '{Gone} + 1', { Gone: 'p9' }), calc('c5', '{Other} - 1', { A: 'p1' })];
        const out = evaluateCalcs(pens, { p1: { data: { ...raw([1, 2], [3, 4]), heldUntil: 1.5 } } }, facts());
        expect(out.c1.data!.v).toEqual([6, 8]);
        expect(out.c1.data!.heldUntil).toBe(1.5);
        // (Input names in any letters.)
        expect(out.c2.data!.v).toEqual([9, 12]);
        expect(out.c3.error?.message).toBe('It uses itself, through its inputs: remove that input.');
        expect(out.c4.error?.message).toBe('The pen of {Gone} is no longer on this chart: choose another for it.');
        expect(out.c5.error?.message).toBe('No input is called {Other}: add it under Inputs, or correct the name.');
        expect(evaluateCalcs(pens.slice(0, 2), { p1: { error: { code: 'x', message: 'Not read.' } } }, facts()).c1.error?.message)
            .toBe('{A}: Not read.');
        // A constant of no input holds over the span it is given.
        expect(evaluateCalcs([calc('c9', '50')], {}, facts(), { span: { start: 5, end: 9 } }).c9.data).toEqual({ mode: 'raw', t: [5, 9], v: [50, 50] });
    });

    test('a condition: its capsules and 1/0 steps, open at the end of a live chart, which another pen can use', () => {
        const pens = [tag('p1', '[x]Status'), cond('k1', '{S} = "Running"', { S: 'p1' }, { minMs: 2 }), calc('c1', '{K} * 10', { K: 'k1' })];
        const status = raw([0, 10, 11, 20, 30, 40], [0, 0, 0, 0, 0, 0]);
        status.v = ['Stopped', 'Running', 'Stopped', 'Running', 'Stopped', 'Running'];
        const out = evaluateCalcs(pens, { p1: { data: status } }, facts(), { until: 50, live: true });
        // (10 to 11 is shorter than the minimum: left out.)
        expect(out.k1.capsules).toEqual([{ start: 20, end: 30 }, { start: 40, end: 50, open: true }]);
        expect(out.k1.data).toEqual({ mode: 'raw', t: [0, 20, 30, 40], v: [0, 1, 0, 1] });
        expect(out.c1.data!.v).toEqual([0, 10, 0, 10]);
        // (Only the periods in the chart's range: data held from an earlier, wider read may hold more.)
        const narrow = evaluateCalcs(pens, { p1: { data: status } }, facts(), { until: 50, from: 35, live: true });
        expect(narrow.k1.capsules).toEqual([{ start: 40, end: 50, open: true }]);
        expect(evaluateCalcs(pens, { p1: { data: status } }, facts(), { until: 35, from: 0 }).k1.capsules).toEqual([{ start: 20, end: 30 }]);
        // (One true at now on a live chart, a planned row turning it false later: open.)
        expect(evaluateCalcs(pens, { p1: { data: status } }, facts(), { until: 25, from: 0, live: true }).k1.capsules)
            .toEqual([{ start: 20, end: 25, open: true }]);
        // (Clipped to now, shorter than the minimum: not yet a period, though a planned row ends it later.)
        const longer = [tag('p1', '[x]Status'), cond('k1', '{S} = "Running"', { S: 'p1' }, { minMs: 8 })];
        expect(evaluateCalcs(longer, { p1: { data: status } }, facts(), { until: 25, from: 0, live: true }).k1.capsules).toEqual([]);
        // (Where conditions hold to: a fixed range ending after now to now, a period true there open.)
        expect(heldTo({ start: 0, end: 100, live: false }, 50)).toEqual({ live: true, until: 50 });
        expect(heldTo({ start: 0, end: 100, live: false }, 150)).toEqual({ live: false, until: 100 });
        expect(heldTo({ start: 0, end: 100, live: true }, 150)).toEqual({ live: true, until: 150 });
        // (An input known only to a cut: the period ends there, not open, whatever row follows.)
        const lag = { ...status, heldUntil: 25 };
        expect(evaluateCalcs(pens, { p1: { data: lag } }, facts(), { until: 50, from: 0, live: true }).k1.capsules)
            .toEqual([{ start: 20, end: 25, after: true }]);
        // (One true past the range's end ends there.)
        expect(evaluateCalcs(pens, { p1: { data: status } }, facts(), { until: 25, from: 0 }).k1.capsules).toEqual([{ start: 20, end: 25, after: true }]);
    });

    test('a calculation from before 1.3 still calls a pen by the name the chart shows it with', () => {
        const pens = [tag('p1', '[x]A', { name: 'Lab Flow' }), calc('c1', '{Lab Flow} * 60')];
        const out = evaluateCalcs(pens, { p1: { data: raw([0, 10], [1, 2]) } }, facts());
        expect(out.c1.data!.v).toEqual([60, 120]);
    });

    test('only the calculated pens asked for are worked out; each result is bounded before it is made', () => {
        const pens = [tag('p1', '[x]A'), calc('c1', '{A} * 2', { A: 'p1' }), calc('c2', '{B} + 1', { B: 'c1' }), calc('c3', '{A} * 3', { A: 'p1' }),
            calc('c4', '{A} + {B}', { A: 'p1', B: 'c1' })];
        const input = { p1: { data: raw([1, 2, 3], [1, 2, 3]) } };
        const some = evaluateCalcs(pens, input, facts(), { only: new Set(['p1', 'c1', 'c2']) });
        expect(Object.keys(some).sort()).toEqual(['c1', 'c2']);
        expect(some.c2.data!.v).toEqual([3, 5, 7]);
        // Three values each: c1 and c2 make 6; c3 could make 3 more, past a limit of 8, so it is refused unmade.
        expect(() => evaluateCalcs(pens.slice(0, 4), input, facts(), { maxValues: 8 })).toThrow(CalcTooLarge);
        try {
            evaluateCalcs(pens.slice(0, 4), input, facts(), { maxValues: 8 });
        } catch (e) {
            expect([(e as CalcTooLarge).penId, (e as CalcTooLarge).values]).toEqual(['c3', 9]);
        }
        expect(Object.keys(evaluateCalcs(pens.slice(0, 4), input, facts(), { maxValues: 9 }))).toHaveLength(3);
        // A result over two inputs is bounded by both together (a value at each time of either), each input once.
        expect(() => evaluateCalcs([pens[0], pens[1], pens[4]], input, facts(), { maxValues: 8 })).toThrow(CalcTooLarge);
        expect(Object.keys(evaluateCalcs([pens[0], pens[1], pens[4]], input, facts(), { maxValues: 9 }))).toEqual(['c1', 'c4']);
        expect(Object.keys(evaluateCalcs([pens[0], calc('c5', '{A} + {a}', { A: 'p1' })], input, facts(), { maxValues: 3 }))).toEqual(['c5']);
    });

    test('each comparison: a tag pen\'s earlier history, a bar pen only its bars for the same shift, a calculation over them', () => {
        const day: Comparison = { key: 'day', index: 0, shift: 24 * H, label: '1 day earlier', tag: '-1d', source: 'preset' };
        const bars = { every: 1, unit: 'hour' as const, value: 'sum' as const };
        const f = facts();
        const asBars = tag('p2', '[x]B', { style: 'bar', bars });
        const pens = [tag('p1', '[x]A'), asBars, calc('c1', '{A} + 1', { A: 'p1' })];
        const chart = { pens, start: T0 - 2 * H, end: T0 };
        const compare = { day: { shift: day.shift, pens: { p1: raw([T0 - H], [5]) } } };
        const spec = f.barsKey(asBars)!;
        const compareBars = { day: { p2: { data: raw([T0 - H], [9]), spec, shift: 23 * H } } };
        const out = compareData({ chart, facts: f, comparisons: [day], compare, compareBars });
        expect(out.p1.map((c) => c.data.v)).toEqual([[5]]);
        expect(out.c1.map((c) => c.data.v)).toEqual([[6]]);
        // (Bars read for another shift, as before a change of daylight saving time, are not shown.)
        expect(out.p2).toBeUndefined();
        const right = { day: { p2: { ...compareBars.day.p2, shift: day.shift } } };
        expect(compareData({ chart, facts: f, comparisons: [day], compare, compareBars: right }).p2[0].data.v).toEqual([9]);
    });
});

describe('a comparison across the autumn clock change', () => {
    test('history read for the shift before a pan is not drawn under the new one', () => {
        // Brussels: the clocks went back on Sunday 25 October 2026, a day of 25 hours.
        const tz = 'Europe/Brussels';
        const pens = [tag('p1', '[x]A')];
        // (Sunday 10:00 is 25 hours after Saturday 10:00; Monday 10:00 24 hours after Sunday's.)
        const sun = Date.UTC(2026, 9, 25, 9);
        const mon = Date.UTC(2026, 9, 26, 9);
        const [before] = comparisonsOf({ start: sun, compare: 'day' }, tz);
        const [after] = comparisonsOf({ start: mon, compare: 'day' }, tz);
        expect(before.shift).toBe(25 * H);
        expect(after.shift).toBe(24 * H);
        // Read on Sunday's chart: Saturday's values, moved forward by 25 hours.
        const compare = { day: { shift: before.shift, pens: { p1: raw([sun + H], [5]) } } };
        const f = facts({ tz });
        const on = (start: number, cmp: Comparison) => compareData({ chart: { pens, start, end: start + 2 * H }, facts: f, comparisons: [cmp],
            compare, compareBars: {} });
        expect(on(sun, before).p1[0].data.v).toEqual([5]);
        // Panned to Monday: the same key, another shift. Nothing until Sunday's values come.
        expect(on(mon, after).p1).toBeUndefined();
    });
});

describe('the data cache', () => {
    test('worked out again only when an input changed, by identity', () => {
        const cache = new PenDataCache();
        const f = facts();
        const pens = [tag('p1', '[x]A')];
        const data: Record<string, PenResult> = { p1: { data: raw([1], [1]) } };
        const input = { chart: { pens, start: 0, end: 10 }, facts: f, data, barData: {}, coverWanted: 10 };
        const first = cache.penData(input);
        // A new chart object with the same pens, a new facts object with the same inputs: the same value.
        expect(cache.penData({ ...input, chart: { pens, start: 1, end: 11 }, facts: new PenFacts({ ...f.input }) })).toBe(first);
        // New data: worked out again.
        const fresh = { ...data };
        const next = cache.penData({ ...input, data: fresh });
        expect(next).not.toBe(first);
        expect(next).toEqual(first);
        // Other tag info (it says which pens are bars and lanes): worked out again too.
        expect(cache.penData({ ...input, data: fresh, facts: facts({ tagInfo: {} }) })).not.toBe(next);
    });

    test('with a condition, another range is a change even when no data was read for it', () => {
        const cache = new PenDataCache();
        const pens = [tag('p1', '[x]Status'), cond('k1', '{S} = 1', { S: 'p1' })];
        const data: Record<string, PenResult> = { p1: { data: raw([0, 10, 20, 30, 40], [0, 1, 0, 1, 0]) } };
        const input = { chart: { pens, start: 0, end: 50 }, facts: facts(), data, barData: {}, coverWanted: 50 };
        expect(cache.penData(input).k1.capsules).toEqual([{ start: 10, end: 20 }, { start: 30, end: 40 }]);
        // (Zoomed in on what is held: only the period there, from where the range starts.)
        expect(cache.penData({ ...input, chart: { pens, start: 35, end: 50 } }).k1.capsules).toEqual([{ start: 35, end: 40, before: true }]);
    });

    test('a bound pen that falls behind the range, or catches up, is a change', () => {
        const cache = new PenDataCache();
        const b = parseBoundPens([{ id: 'lab', data: [[T0 - H, 1]], start: T0 - 2 * H, end: T0 - H }]);
        const f = facts({ bound: b });
        const input = { chart: { pens: [bound('p1', 'lab')], start: T0 - 2 * H, end: T0 }, facts: f, data: {}, barData: {}, coverWanted: T0 - H };
        const covered = cache.penData(input);
        expect(covered.p1.data!.heldUntil).toBeUndefined();
        // The chart asks for more than the binding covers: held to its end now.
        const behind = cache.penData({ ...input, coverWanted: T0 });
        expect(behind).not.toBe(covered);
        expect(behind.p1.data!.heldUntil).toBe(T0 - H);
    });

    test('comparisons: worked out again for another range, comparison list or earlier data', () => {
        const cache = new PenDataCache();
        const day: Comparison = { key: 'day', index: 0, shift: 24 * H, label: '1 day earlier', tag: '-1d', source: 'preset' };
        const pens = [tag('p1', '[x]A')];
        const f = facts();
        const comparisons = [day];
        const compare = { day: { shift: 24 * H, pens: { p1: raw([T0 - H], [5]) } } };
        const input = { chart: { pens, start: T0 - 2 * H, end: T0 }, facts: f, comparisons, compare, compareBars: {} };
        const first = cache.compareData(input);
        expect(cache.compareData({ ...input, chart: { ...input.chart } })).toBe(first);
        expect(cache.compareData({ ...input, chart: { pens, start: T0 - 3 * H, end: T0 } })).not.toBe(first);
        const again = cache.compareData(input);
        expect(cache.compareData({ ...input, compare: { ...compare } })).not.toBe(again);
    });
});
