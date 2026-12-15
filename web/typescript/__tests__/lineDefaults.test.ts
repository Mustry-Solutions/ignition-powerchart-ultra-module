import { defaultLine, LineDefaults } from '../chart/showAs';
import { normalizeState, PenState, viewLine, viewPen } from '../chart/state';
import { TagNodeInfo } from '../chart/penFacts';

const info = (path: string, extra: Partial<TagNodeInfo> = {}): TagNodeInfo => ({
    path, name: path.split('/').pop() ?? path, friendlyName: '', unit: '', format: '', dataType: 'Float8',
    discrete: false, history: true, historyProvider: 'Core', ...extra
});
const tagPen = (id: string, path: string, line: PenState['line'] = 'linear'): PenState =>
    ({ id, kind: 'tag', path, color: '#123456', visible: true, axis: 'auto', line });

describe('the line a new tag pen starts with', () => {
    test('a step line for a tag whose history holds each value, and for states; else a line', () => {
        expect(defaultLine(info('[default]Plant/Setpoint', { historyDiscrete: true }))).toBe('step');
        expect(defaultLine(info('[default]Plant/Running', { discrete: true, dataType: 'Boolean' }))).toBe('step');
        expect(defaultLine(info('[default]Plant/Flow'))).toBe('linear');
        expect(defaultLine(undefined)).toBe('linear');
    });

    test('a pen added before its tag info was known takes the line it gives once known', () => {
        const d = new LineDefaults();
        const sp = tagPen('p1', '[default]Plant/Setpoint');
        const flow = tagPen('p2', '[default]Plant/Flow');
        d.mark(sp);
        d.mark(flow);
        // (Not known yet: nothing changes.)
        expect(d.settle([sp, flow], {})).toBeNull();
        const pens = d.settle([sp, flow], {
            '[default]plant/setpoint': info('[default]Plant/Setpoint', { historyDiscrete: true }),
            '[default]plant/flow': info('[default]Plant/Flow')
        });
        expect(pens?.map((p) => p.line)).toEqual(['step', 'linear']);
        // Settled once: the step line then is the pen's own, which a later read never changes again.
        expect(d.settle(pens!, { '[default]plant/setpoint': info('[default]Plant/Setpoint') })).toBeNull();
    });

    test('a line set by a person, a saved chart or a link is never replaced', () => {
        const d = new LineDefaults();
        const sp = tagPen('p1', '[default]Plant/Setpoint');
        d.mark(sp);
        const known = { '[default]plant/setpoint': info('[default]Plant/Setpoint', { historyDiscrete: true }) };
        // Changed by hand before its info came (Show as, its colour): a new pen object, its line kept.
        expect(d.settle([{ ...sp, color: '#654321' }], known)).toBeNull();
        // A saved chart or a link with the same pen id: read anew, never marked.
        const saved = normalizeState({ pens: [{ id: 'p1', kind: 'tag', path: '[default]Plant/Setpoint', line: 'linear' }] }, Date.now());
        expect(d.settle(saved.pens, known)).toBeNull();
        // Unmarked pens of any kind are left alone.
        expect(d.settle([tagPen('p3', '[default]Plant/Setpoint')], known)).toBeNull();
    });

    test('a tag whose info could not be read keeps its line', () => {
        const d = new LineDefaults();
        const sp = tagPen('p1', '[default]Plant/Setpoint');
        d.mark(sp);
        expect(d.settle([sp], { '[default]plant/setpoint': { error: 'not allowed' } })).toBeNull();
        expect(d.settle([sp], { '[default]plant/setpoint': info('[default]Plant/Setpoint', { historyDiscrete: true }) })).toBeNull();
    });

    test('settles nothing and copies no pens while none waits', () => {
        const d = new LineDefaults();
        const pens = [tagPen('p1', '[default]Plant/Setpoint')];
        const known = { '[default]plant/setpoint': info('[default]Plant/Setpoint', { historyDiscrete: true }) };
        expect(d.settle(pens, known)).toBeNull();
        // Marked twice, settled once: nothing waits after.
        d.mark(pens[0]);
        d.mark(pens[0]);
        expect(d.settle(pens, known)?.[0].line).toBe('step');
        expect(d.settle(pens, known)).toBeNull();
    });

    test('a view pen keeps the line its view gives, linear or step; anything else is none', () => {
        expect(viewPen({ path: '[default]Plant/Setpoint', line: 'linear' }, [])?.line).toBe('linear');
        expect(viewPen({ path: '[default]Plant/Flow', line: 'step' }, [])?.line).toBe('step');
        expect(viewPen({ path: '[default]Plant/Flow' }, [])?.line).toBe('linear');
        expect(viewLine({ path: '[default]Plant/Flow', line: 'curved' })).toBeUndefined();
        expect(viewLine({ path: '[default]Plant/Flow' })).toBeUndefined();
        expect(viewLine({ line: 'step' })).toBe('step');
    });
});
