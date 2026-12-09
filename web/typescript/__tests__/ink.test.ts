import * as fs from 'fs';
import * as path from 'path';
import { PropertyTree } from '@inductiveautomation/perspective-client';
import { layoutAxes } from '../chart/axes';
import { geometry } from '../chart/layout';
import { cssColor, FALSE_COLOR, Ink, inkOf, INK_PROPERTIES, LIGHT_INK, NOTE_COLOR, sameInk, themed, themedCss } from '../chart/ink';
import { limitExcursionFill, limitFill, limitInk, limitPieces, LIMIT_INK } from '../chart/limits';
import { limitDrawing, limitSeries } from '../chart/limitSeries';
import { alarmColor, buildOption, RenderPen } from '../chart/options';
import { readProps, themeClasses } from '../component/props';

const SCSS = fs.readFileSync(path.join(__dirname, '../scss/powerchart.scss'), 'utf8');

/** The custom properties a block of powerchart.scss sets (`:where(.pcu)` or `:where(.pcu.pcu--dark)`). */
function block(selector: string): Record<string, string> {
    const start = SCSS.indexOf(`${selector} {`);
    const body = SCSS.slice(start, SCSS.indexOf('\n}', start));
    return Object.fromEntries([...body.matchAll(/^\s*(--pcu-[a-z0-9-]+):\s*([^;]+);/gm)].map((m) => [m[1], m[2].trim()]));
}

/** An ink of the dark theme's values, as the browser would resolve them. */
const DARK: Ink = inkOf((p) => {
    const v = block(':where(.pcu.pcu--dark)')[p] ?? block(':where(.pcu)')[p];
    return v?.startsWith('#') ? v : '';
});

