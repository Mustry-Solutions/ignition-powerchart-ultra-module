import { applies, applyToPicked, keptPick, NO_PICK, pickPen, shared } from '../chart/multiEdit';
import type { PenRow } from '../chart/penRows';
import { PenState, viewPen } from '../chart/state';

const pen = (id: string, extra: Partial<PenState> = {}): PenState =>
    ({ id, kind: 'tag', path: `[default]Plant/${id}`, color: '#2f6fb0', visible: true, axis: 'auto', line: 'linear', ...extra });
const row = (p: PenState, extra: Partial<PenRow> = {}): PenRow => ({
    pen: p, name: p.id, unit: '', format: '', source: p.path ?? p.id, discrete: false, points: 10, aggregated: false, plot: 1,
    showAs: p.line === 'step' ? 'step' : 'line', ...extra
});
const ORDER = ['p1', 'p2', 'p3', 'p4', 'p5'];

describe('picking pens', () => {
    test('Ctrl or Cmd adds or takes away one pen, kept in the chart\'s order', () => {
        let pick = pickPen(NO_PICK, 'p3', 'toggle', ORDER);
        pick = pickPen(pick, 'p1', 'toggle', ORDER);
        expect(pick).toEqual({ ids: ['p1', 'p3'], anchor: 'p1' });
        pick = pickPen(pick, 'p3', 'toggle', ORDER);
        expect(pick.ids).toEqual(['p1']);
    });

    test('Shift rebuilds the range from the anchor in displayed order', () => {
        let pick = pickPen(NO_PICK, 'p2', 'toggle', ORDER);
        pick = pickPen(pick, 'p4', 'range', ORDER);
        expect(pick.ids).toEqual(['p2', 'p3', 'p4']);
        pick = pickPen(pick, 'p3', 'range', ORDER);
        expect(pick.ids).toEqual(['p2', 'p3']);
        expect(pickPen(pick, 'p1', 'range', ORDER).ids).toEqual(['p1', 'p2']);
        expect(pickPen(pick, 'p5', 'range', ['p2', 'p4', 'p5', 'p3']).ids).toEqual(['p2', 'p4', 'p5']);
        expect(pickPen(pick, 'p3', 'range', ['p3', 'p4'])).toEqual({ ids: ['p3'], anchor: 'p3' });
        expect(pickPen({ ids: ['p2'], anchor: 'p2' }, 'p2', 'toggle', ORDER)).toEqual(NO_PICK);
        // Upwards too, from the same anchor.
        pick = pickPen({ ids: ['p5'], anchor: 'p5' }, 'p3', 'range', ORDER);
        expect(pick.ids).toEqual(['p3', 'p4', 'p5']);
        // With nothing picked yet, Shift picks the pen itself.
        expect(pickPen(NO_PICK, 'p2', 'range', ORDER).ids).toEqual(['p2']);
    });

    test('pens no longer on the chart drop out', () => {
        const pick = { ids: ['p1', 'p9', 'p3'], anchor: 'p9' };
        expect(keptPick(pick, ORDER)).toEqual({ ids: ['p1', 'p3'], anchor: null });
        expect(keptPick({ ids: ['p1'], anchor: 'p9' }, ORDER)).toEqual({ ids: ['p1'], anchor: null });
        const same = { ids: ['p1', 'p3'], anchor: 'p1' };
        expect(keptPick(same, ORDER)).toBe(same);
        expect(pickPen(pick, 'p2', 'toggle', ORDER).ids).toEqual(['p1', 'p2', 'p3']);
    });
});

