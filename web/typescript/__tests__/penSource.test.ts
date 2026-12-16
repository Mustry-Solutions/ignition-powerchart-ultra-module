import { sourceChange, withSource } from '../chart/penSource';
import { normalizeState, sameChart } from '../chart/state';
import { decodeState, encodeState } from '../chart/urlState';

const now = Date.UTC(2026, 10, 25, 12);
const bindings = [{ id: 'a', name: '[default]A/Temp' }, { id: 'b', name: '[default]B/Temp' }, { id: 'c', name: '[default]B/Temp' }];
const chart = normalizeState({ pens: [
    { id: 'p1', path: '[default]A/Flow', name: 'Selected', color: '#124545', unit: 'L/s', format: '0.00', axis: 'right', line: 'step', width: 3 },
    { id: 'p2', path: '[default]B/Flow', visible: false },
    { id: 'p3', kind: 'bound', ref: 'a', name: 'Primary', color: '#234567' },
    { id: 'p4', kind: 'bound', ref: 'b', visible: false, line: 'step' },
    { id: 'c1', kind: 'calc', expr: '{flow} * 2', inputs: [{ pen: 'p1', name: 'flow' }] },
    { id: 'k1', kind: 'cond', expr: '{temp} > 2', inputs: [{ pen: 'p3', name: 'temp' }] }
], live: true }, now);

describe('changing a pen source', () => {
    const pens = chart.pens;
    const draft = (index: number, value: string) => sourceChange(pens[index], pens, bindings, value);

    test('a tag is normalized before checking it and the same tag on another pen is refused', () => {
        expect(draft(0, '  [ default ] A / Flow  ')).toBeNull();
        expect(draft(0, ' [DEFAULT] b / flow ')).toEqual({ error: expect.stringMatching(/already/) });
        for (const bad of ['', 'relative/Flow', '[default]', '[ ]Flow', '[default]A//Flow', '[default]A/', '[p]' + 'a'.repeat(998)]) {
            expect(draft(0, bad)).toHaveProperty('error');
        }
    });

    test('a new source keeps the pen, presentation, live range and expression inputs, also after saving and reopening a link', () => {
        const change = draft(0, '  [ default ] C / Flow ');
        expect(change).toEqual({ path: '[default]C/Flow' });
        if (!change || !('path' in change)) throw new Error('No tag path');
        const next = { ...chart, pens: withSource(pens, pens[0], change) };
        expect(next.pens[0]).toEqual({ ...pens[0], path: '[default]C/Flow' });
        expect(next.pens.slice(1)).toEqual(pens.slice(1));
        expect(sameChart(next, chart)).toBe(false);
        expect(normalizeState(next, now)).toEqual(next);
        const link = decodeState(encodeState(next), now);
        expect(link.ok && link.state).toEqual(next);
    });

    test('bindings use ids even for repeated names, and a swap keeps the other pen hidden', () => {
        expect(draft(2, 'a')).toBeNull();
        expect(draft(2, '[default]B/Temp')).toHaveProperty('error');
        expect(draft(2, 'c')).toEqual({ ref: 'c' });
        const swap = draft(2, 'b');
        expect(swap).toEqual({ ref: 'b', swap: pens[3] });
        if (!swap || !('ref' in swap)) throw new Error('No binding');
        const next = withSource(pens, pens[2], swap);
        expect(next[2]).toEqual({ ...pens[2], ref: 'b' });
        expect(next[3]).toEqual({ ...pens[3], ref: 'a' });
        expect(next[5]).toBe(pens[5]);
        const link = decodeState(encodeState({ ...chart, pens: next }), now);
        expect(link.ok && link.state.pens).toEqual(next);
        expect(sourceChange(pens[2], pens, bindings.slice(1), 'b')).toHaveProperty('error');
    });

    test('the source editor leaves calculations and conditions alone', () => {
        expect(draft(4, '[default]C/Flow')).toBeNull();
        expect(draft(5, 'c')).toBeNull();
    });
});
