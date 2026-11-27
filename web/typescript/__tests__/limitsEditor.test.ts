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
        expect(shown).toContain('must be above Hi 82.0');
        expect(shown).toContain('must be below HiHi 70.0');
        expect(shown).toContain('data-testid="pcu-limits-restore"');
        expect(shown.match(/aria-invalid="true"/g)).toHaveLength(2);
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

    test('closed while values wait: they are dropped, and it says so', () => {
        const { ed, changes, discarded } = live({});
        ed.type('lo', '90');
        ed.componentWillUnmount();
        expect(changes).toEqual([]);
        expect(discarded).toEqual(['Lo 90.0 was above Hi 82.0, so the chart keeps its last limits']);
    });
});