describe('themes', () => {
    test('the canvas\'s light ink is what the styles set for the light theme', () => {
        const light = block(':where(.pcu)');
        for (const [key, property] of Object.entries(INK_PROPERTIES)) {
            expect([property, light[property]]).toEqual([property, LIGHT_INK[key as keyof Ink]]);
        }
    });

    test('the dark theme sets every colour the light one sets, each to a colour of its own', () => {
        const light = block(':where(.pcu)');
        const dark = block(':where(.pcu.pcu--dark)');
        // (The chips over the chart follow the ink: in the dark theme they are light.)
        const followed = Object.keys(light).filter((k) => light[k].startsWith('var('));
        expect(followed).toEqual(['--pcu-inverse']);
        expect(Object.keys(light).filter((k) => !followed.includes(k) && !(k in dark))).toEqual([]);
        expect(Object.keys(dark).filter((k) => !(k in light))).toEqual([]);
        expect(sameInk(DARK, LIGHT_INK)).toBe(false);
        expect(DARK.surface).toBe('#1a1a19');
    });

    test('every colour of the styles is one of these properties: no colour of its own in a rule', () => {
        const rules = SCSS.slice(SCSS.indexOf('\n.pcu {'));
        // (Shadows are black in either theme.)
        const own = rules.split('\n').filter((l) => !l.trim().startsWith('//'))
            .flatMap((l) => l.match(/#[0-9a-f]{3,8}\b|rgba?\((?!0, ?0, ?0,)[^)]*\)/gi) ?? []);
        expect(own).toEqual([]);
    });

    test('the theme prop: light unless it says dark; the root\'s classes', () => {
        const tree = (values: Record<string, unknown>) => ({
            read: (p: string, d?: unknown) => (p in values ? values[p] : d),
            readString: (p: string, d?: string) => (typeof values[p] === 'string' ? values[p] as string : d),
            readBoolean: (p: string, d: boolean) => (typeof values[p] === 'boolean' ? values[p] as boolean : d)
        }) as unknown as PropertyTree;
        expect(readProps(tree({})).theme).toBe('light');
        expect(readProps(tree({ theme: 'dark' })).theme).toBe('dark');
        expect(readProps(tree({ theme: 'Dark' })).theme).toBe('light');
        expect(themeClasses('light')).toEqual(['pcu']);
        expect(themeClasses('dark', 'pcu-timerange')).toEqual(['pcu', 'pcu--dark', 'pcu-timerange']);
    });

    test('the props schemas offer the theme, light first', () => {
        for (const file of ['powerchartultra.props.json', 'powerchartultra.timerange.props.json']) {
            const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../common/src/main/resources', file), 'utf8'));
            expect([file, schema.properties.theme.enum, schema.properties.theme.default]).toEqual([file, ['light', 'dark'], 'light']);
        }
    });
});

describe('the canvas\'s colours from the styles', () => {
    test('a computed colour as the chart draws it: opaque as #rrggbb, else rgba(); none for nothing to show', () => {
        expect(cssColor('rgb(26, 26, 25)')).toBe('#1a1a19');
        expect(cssColor('rgb(255 0 128)')).toBe('#ff0080');
        expect(cssColor('rgba(10, 20, 30, 0.5)')).toBe('rgba(10,20,30,0.5)');
        expect(cssColor('rgb(10 20 30 / 50%)')).toBe('rgba(10,20,30,0.5)');
        expect(cssColor('rgba(0, 0, 0, 0)')).toBeNull();
        expect(cssColor('#ABCDEF')).toBe('#abcdef');
        expect(cssColor('')).toBeNull();
        expect(cssColor('banana')).toBeNull();
    });

    test('an override of one property colours the chart; one that does not read keeps the light theme\'s', () => {
        const ink = inkOf((p) => (p === '--pcu-grid' ? 'rgb(255, 0, 0)' : p === '--pcu-ink' ? 'nonsense' : 'rgba(0, 0, 0, 0)'));
        expect(ink).toEqual({ ...LIGHT_INK, grid: '#ff0000' });
    });

    test('the chart\'s own greys (a false state, a note without a colour) follow the theme; any other colour stays', () => {
        expect(themed(FALSE_COLOR, DARK)).toBe(DARK.stateOff);
        expect(themed(NOTE_COLOR, DARK)).toBe(DARK.secondary);
        expect(themed('#2a78d6', DARK)).toBe('#2a78d6');
        expect(themed(FALSE_COLOR, LIGHT_INK)).toBe(FALSE_COLOR);
        expect(themedCss(FALSE_COLOR)).toBe('var(--pcu-state-off)');
        expect(themedCss(NOTE_COLOR)).toBe('var(--pcu-ink-2)');
        expect(themedCss('#eb6834')).toBe('#eb6834');
    });

    test('the light theme draws as before', () => {
        expect(LIMIT_INK).toEqual({ hihi: '#c25a2b', hi: '#a66f00', lo: '#a66f00', lolo: '#c25a2b' });
        expect(limitFill()).toEqual({ hihi: 'rgba(194,90,43,0.085)', hi: 'rgba(250,178,25,0.1)', lo: 'rgba(250,178,25,0.1)',
            lolo: 'rgba(194,90,43,0.085)' });
        expect(limitExcursionFill().hi).toBe('rgba(166,111,0,0.2)');
        expect(alarmColor(4)).toBe('#d03b3b');
        expect(alarmColor(1)).toBe('#8a8984');
    });

    test('a dark ink draws the axes, grid, limits, alarms, lanes and labels in its colours', () => {
        const data = { mode: 'raw' as const, t: [0, 10, 20], v: [1, 3, 2] };
        const lane = { mode: 'raw' as const, t: [0, 10, 20], v: [0, 1, 0] };
        const pens: RenderPen[] = [
            { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid', visible: true, discrete: false, line: 'linear', data,
                limits: { levels: [{ level: 'hi', value: 2.5, typed: true }], draw: 'both', outside: true } },
            { id: 'b', name: 'B', unit: '', color: '#eb6834', dash: 'solid', visible: true, discrete: true, line: 'step', data: lane }
        ];
        const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data },
            { id: 'b', unit: '', side: 'auto', visible: true, discrete: true, data: lane }], 0, 30, false, {});
        const option = buildOption({ pens, layout, geometry: geometry(800, 300, layout), start: 0, end: 30, until: 30,
            tz: 'UTC', markers: 'auto', band: false, notes: [{ id: 'n', t: 5, text: 'Note' }],
            alarms: [{ path: 'x', name: 'x', label: 'x', priority: 'Critical', priorityLevel: 4, active: 12, clear: 14 }], ink: DARK }) as any;
        expect(option.xAxis[0].splitLine.lineStyle.color).toBe(DARK.grid);
        expect(option.xAxis[option.xAxis.length - 1].axisLabel.color).toBe(DARK.secondary);
        expect(option.yAxis[0].axisTick.lineStyle.color).toBe(DARK.muted);
        // (Beyond Hi the line is in the dark theme's Hi colour.)
        expect(option.visualMap[0].pieces.map((x: { color: string }) => x.color)).toContain(DARK.limitHi);
        const overlay = option.series.find((x: { id: string }) => x.id === 'overlay:0');
        expect(overlay.markLine.data[0].lineStyle.color).toBe(DARK.secondary);
        expect(overlay.markArea.data[0][0].itemStyle.color).toBe(`rgba(217,70,63,0.13)`);
        // (False in the lane is the dark theme's grey, true keeps its colour.)
        const fills = option.series.find((x: { id: string }) => x.id === 'lane:b').data.map((r: unknown[]) => r[4]);
        expect(fills).toEqual([DARK.stateOff, '#1f7a8c', DARK.stateOff]);
        expect(limitPieces([{ level: 'hi', value: 2, typed: true }], undefined, DARK)).toEqual([{ gt: 2, color: DARK.limitHi }]);
        expect(limitInk(DARK).hihi).toBe(DARK.limitHihi);
    });

    test('a limit\'s labels on the dark ink\'s raised ground, its lines in its colours', () => {
        const pen: RenderPen = { id: 'p', name: 'P', unit: '%', color: '#1f77b4', dash: 'solid', visible: true, discrete: false, line: 'linear' };
        const lim = { levels: [{ level: 'hihi' as const, value: 90, typed: true }], draw: 'line' as const, outside: false };
        const d = limitDrawing(pen, lim, { min: 0, max: 100 }, 200, false);
        d.labels[0].top = 10;
        const [shapes, labels] = limitSeries(pen, d, { min: 0, max: 100, plot: 0 }, 0, 0, DARK) as any[];
        const api = { coord: ([t, v]: [number, number]) => [t, 200 - v * 2] };
        const cs = { coordSys: { x: 0, y: 0, width: 300, height: 200 } };
        expect(shapes.renderItem(cs, api).children[0].style.stroke).toBe(DARK.limitHihi);
        expect(labels.renderItem(cs, api).children[0].style.backgroundColor).toBe('rgba(35,35,34,0.92)');
    });
});
