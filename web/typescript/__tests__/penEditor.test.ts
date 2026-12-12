import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PenEditor, PenEditorProps } from '../component/PenEditor';
import { PenRow } from '../chart/penRows';

const row = { pen: { id: 'p1', kind: 'tag', path: '[default]Line1/Flow', color: '#2a78d6', visible: true, axis: 'auto', line: 'linear' },
    name: 'Line1/Flow', source: '[default]Line1/Flow', unit: 'm³/h', format: '', discrete: false, plot: 1 } as unknown as PenRow;
const noop = () => undefined;
const editor = (axis?: PenEditorProps['axis']) => renderToStaticMarkup(React.createElement(PenEditor, {
    row, index: 0, count: 1, plotCount: 1, tz: 'UTC', box: { mode: 'docked' } as unknown as PenEditorProps['box'], limits: null,
    axis, onAxisScale: noop, onLimitsShown: noop, onChange: noop, onPlot: noop, onMove: noop, onRemove: noop, onEditExpression: noop,
    onStep: noop, onClose: noop }));

describe('the pen editor\'s axis scale', () => {
    test('an automatic axis: the fields empty, its range now in grey, no Automatic to go back to', () => {
        const html = editor({ min: 90, max: 150, manual: false, unit: 'm³/h', pens: 1 });
        expect(html).toMatch(/data-testid="pcu-pen-scale-min"/);
        expect(html).toMatch(/value="" placeholder="90"/);
        expect(html).toMatch(/value="" placeholder="150"/);
        expect(html).toContain('Automatic: the axis of m³/h.');
        expect(html).not.toContain('pcu-pen-scale-auto');
    });

    test('an axis set by hand shows its ends, says who shares it, and offers Automatic', () => {
        const html = editor({ min: 0, max: 200, manual: true, unit: 'm³/h', pens: 3 });
        expect(html).toMatch(/value="0" placeholder="0"/);
        expect(html).toMatch(/value="200" placeholder="200"/);
        expect(html).toContain('Set by hand: the axis of m³/h, with 2 other pens on it.');
        expect(html).toContain('data-testid="pcu-pen-scale-auto"');
    });

    test('a pen on no axis (a step lane, a hidden pen) has no scale fields', () => {
        expect(editor(undefined)).not.toContain('pcu-pen-scale');
    });
});

describe('the pen editor\'s line', () => {
    test('a line has its width and dash, Automatic and Normal unless set', () => {
        const html = editor(undefined);
        expect(html).toContain('data-testid="pcu-pen-width"');
        expect(html).toMatch(/<option selected="" value="2">Normal \(2 px\)<\/option>/);
        expect(html).toMatch(/<option selected="" value="auto">Automatic<\/option>/);
    });
});

