import { RenderPen, sameRenderPens } from '../chart/options';
import { PenData } from '../chart/series';

const data: PenData = { mode: 'raw', t: [1, 2], v: [3, 4] };
const pen = (over: Partial<RenderPen> = {}): RenderPen => ({
    id: 'p1', name: 'Level', unit: '%', color: '#336699', dash: 'solid', visible: true, discrete: false, line: 'linear',
    data,
    limits: { levels: [{ level: 'hi', value: 80, current: false }], draw: 'both', outside: true } as unknown as RenderPen['limits'],
    ...over
});

describe('the pens a chart option is built from', () => {
    test('pens rebuilt on a render with the same content draw the same chart', () => {
        expect(sameRenderPens([pen()], [pen()])).toBe(true);
    });

    test('a limit read again from its tag with a new setpoint draws again', () => {
        const moved = pen({ limits: { levels: [{ level: 'hi', value: 85, current: false }], draw: 'both', outside: true } as unknown as RenderPen['limits'] });
        expect(sameRenderPens([pen()], [moved])).toBe(false);
    });

    test('bars that finished loading (new data) draw again', () => {
        expect(sameRenderPens([pen()], [pen({ data: { ...data } })])).toBe(false);
        expect(sameRenderPens([pen({ data: undefined })], [pen()])).toBe(false);
    });

    test('a changed name, colour, style, state colour or comparison draws again', () => {
        expect(sameRenderPens([pen()], [pen({ name: 'Tank level' })])).toBe(false);
        expect(sameRenderPens([pen()], [pen({ color: '#000000' })])).toBe(false);
        expect(sameRenderPens([pen()], [pen({ style: 'bar' })])).toBe(false);
        expect(sameRenderPens([pen()], [pen({ stateColors: { 1: '#ff0000' } })])).toBe(false);
        expect(sameRenderPens([pen()], [pen({ compare: [] })])).toBe(false);
        expect(sameRenderPens([pen()], [pen(), pen({ id: 'p2' })])).toBe(false);
    });
});
