import { normalizeState, PenState } from '../chart/state';
import { emptyChart } from '../chart/timeModel';
import { PERIODS_MARGIN, viewPropOf, withViewProp } from '../chart/viewProp';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 12);
const tag = (id: string, path: string, over: Partial<PenState> = {}): PenState =>
    ({ id, kind: 'tag', path, color: '#336699', visible: true, axis: 'auto', line: 'linear', ...over });
const base = () => ({ ...emptyChart({ span: '8h', live: true, stacked: false }, T0),
    pens: [tag('p1', '[default]Line2/Flow')] });
const running = { name: 'Running', expression: '{Status} = "Running"', inputs: { Status: '[default]Line2/PumpStatus' } };

describe('the view prop', () => {
    test('is read leniently: a mode and a condition, else nothing', () => {
        expect(viewPropOf({})).toBeNull();
        expect(viewPropOf({ mode: 'capsule' })).toBeNull();
        expect(viewPropOf({ mode: 'other', condition: 'Running' })).toBeNull();
        expect(viewPropOf({ mode: 'chain', condition: 'Running', last: 99 })).toEqual({ mode: 'chain', condition: 'Running', periods: [], last: 20 });
        // (Periods of no length, out of time or not numbers left out; in time order.)
        const p = viewPropOf({ mode: 'capsule', condition: 'Running', periods: [{ start: T0, end: T0 + H }, { start: T0, end: T0 },
            { start: 'x', end: 1 }, { start: T0 - 3 * H, end: T0 - 2 * H }] })!;
        expect(p.periods).toEqual([{ start: T0 - 3 * H, end: T0 - 2 * H }, { start: T0, end: T0 + H }]);
        // (A definition without a name or an expression is no condition; inputs as tag paths, by name once.)
        expect(viewPropOf({ mode: 'capsule', condition: { name: 'Running' } })).toBeNull();
        // (An expression longer than a chart keeps, expr.MAX_EXPR: none, as the chart would drop it.)
        expect(viewPropOf({ mode: 'capsule', condition: { ...running, expression: `${'1 + '.repeat(600)}1 > 0` } })).toBeNull();
        const d = viewPropOf({ mode: 'capsule', condition: { ...running, inputs: { Status: '[default]A', status: '[default]B', 'x{y': '[default]C' },
            minimum: 60_000, bridge: -1 } })!;
        expect(d.condition).toEqual({ name: 'Running', expr: '{Status} = "Running"', inputs: [{ name: 'Status', path: '[default]A' }], minMs: 60_000 });
    });

    test('a condition defined is added with its tags, hidden where the chart has none, and Capsule Time on it', () => {
        const r = withViewProp(base(), viewPropOf({ mode: 'capsule', condition: running, last: 3 })!);
        expect(r.problem).toBeUndefined();
        const status = r.chart.pens.find((p) => p.path === '[default]Line2/PumpStatus')!;
        expect(status.visible).toBe(false);
        const cond = r.chart.pens.find((p) => p.kind === 'cond')!;
        expect(cond).toMatchObject({ name: 'Running', expr: '{Status} = "Running"', inputs: [{ pen: status.id, name: 'Status' }], visible: true });
        expect(r.chart.view).toEqual({ mode: 'capsule', cond: cond.id, pick: { last: 3 } });
        // (Applied again: the condition of that name is taken, none added twice; a tag on the chart is its input.)
        const again = withViewProp(r.chart, viewPropOf({ mode: 'chain', condition: running })!);
        expect(again.chart.pens).toHaveLength(r.chart.pens.length);
        expect(again.chart.view).toEqual({ mode: 'chain', cond: cond.id, pick: { last: 3 } });
        const onChart = withViewProp({ ...base(), pens: [...base().pens, tag('p2', '[default]line2/pumpstatus')] },
            viewPropOf({ mode: 'capsule', condition: running })!);
        expect(onChart.chart.pens.filter((p) => p.kind === 'tag')).toHaveLength(2);
        expect(onChart.chart.pens.find((p) => p.kind === 'cond')!.inputs).toEqual([{ pen: 'p2', name: 'Status' }]);
    });

    test('two names for one tag: one input, the second name written as the first, so a link or a save keeps it', () => {
        const both = { name: 'Both', expression: '{A} > 1 && {B} > 2', inputs: { A: '[default]X', B: '[default]x' } };
        const r = withViewProp(base(), viewPropOf({ mode: 'capsule', condition: both })!);
        const cond = r.chart.pens.find((p) => p.kind === 'cond')!;
        expect(cond.inputs).toHaveLength(1);
        expect(cond.expr).toBe('{A} > 1 && {A} > 2');
        // (Through the state a link and a save keep: the same.)
        expect(normalizeState(JSON.parse(JSON.stringify(r.chart)), 0).pens.find((p) => p.kind === 'cond')).toMatchObject({ expr: cond.expr, inputs: cond.inputs });
        // (The shorter of the two names is kept, so a long one written over many short ones never makes it longer than a
        // chart keeps.)
        const longFirst = { name: 'L', expression: `{${'Long'.repeat(10)}} > 1 || ${Array(20).fill('{S} > 2').join(' || ')}`,
            inputs: { ['Long'.repeat(10)]: '[default]X', S: '[default]X' } };
        const l = withViewProp(base(), viewPropOf({ mode: 'capsule', condition: longFirst })!).chart.pens.find((p) => p.kind === 'cond')!;
        expect(l.inputs).toEqual([expect.objectContaining({ name: 'S' })]);
        expect(l.expr).toBe(`{S} > 1 || ${Array(20).fill('{S} > 2').join(' || ')}`);
    });

    test('a condition by name, in any letters, or why the chart cannot show it', () => {
        const chart = withViewProp(base(), viewPropOf({ mode: 'capsule', condition: running })!).chart;
        expect(withViewProp(chart, viewPropOf({ mode: 'chain', condition: 'RUNNING' })!).chart.view?.mode).toBe('chain');
        const none = withViewProp(base(), viewPropOf({ mode: 'chain', condition: 'Running' })!);
        expect(none.chart).toEqual(base());
        expect(none.problem).toBe('The view asks for the condition "Running", which this chart does not have.');
    });

    test('its periods are picked by their middles, the range covering them with a margin, not live; references kept', () => {
        const periods = [{ start: T0 - 10 * H, end: T0 - 8 * H }, { start: T0 - 4 * H, end: T0 - 2 * H }];
        const refs = [{ name: 'Golden run', start: T0 - 40 * H, end: T0 - 37 * H }];
        const r = withViewProp({ ...base(), expr: { from: 'now-8h', to: 'now' } }, viewPropOf({ mode: 'capsule', condition: running, periods, refs })!).chart;
        expect(r.view!.pick).toEqual({ starts: [T0 - 9 * H, T0 - 3 * H] });
        expect(r.view!.refs).toEqual(refs);
        const pad = 8 * H * PERIODS_MARGIN;
        expect([r.start, r.end, r.live]).toEqual([T0 - 10 * H - pad, T0 - 2 * H + pad, false]);
        expect(r.expr).toBeUndefined();
    });
});
