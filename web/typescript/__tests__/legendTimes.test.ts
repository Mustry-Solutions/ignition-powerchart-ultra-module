import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LegendPen } from '../chart/legend';
import { Legend } from '../component/Legend';

const pen = (load?: string): LegendPen => ({ id: 'p1', color: '#2a78d6', dash: 'solid', style: 'line', unit: '', visible: true, tip: '',
    label: { kind: 'bound', rel: [], keep: new Set(), text: 'Lab result', full: 'Lab result' },
    ...(load !== undefined ? { load } : {}) });
const legend = (pens: LegendPen[]) => renderToStaticMarkup(React.createElement(Legend, { pens, prefix: '', mode: 'phone', width: 390,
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
