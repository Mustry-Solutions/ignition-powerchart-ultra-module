import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveLimits } from '../chart/limits';
import { PenState } from '../chart/state';
import { LimitsEditor, notFollowed } from '../component/LimitsEditor';

const pen: PenState = { id: 'p1', kind: 'tag', path: '[default]Tank/Level', color: '#2a78d6', visible: true, axis: 'auto', line: 'linear',
    limits: {} };
const source = { levels: { hi: { value: 82, from: 'alarm High' } } };
const editor = (extra: Record<string, unknown> = {}) => React.createElement(LimitsEditor, { pen, kind: 'tag', source,
    resolved: resolveLimits(pen.limits, source), unit: '%', onChange: () => undefined, onShown: () => undefined, ...extra });

describe('the limits editor', () => {
    test('two editors on one page (two charts, the same pen id) never share an input id', () => {
        const html = renderToStaticMarkup(React.createElement('div', null, editor(), editor()));
        const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
        // (Per level its field and the note beside it.)
        expect(ids.length).toBe(16);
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

    test('a level its tag does not give reads "Not set", greyed, never as a level drawn', () => {
        const html = renderToStaticMarkup(editor());
        expect(html).toMatch(/data-level="hihi"[^>]*>/);
        expect(html).toContain('placeholder="Not set"');
        expect(html).toContain('the tag has none');
        expect(html).not.toContain('None');
        expect(html).toMatch(/pcu-limits__row--unset" data-testid="pcu-limit-row" data-level="hihi"/);
    });

    /** An editor as React holds it, its state updated at once, and what it passed on. */
    function live(start: PenState['limits']) {
        const changes: Array<PenState['limits']> = [];
        const discarded: string[] = [];
        const props: any = { pen: { ...pen, limits: start }, kind: 'tag', source: tagSource, resolved: resolveLimits(start, tagSource), unit: '%',
            format: '0.0', onShown: () => undefined, onDiscarded: (t: string) => discarded.push(t),
            onChange: (patch: Partial<PenState>) => {
                changes.push(patch.limits);
                props.pen = { ...props.pen, limits: patch.limits };
                props.resolved = resolveLimits(patch.limits, tagSource);
            } };
        const ed: any = new LimitsEditor(props);
        ed.props = props;
        ed.setState = (u: any) => { ed.state = { ...ed.state, ...(typeof u === 'function' ? u(ed.state, ed.props) : u) }; };
        return { ed, changes, discarded, html: () => renderToStaticMarkup(ed.render()) };
    }
    const tagSource = { levels: { hihi: { value: 88, from: 'alarm High high' }, hi: { value: 82, from: 'alarm High' }, lo: { value: 42, from: 'alarm Low' } } };

    test('HiHi typed below Hi waits beside the fields: the chart keeps its limits, which can be restored', () => {
        const { ed, changes, html } = live({ draw: 'both' });
        ed.type('hihi', '70');
        expect(changes).toEqual([]);
        expect(ed.state.held).toEqual({ draw: 'both', hihi: 70 });
        const shown = html();
        // (Only the field typed is marked, its message naming the level it clashes with.)
        expect(shown).toContain('must be above Hi 82.0');
        expect(shown).not.toContain('must be below HiHi 70.0');
        expect(shown).toContain('Out of order: HiHi 70.0 must be above Hi 82.0.');
        expect(shown).toContain('data-testid="pcu-limits-restore"');
        expect(shown.match(/aria-invalid="true"/g)).toHaveLength(1);
        // (How they are drawn still applies.)
        ed.patch({ draw: 'line' });
        expect(changes).toEqual([{ draw: 'line' }]);
        // (Restored: back to the chart's limits.)
        ed.restore();
        expect(ed.state.held).toBeNull();
        expect(html()).not.toContain('must be above');
        // (Typed in order: taken on.)
        ed.type('hihi', '95');
        expect(changes[changes.length - 1]).toEqual({ draw: 'line', hihi: 95 });
        expect(ed.state.held).toBeNull();
    });

    test('Hi typed under Lo and LoLo: only Hi is marked, naming its neighbour; then "abc": every message from the fields as they are', () => {
        const { ed, changes, html } = live({});
        ed.type('hi', '30');
        let shown = html();
        const note = (level: string) => new RegExp(`data-level="${level}".*?data-testid="pcu-limit-from">([^<]*)<`).exec(shown)![1];
        expect(note('hi')).toBe('must be above Lo 42.0');
        expect(note('lo')).toBe('alarm Low');
        expect(shown.match(/aria-invalid="true"/g)).toHaveLength(1);
        expect(shown).toContain('Out of order: Hi 30.0 must be above Lo 42.0.');
        // (Not a number: no conflict is left to tell, nor a stale "Out of order"; the chart keeps its Hi.)
        ed.type('hi', 'abc');
        shown = html();
        expect(note('hi')).toBe('not a number');
        expect(note('lo')).toBe('alarm Low');
        expect(shown).not.toContain('must be');
        expect(shown).not.toContain('Out of order');
        expect(ed.state.held).toBeNull();
        expect(changes).toEqual([]);
        // (Too large: said so, with the bound.)
        ed.type('hi', '1e20');
        shown = html();
        expect(note('hi')).toBe('too large: at most 1e15');
        // (Lo typed later above Hi: now Lo is the one marked.)
        ed.type('hi', '50');
        ed.type('lo', '60');
        shown = html();
        expect(note('lo')).toBe('must be below Hi 50.0');
        expect(note('hi')).toBe('typed');
        expect(shown.match(/aria-invalid="true"/g)).toHaveLength(1);
    });

    test('a field that does not read while others wait out of order: the box says which field the chart waits for', () => {
        const { ed, html } = live({});
        ed.type('lo', '85');
        // (Lo 85 over the tag's Hi 82: held. Then Hi as text: Lo is in order with what is left, the chart still waits.)
        ed.type('hi', 'x');
        const shown = html();
        expect(ed.state.held).not.toBeNull();
        expect(shown).toContain('The chart keeps its last limits until Hi reads as a number.');
    });

    test('on a range in the past, levels from the tag are said to be its setpoints now', () => {
        const { ed, html } = live({});
        expect(html()).not.toContain('pcu-limits-current');
        ed.props.inPast = true;
        expect(html()).toContain('data-testid="pcu-limits-current"');
        expect(html()).toContain('the chart calls them current');
    });

    test('closed while values wait: they are dropped, and it says so', () => {
        const { ed, changes, discarded } = live({});
        ed.type('lo', '90');
        ed.componentWillUnmount();
        expect(changes).toEqual([]);
        expect(discarded).toEqual(['Lo 90.0 must be below Hi 82.0, so the chart keeps its last limits']);
    });

    test('round 3: closed on two typed levels out of order, it says what the field said, in the pen\'s format with large values grouped', () => {
        const { ed, discarded, html } = live({});
        ed.type('hihi', '99');
        ed.type('hi', '1e9');
        const shown = html();
        expect(shown).toContain('must be below HiHi 99.0');
        expect(shown).toContain('Out of order: Hi 1,000,000,000.0 must be below HiHi 99.0.');
        ed.componentWillUnmount();
        expect(discarded).toEqual(['Hi 1,000,000,000.0 must be below HiHi 99.0, so the chart keeps its last limits']);
    });
});

describe('a level from a pen', () => {
    const tagSource = { levels: { hi: { value: 82, from: 'alarm High' } } };
    const pens = [{ id: 'p2', name: 'Setpoint', color: '#c33', unit: '%', latest: 85 }];
    function live(start: PenState['limits']) {
        const changes: Array<PenState['limits']> = [];
        const props: any = { pen: { ...pen, limits: start }, kind: 'tag', source: tagSource, resolved: resolveLimits(start, tagSource), unit: '%',
            format: '0.0', pens, onShown: () => undefined,
            onChange: (patch: Partial<PenState>) => {
                changes.push(patch.limits);
                props.pen = { ...props.pen, limits: patch.limits };
                props.resolved = resolveLimits(patch.limits, tagSource);
            } };
        const ed: any = new LimitsEditor(props);
        ed.props = props;
        ed.setState = (u: any) => { ed.state = { ...ed.state, ...(typeof u === 'function' ? u(ed.state, ed.props) : u) }; };
        return { ed, changes, html: () => renderToStaticMarkup(ed.render()) };
    }

    test('lists the pens to drag or pick, and picked, the level follows it in place of its value', () => {
        const { ed, changes, html } = live({});
        expect(html()).toContain('data-testid="pcu-limits-penchip"');
        expect(html()).not.toContain('data-testid="pcu-limits-pick"');
        ed.setState({ picking: 'p2' });
        expect(html()).toContain('aria-label="Hi follows Setpoint"');
        ed.follow('hi', 'p2');
        expect(changes[changes.length - 1]).toEqual({ pens: { hi: 'p2' } });
        expect(ed.state.picking).toBeNull();
        const shown = html();
        expect(shown).toMatch(/data-level="hi" data-follows="p2"/);
        expect(shown).toContain('data-testid="pcu-limit-pen"');
        expect(shown).toContain('aria-label="Hi stops following Setpoint"');
        // (A pen that is not offered is never followed.)
        ed.follow('lo', 'p9');
        expect(changes).toHaveLength(1);
        // (Stopped: back to its source's value.)
        ed.unfollow('hi');
        expect(changes[changes.length - 1]).toEqual({});
        expect(html()).not.toContain('data-follows=');
    });

    test('a condition or the pen itself is never offered, and dropped says why', () => {
        const self = { id: 'p1', name: 'Tank/Level', color: '#2a78d6', unit: '%', notLevel: 'self' as const };
        const cond = { id: 'k1', name: 'Running', color: '#999', unit: '', notLevel: 'condition' as const };
        expect([notFollowed(self), notFollowed(cond)]).toEqual(['a level does not follow its own pen', 'a condition gives periods, no value']);
        const html = renderToStaticMarkup(editor({ pens: [...pens, self, cond] }));
        expect(html).toContain('Setpoint');
        expect(html).not.toContain('Running');
    });

    test('a level following a pen no longer on the chart says so', () => {
        const { ed, html } = live({ pens: { hi: 'p2', lo: 'p2' } });
        expect(html().match(/data-testid="pcu-limit-pen"/g)).toHaveLength(2);
        ed.props.pens = [];
        expect(html()).toContain('(gone)');
        expect(html()).toContain('Its pen is no longer on the chart');
        expect(html()).not.toContain('data-testid="pcu-limits-pens"');
    });
});
