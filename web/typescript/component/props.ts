/** The component's props, read from the property tree. */
import { PropertyTree } from '@inductiveautomation/perspective-client';
import { BoundRange, parseQuickRanges, QuickRange } from '../chart/timeRange';
import { StatKey, statColumnsOf } from '../chart/state';

/**
 * Whether the component is drawn in the Designer (design mode or preview). There it writes none
 * of its props: when a view is saved, the Designer exports every prop each component holds in its
 * browser (8.3.6, `exportPropertyTreeForSave`), so what a component wrote as it showed (the
 * Time Range's range with a source new each time, the chart's output) would be saved into the view.
 */
export function inDesigner(store: unknown): boolean {
    try {
        return !!(store as { view: { page: { parent: { isDesigner: boolean } } } }).view.page.parent.isDesigner;
    } catch {
        return false;
    }
}

export interface InitialPen {
    path?: string;
    name?: string;
    color?: string;
    unit?: string;
    format?: string;
    /** Its line's width in pixels (1 to 4) and dash, as a chart's pen keeps them. */
    width?: number;
    dash?: string;
    /** `linear` or `step`; unset, the line its tag info gives (showAs.defaultLine). */
    line?: string;
    /** Its limits from the start (as a pen's limits in the chart state). */
    limits?: unknown;
}

export interface PowerChartProps {
    configuration: string;
    chartId: string;
    chartUrl: string;
    newChartUrl: string;
    urlState: boolean;
    urlKey: string;
    /** Charts with the same group on a page share their time (range, Live, x-traces, hover); empty: none. */
    syncGroup: string;
    timeZone: string;
    initial: { pens: InitialPen[]; span: string; live: boolean; stacked: boolean };
    boundPens: unknown;
    annotations: unknown;
    /** Earlier starts to compare with (epoch ms or ISO text), each lined up with the chart's start. */
    compareTo: unknown;
    /** Chain View or Capsule Time of a condition, with its periods and references (chart/viewProp.ts); the same copy while its text is. */
    view: unknown;
    panel: { open: boolean; width: number };
    readOnly: boolean;
    /**
     * Whether the tag browser and search leave out tags that store no history, for this chart: true
     * or false overrides the configuration either way (it changes only what is listed), any other
     * value follows it. The gateway reads the prop itself and applies it; the browser only starts
     * its tag tree and search again when it changes.
     */
    hideTagsWithoutHistory: boolean | null;
    /** "clean": only the chart (for dashboards), no toolbar, panel or range controls. */
    display: 'full' | 'clean';
    cleanNavigation: boolean;
    liveDelivery: 'batched' | 'responsive';
    /** The range brush table's columns for this view (null: the defaults); a chart's own pick comes first. */
    brushColumns: StatKey[] | null;
    /** Clean display: the legend with the pen names under the plot (the values show on hover). */
    legend: boolean;
    /** A range to follow (a Time Range component's value): from and to (in its time zone), or start and end. */
    range: BoundRange;
    /** The time picker's quick ranges; undefined: the built-in list. */
    quickRanges?: QuickRange[];
    theme: Theme;
}

/** The colours a component is drawn in: the light or the dark set of its `--pcu-*` custom properties. */
export type Theme = 'light' | 'dark';

/** A theme prop as a theme: anything but `dark` is light. */
export function readTheme(tree: PropertyTree): Theme {
    return tree.readString('theme', 'light') === 'dark' ? 'dark' : 'light';
}

/** The classes of a component's root (`.pcu` and, dark, `.pcu--dark`; powerchart.scss). */
export function themeClasses(theme: Theme, ...more: string[]): string[] {
    return ['pcu', ...(theme === 'dark' ? ['pcu--dark'] : []), ...more];
}

function plain(x: unknown): unknown {
    // Property tree values may be observable proxies: hand the chart plain data.
    if (x === null || x === undefined || typeof x !== 'object') {
        return x;
    }
    try {
        return JSON.parse(JSON.stringify(x));
    } catch {
        return x;
    }
}

/** Per property tree, each prop read with plainProp: its JSON text and the plain copy handed out for it. */
const lastProps = new WeakMap<object, Map<string, { text: string; value: unknown }>>();

/**
 * A prop as plain data (see plain), the same copy as the last read of it from this tree while its
 * JSON text is the same: the props are read again on every change of any prop (a followed range
 * every few seconds), and the chart parses bound pens and annotations again for a new copy.
 */
