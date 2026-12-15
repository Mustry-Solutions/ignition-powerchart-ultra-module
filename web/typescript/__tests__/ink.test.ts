import * as fs from 'fs';
import * as path from 'path';
import { PropertyTree } from '@inductiveautomation/perspective-client';
import { layoutAxes } from '../chart/axes';
import { geometry } from '../chart/layout';
import {
    carryColours, cssColor, DARK_INK, fadeOf, FALSE_COLOR, Ink, InkFollower, inkOf, INK_PROPERTIES, LIGHT_INK, NOTE_COLOR, PCU_PROPERTIES,
    sameInk, themed, themedCss
} from '../chart/ink';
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

/** The same within the @supports block: the shades derived from their colour. */
function derived(selector: string): Record<string, string> {
    const supports = SCSS.slice(SCSS.indexOf('@supports (color: color-mix('));
    const start = supports.indexOf(`${selector} {`);
    const body = supports.slice(start, supports.indexOf('\n    }', start));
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
        expect(DARK).toEqual(DARK_INK);
    });

    test('the list of properties is the one the styles declare', () => {
        expect(PCU_PROPERTIES).toEqual(Object.keys(block(':where(.pcu)')));
    });

    test('the accent\'s, critical\'s and warning\'s shades are derived from them, in either theme, where a browser can', () => {
        const families = ['--pcu-accent-hover', '--pcu-accent-soft', '--pcu-accent-line', '--pcu-accent-ink', '--pcu-accent-faint',
            '--pcu-critical-hover', '--pcu-critical-soft', '--pcu-critical-line', '--pcu-critical-ink',
            '--pcu-warning-soft', '--pcu-warning-line', '--pcu-warning-ink'];
        for (const selector of [':where(.pcu)', ':where(.pcu.pcu--dark)']) {
            const d = derived(selector);
            expect(Object.keys(d)).toEqual(families);
            for (const [name, value] of Object.entries(d)) {
                const of = /^--pcu-(accent|critical|warning)-/.exec(name)![1];
                expect([name, value]).toEqual([name, expect.stringMatching(new RegExp(`^color-mix\\(in srgb, var\\(--pcu-${of}\\) \\d+%, `))]);
            }
            // (Each keeps a plain colour for a browser without color-mix().)
            const plain = block(selector);
            expect(families.filter((f) => !/^#[0-9a-f]{6}$/.test(plain[f] ?? ''))).toEqual([]);
        }
        // (The light theme's plain shades are the ones it always had.)
        expect(block(':where(.pcu)')['--pcu-accent-hover']).toBe('#256abf');
    });

    test('every color-mix() in a rule has a plain colour before it, for a browser without it', () => {
        const rules = SCSS.slice(SCSS.indexOf('\n.pcu {'));
        const declarations = rules.replace(/\/\/.*$/gm, '').split(/[;{}]/).map((d) => d.trim()).filter(Boolean);
        declarations.forEach((d, i) => {
            if (!d.includes('color-mix(')) return;
            const property = d.slice(0, d.indexOf(':'));
            expect([d, declarations[i - 1]]).toEqual([d, expect.stringMatching(new RegExp(`^${property}:(?![^]*color-mix)`))]);
        });
    });

    test('every colour of the styles is one of these properties: no colour of its own in a rule', () => {
        // (A plain colour just before the same property's color-mix() is that one's fallback.)
        const rules = SCSS.slice(SCSS.indexOf('\n.pcu {')).replace(/([\w-]+): [^;{}]*; (?=\1: [^;{}]*color-mix)/g, '');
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

    test('a colour in another form (a color-mix(), oklch()) is painted on a pixel and read back', () => {
        jest.isolateModules(() => {
            const painted: string[] = [];
            const pixel = {
                fillStyle: '', clearRect: () => undefined,
                fillRect() { painted.push(this.fillStyle); },
                getImageData() { return { data: this.fillStyle === 'oklch(70% 0.1 250)' ? [90, 160, 230, 255] : [0, 0, 0, 0] }; }
            };
            const g = globalThis as unknown as { document?: unknown };
            g.document = { createElement: () => ({ getContext: () => pixel }) };
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const fresh = require('../chart/ink') as typeof import('../chart/ink');
                expect(fresh.cssColor('oklch(70% 0.1 250)')).toBe('#5aa0e6');
                expect(fresh.cssColor('color(srgb 0.1 0.2 0.3)')).toBeNull();
                expect(painted).toEqual(['oklch(70% 0.1 250)', 'color(srgb 0.1 0.2 0.3)']);
            } finally {
                delete g.document;
            }
        });
        // (Without a canvas to paint on, such a colour is none: the theme's own stays.)
        expect(cssColor('oklch(70% 0.1 250)')).toBeNull();
    });

    test('a colour that cannot be read keeps the theme\'s own: the dark one\'s under the dark theme', () => {
        expect(inkOf(() => '', DARK_INK)).toEqual(DARK_INK);
        expect(inkOf((p) => (p === '--pcu-grid' ? 'rgb(1, 2, 3)' : 'oklch(nonsense)'), DARK_INK)).toEqual({ ...DARK_INK, grid: '#010203' });
    });

    test('a fade that still reads on a dark plot', () => {
        expect(fadeOf(LIGHT_INK)).toBe(0.18);
        expect(fadeOf(DARK_INK)).toBeGreaterThan(0.3);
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
        expect(overlay.markArea.data[0][0].itemStyle.color).toBe(`rgba(201,60,54,0.13)`);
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

describe('colours that follow the component', () => {
    test('carryColours: the theme and each property as the owner has it, a value set in its style too; one it lost is dropped', () => {
        const owner = { classList: { contains: (c: string) => c === 'pcu--dark' } } as unknown as Element;
        const computed: Record<string, string> = { '--pcu-surface': ' #1a1a19', '--pcu-accent': ' #00a050', '--pcu-accent-hover': 'color-mix(in srgb, #00a050 89%, #000000)' };
        const set = new Map<string, string>([['--pcu-grid', '#ff00ff']]);
        const classes = new Set<string>();
        const panel = {
            classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)) },
            style: { setProperty: (n: string, v: string) => set.set(n, v), removeProperty: (n: string) => set.delete(n) }
        } as unknown as HTMLElement;
        const g = globalThis as unknown as { getComputedStyle?: unknown };
        const asked: string[] = [];
        g.getComputedStyle = () => ({ getPropertyValue: (n: string) => { asked.push(n); return computed[n] ?? ''; } });
        try {
            carryColours(owner, panel);
        } finally {
            delete g.getComputedStyle;
        }
        expect([...classes]).toEqual(['pcu--dark']);
        expect(asked).toEqual(PCU_PROPERTIES);
        expect(Object.fromEntries(set)).toEqual({ '--pcu-surface': '#1a1a19', '--pcu-accent': '#00a050',
            '--pcu-accent-hover': 'color-mix(in srgb, #00a050 89%, #000000)' });
    });

    describe('InkFollower', () => {
        let frames: Array<() => void>;
        const g = globalThis as unknown as { window?: unknown };
        beforeEach(() => {
            frames = [];
            g.window = { requestAnimationFrame: (f: () => void) => frames.push(f), cancelAnimationFrame: () => { frames = []; } };
        });
        afterEach(() => { delete g.window; });

        function follower() {
            const root = { className: 'pcu', style: '', getAttribute: (_: string) => root.style };
            let grid = '#e6e5e0';
            const reads: number[] = [];
            const heard: Ink[] = [];
            const f = new InkFollower(() => root as unknown as HTMLElement, (ink) => heard.push(ink),
                () => { reads.push(1); return { ...LIGHT_INK, grid }; });
            let onLoad: ((e: Event) => void) | null = null;
            const doc = {
                head: {},
                addEventListener: (type: string, fn: (e: Event) => void, capture: boolean) => { if (type === 'load' && capture) onLoad = fn; },
                removeEventListener: (_type: string, fn: unknown) => { if (fn === onLoad) onLoad = null; }
            } as unknown as Document;
            return { f, root, doc, reads, heard, setGrid: (c: string) => { grid = c; }, load: (target: unknown) => onLoad?.({ target } as unknown as Event),
                listening: () => onLoad !== null };
        }

        test('a render reads the colours again only when the root\'s classes or style changed', () => {
            const t = follower();
            t.f.start(t.doc);
            expect(t.reads.length).toBe(1);
            for (let i = 0; i < 5; i++) t.f.check();
            expect(t.reads.length).toBe(1);
            t.root.className = 'pcu pcu--dark';
            t.f.check();
            expect(t.reads.length).toBe(2);
            t.root.style = '--pcu-grid: #ff00ff';
            t.f.check();
            t.f.check();
            expect(t.reads.length).toBe(3);
            // (Read, but the same colours: nothing to draw again.)
            expect(t.heard).toEqual([]);
            t.f.stop();
        });

        test('a stylesheet link that loads later: read again in the next frame, once, and heard when a colour changed', () => {
            const t = follower();
            t.f.start(t.doc);
            t.setGrid('#ff00ff');
            // (Not a stylesheet: nothing.)
            t.load({ nodeName: 'IMG' });
            t.load({ nodeName: 'LINK', rel: 'preload' });
            expect(frames.length).toBe(0);
            t.load({ nodeName: 'LINK', rel: 'stylesheet' });
            t.load({ nodeName: 'LINK', rel: 'stylesheet' });
            expect(frames.length).toBe(1);
            frames.shift()!();
            expect(t.reads.length).toBe(2);
            expect(t.heard.map((i) => i.grid)).toEqual(['#ff00ff']);
            expect(t.f.ink.grid).toBe('#ff00ff');
            t.f.stop();
            expect(t.listening()).toBe(false);
        });
    });
});
