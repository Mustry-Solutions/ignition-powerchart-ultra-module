import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveLimits } from '../chart/limits';
import { PenState } from '../chart/state';
import { LimitsEditor } from '../component/LimitsEditor';

const pen: PenState = { id: 'p1', kind: 'tag', path: '[default]Tank/Level', color: '#2a78d6', visible: true, axis: 'auto', line: 'linear',
    limits: {} };
const source = { levels: { hi: { value: 82, from: 'alarm High' } } };
const editor = (extra: Record<string, unknown> = {}) => React.createElement(LimitsEditor, { pen, kind: 'tag', source,
    resolved: resolveLimits(pen.limits, source), unit: '%', onChange: () => undefined, onShown: () => undefined, ...extra });

describe('the limits editor', () => {
    test('two editors on one page (two charts, the same pen id) never share an input id', () => {
        const html = renderToStaticMarkup(React.createElement('div', null, editor(), editor()));
        const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
        expect(ids.length).toBe(8);
        expect(new Set(ids).size).toBe(ids.length);
        // (Every label points at an input of its own editor.)
        const fors = [...html.matchAll(/ for="([^"]+)"/g)].map((m) => m[1]);
        expect(fors.every((f) => ids.includes(f))).toBe(true);
    });

    test('limits that do not apply to the pen as drawn say so', () => {
        const html = renderToStaticMarkup(editor({ notApplied: 'Bars of a count per period are not in the pen\'s units.' }));
        expect(html).toContain('data-testid="pcu-limits-notapplied"');
        expect(html).toContain('Bars of a count per period');
    });

    test('a tag with more alarms than were read says its limits may be incomplete', () => {
        const html = renderToStaticMarkup(editor({ source: { ...source, truncated: true } }));
        expect(html).toContain('data-testid="pcu-limits-truncated"');
    });
});