export function plainProp(tree: object, name: string, raw: unknown): unknown {
    if (raw === null || raw === undefined || typeof raw !== 'object') return raw;
    let text: string;
    try {
        text = JSON.stringify(raw);
    } catch {
        return raw;
    }
    let byName = lastProps.get(tree);
    if (!byName) {
        byName = new Map();
        lastProps.set(tree, byName);
    }
    const last = byName.get(name);
    if (last && last.text === text) return last.value;
    const value = JSON.parse(text);
    byName.set(name, { text, value });
    return value;
}

export function readProps(tree: PropertyTree): PowerChartProps {
    const props = readAll(tree);
    // A clean chart on a dashboard: read only, no side panel, and it neither reads nor writes
    // the address bar (several on one page would fight over it).
    return props.display === 'clean' ? { ...props, readOnly: true, urlState: false, panel: { ...props.panel, open: false } } : props;
}

function readAll(tree: PropertyTree): PowerChartProps {
    const initial = (plain(tree.read('initial', {})) ?? {}) as Record<string, unknown>;
    const panel = (plain(tree.read('panel', {})) ?? {}) as Record<string, unknown>;
    return {
        configuration: tree.readString('configuration', 'default') || 'default',
        chartId: tree.readString('chartId', '') ?? '',
        chartUrl: tree.readString('chartUrl', '/trends/{chartId}') ?? '',
        newChartUrl: tree.readString('newChartUrl', '/trends') ?? '',
        urlState: tree.readBoolean('urlState', true),
        urlKey: (tree.readString('urlKey', 'pcu') || 'pcu').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'pcu',
        syncGroup: (tree.readString('syncGroup', '') ?? '').trim(),
        timeZone: tree.readString('timeZone', '') ?? '',
        initial: {
            pens: Array.isArray(initial.pens) ? (initial.pens as InitialPen[]) : [],
            span: typeof initial.span === 'string' ? initial.span : '8h',
            live: initial.live !== false,
            stacked: initial.stacked === true
        },
        boundPens: plainProp(tree, 'boundPens', tree.read('boundPens', [])),
        annotations: plainProp(tree, 'annotations', tree.read('annotations', [])),
        compareTo: plainProp(tree, 'compareTo', tree.read('compareTo', [])),
        view: plainProp(tree, 'view', tree.read('view', {})),
        panel: {
            open: panel.open !== false,
            width: typeof panel.width === 'number' && panel.width > 150 ? panel.width : 320
        },
        readOnly: tree.readBoolean('readOnly', false),
        hideTagsWithoutHistory: listingChoice(tree.read('hideTagsWithoutHistory', null)),
        display: tree.readString('display', 'full') === 'clean' ? 'clean' : 'full',
        cleanNavigation: tree.readBoolean('cleanNavigation', false),
        liveDelivery: tree.readString('liveDelivery', 'batched') === 'responsive' ? 'responsive' : 'batched',
        brushColumns: statColumnsOf(plain(tree.read('brushColumns', null))),
        legend: tree.readBoolean('legend', true),
        range: rangeOf(plain(tree.read('range', {}))),
        quickRanges: parseQuickRanges(plain(tree.read('quickRanges', undefined))),
        theme: readTheme(tree)
    };
}

/** The hideTagsWithoutHistory prop: true or false as set, anything else (null, unset, text) follows the configuration. */
function listingChoice(x: unknown): boolean | null {
    return typeof x === 'boolean' ? x : null;
}

/** A range prop as the chart can use it: from and to as text, start and end as finite numbers. */
function rangeOf(x: unknown): PowerChartProps['range'] {
    if (!x || typeof x !== 'object') return {};
    const o = x as Record<string, unknown>;
    const out: PowerChartProps['range'] = {};
    if (typeof o.from === 'string' && o.from.trim()) out.from = o.from.trim();
    if (typeof o.to === 'string' && o.to.trim()) out.to = o.to.trim();
    if (typeof o.start === 'number' && Number.isFinite(o.start)) out.start = o.start;
    if (typeof o.end === 'number' && Number.isFinite(o.end)) out.end = o.end;
    if (typeof o.timeZone === 'string' && o.timeZone.trim()) out.timeZone = o.timeZone.trim();
    if (typeof o.source === 'string' && o.source) out.source = o.source;
    return out;
}
