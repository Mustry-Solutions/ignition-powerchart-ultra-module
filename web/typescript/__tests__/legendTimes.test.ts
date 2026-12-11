import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LegendPen } from '../chart/legend';
import { Legend } from '../component/Legend';

const pen = (load?: string, id = 'p1'): LegendPen => ({ id, color: '#2a78d6', dash: 'solid', style: 'line', unit: '', visible: true, tip: '',
    label: { kind: 'bound', rel: [], keep: new Set(), text: 'Lab result', full: 'Lab result' },
    ...(load !== undefined ? { load } : {}) });
const legend = (pens: LegendPen[], at: typeof Legend = Legend) => renderToStaticMarkup(React.createElement(at, { pens, prefix: '', mode: 'phone', width: 390,
    rows: 3, expandMax: 300, popMax: 400, onToggle: () => undefined, onSolo: () => undefined, onPoint: () => undefined }));

describe('a phone legend with Load times on', () => {
    test('has a way to its Pens sheet once a pen has times to say', () => {
        expect(legend([pen('0.42 s · query 0.35 s')])).toContain('data-testid="pcu-legend-more"');
    });

    test('has none while no pen has times (a bound pen, or a tag before its first read)', () => {
        expect(legend([pen('')])).not.toContain('data-testid="pcu-legend-more"');
        expect(legend([pen()])).not.toContain('data-testid="pcu-legend-more"');
    });
});

describe('a phone legend whose last pen folds away', () => {
    // (The focus was on the last pen when the first load time made it "+1 more".)
    class FocusedLast extends Legend {
        constructor(props: ConstructorParameters<typeof Legend>[0]) {
            super(props);
            this.state = { ...this.state, focus: 5 };
        }
    }
    const six = (load?: string) => [0, 1, 2, 3, 4, 5].map((i) => pen(load, `p${i}`));
    const stops = (html: string) => (html.match(/data-legend-key="[^"]*" tabindex="0"/g) ?? []).length;

    test('keeps a tab stop on a pen still shown', () => {
        const before = legend(six(), FocusedLast);
        const after = legend(six('0.42 s · query 0.35 s'), FocusedLast);
        // (Six pens fill its six cells: the way to the sheet takes the last one's place.)
        expect(before).not.toContain('data-testid="pcu-legend-more"');
        expect(after).toContain('+1 more');
        expect(stops(before)).toBe(1);
        expect(stops(after)).toBe(1);
    });
});