describe('editing the picked pens together', () => {
    const lane = row(pen('mode', { color: '#000000' }), { discrete: true, showAs: 'lane', states: [{ key: 'on', label: 'On', color: '#ffffff', own: false, ownKeys: [] }] });
    const cond = row(pen('k1', { kind: 'cond', path: undefined, expr: '{a} > 1', line: 'step' }), { discrete: true, showAs: 'lane' });
    const bars = row(pen('p3', { color: '#aa0000', bars: { every: 1, unit: 'hour', value: 'sum' }, style: 'bar' }), { showAs: 'bar' });
    const rows = [row(pen('p1', { width: 3 })), row(pen('p2', { line: 'step', color: '#aa0000' })), bars, lane, cond];

    test('a setting the pens share shows its value, one they differ in Mixed, one of none of them nothing', () => {
        expect(shared('showAs', rows.slice(0, 2))).toBe('mixed');
        expect(shared('showAs', [rows[0]])).toEqual({ value: 'line' });
        expect(shared('color', rows.slice(0, 2))).toBe('mixed');
        expect(shared('axis', rows)).toEqual({ value: 'auto' });
        expect(shared('visible', rows)).toEqual({ value: true });
        expect(shared('width', rows.slice(0, 2))).toBe('mixed');
        // Bars have no line width; lanes and conditions neither: only the lines count.
        expect(shared('dash', rows)).toEqual({ value: 'auto' });
        expect(shared('color', [lane])).toBeNull();
        expect(shared('color', [lane, cond])).toEqual({ value: cond.pen.color });
    });

    test('equivalent colours agree without rewriting their spelling, while alpha matters', () => {
        const reds = ['#F00', '#ff0000', 'rgb(255, 0, 0)'].map((color, i) => row(pen(String(i), { color })));
        expect(shared('color', reds)).toEqual({ value: '#ff0000' });
        const pens = reds.map((r) => r.pen);
        expect(applyToPicked(pens, reds, ['0', '1', '2'], 'color', '#ff0000')).toBe(pens);
        expect(shared('color', [...reds, row(pen('3', { color: 'rgba(255,0,0,0.5)' }))])).toBe('mixed');
    });

    test('a field applies only where the single editor offers it', () => {
        expect(applies('showAs', lane)).toBe(true);
        expect(applies('axis', lane)).toBe(true);
        expect(applies('color', lane)).toBe(false);
        expect(applies('color', { ...lane, states: [] })).toBe(true);
        expect(applies('color', cond)).toBe(true);
        expect(applies('showAs', cond)).toBe(true);
        expect(applies('axis', cond)).toBe(true);
        expect(applies('width', lane)).toBe(false);
        expect(applies('dash', { ...lane, showAs: 'points', discrete: false })).toBe(false);
        expect(applies('width', bars)).toBe(false);
        expect(applies('visible', lane)).toBe(true);
        expect(applies('axis', rows[1])).toBe(true);
    });

    test('Step line set on all: every pen it applies to steps, nothing else changes', () => {
        const pens = rows.map((r) => r.pen);
        const ids = ['p1', 'p2', 'p3', 'mode', 'k1'];
        const out = applyToPicked(pens, rows, ids, 'showAs', 'step');
        expect(out.find((p) => p.id === 'p1')).toEqual({ ...pens[0], line: 'step', discrete: false, style: undefined });
        // Already a step line: left as it is (the same object).
        expect(out.find((p) => p.id === 'p2')).toBe(pens[1]);
        // Bars become a step line, the per-period setting kept as the single editor keeps it.
        expect(out.find((p) => p.id === 'p3')).toMatchObject({ line: 'step', style: undefined, bars: pens[2].bars });
        expect(out[3]).toMatchObject({ line: 'step', discrete: false });
        expect(out[4]).toMatchObject({ line: 'step', discrete: false, expr: pens[4].expr });
        // Colours, widths and axes stay per pen.
        expect(out.map((p) => p.color)).toEqual(pens.map((p) => p.color));
        expect(out.find((p) => p.id === 'p1')?.width).toBe(3);
    });

    test('a state lane keeps its individual colours and a bound pen can override its binding', () => {
        const bound = row(pen('b', { kind: 'bound', ref: 'sensor' }));
        const group = [lane, bound, cond];
        const pens = group.map((r) => r.pen);
        const ids = pens.map((p) => p.id);
        expect(applyToPicked(pens, group, ids, 'color', '#112233').map((p) => p.color))
            .toEqual([lane.pen.color, '#112233', '#112233']);
        expect(applyToPicked(pens, group, ids, 'axis', 'left').every((p) => p.axis === 'left')).toBe(true);
        expect(applyToPicked(pens, group, ids, 'showAs', 'lane')[1].discrete).toBe(true);
        expect(applyToPicked(pens, group, ids, 'showAs', 'step')[1]).toMatchObject({ style: 'line', line: 'step' });
    });

    test('only picked pens change; a value they all have already changes nothing', () => {
        const pens = rows.map((r) => r.pen);
        const out = applyToPicked(pens, rows, ['p1'], 'color', '#00aa00');
        expect(out.find((p) => p.id === 'p1')?.color).toBe('#00aa00');
        expect(out.find((p) => p.id === 'p2')).toBe(pens[1]);
        expect(applyToPicked(pens, rows, ['p1', 'p2'], 'axis', 'auto')).toBe(pens);
    });

    test('width, dash and visibility are set by the single editor\'s rules', () => {
        const pens = rows.map((r) => r.pen);
        const ids = ['p1', 'p2', 'mode'];
        expect(applyToPicked(pens, rows, ids, 'width', 2).find((p) => p.id === 'p1')?.width).toBeUndefined();
        const dashed = applyToPicked(pens, rows, ids, 'dash', 'dotted');
        expect(dashed.filter((p) => p.dash === 'dotted').map((p) => p.id)).toEqual(['p1', 'p2']);
        expect(applyToPicked(dashed, rows.map((r) => ({ ...r, pen: dashed.find((p) => p.id === r.pen.id)! })), ids, 'dash', 'auto')
            .some((p) => p.dash !== undefined)).toBe(false);
        const hidden = applyToPicked(pens, rows, ids, 'visible', false);
        expect(hidden.filter((p) => !p.visible).map((p) => p.id)).toEqual(['p1', 'p2', 'mode']);
    });
});

describe('a view pen\'s line', () => {
    test('linear or step as the view gives it; anything else a line', () => {
        expect(viewPen({ path: '[default]Plant/Setpoint', line: 'step' }, [])?.line).toBe('step');
        expect(viewPen({ path: '[default]Plant/Flow', line: 'linear' }, [])?.line).toBe('linear');
        expect(viewPen({ path: '[default]Plant/Flow', line: 'curved' }, [])?.line).toBe('linear');
        expect(viewPen({ path: '[default]Plant/Flow' }, [])?.line).toBe('linear');
    });
});
