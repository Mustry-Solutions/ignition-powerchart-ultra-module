/** The component's props, read from the property tree. */
import { PropertyTree } from '@inductiveautomation/perspective-client';

export interface InitialPen {
    path?: string;
    name?: string;
    color?: string;
    unit?: string;
    format?: string;
}

export interface PowerChartProps {
    configuration: string;
    chartId: string;
    chartUrl: string;
    newChartUrl: string;
    urlState: boolean;
    urlKey: string;
    timeZone: string;
    initial: { pens: InitialPen[]; span: string; live: boolean; stacked: boolean };
    boundPens: unknown;
    annotations: unknown;
    panel: { open: boolean; width: number };
    readOnly: boolean;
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

export function readProps(tree: PropertyTree): PowerChartProps {
    const initial = (plain(tree.read('initial', {})) ?? {}) as Record<string, unknown>;
    const panel = (plain(tree.read('panel', {})) ?? {}) as Record<string, unknown>;
    return {
        configuration: tree.readString('configuration', 'default') || 'default',
        chartId: tree.readString('chartId', '') ?? '',
        chartUrl: tree.readString('chartUrl', '/trends/{chartId}') ?? '',
        newChartUrl: tree.readString('newChartUrl', '/trends') ?? '',
        urlState: tree.readBoolean('urlState', true),
        urlKey: (tree.readString('urlKey', 'pcu') || 'pcu').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'pcu',
        timeZone: tree.readString('timeZone', '') ?? '',
        initial: {
            pens: Array.isArray(initial.pens) ? (initial.pens as InitialPen[]) : [],
            span: typeof initial.span === 'string' ? initial.span : '8h',
            live: initial.live !== false,
            stacked: initial.stacked === true
        },
        boundPens: plain(tree.read('boundPens', [])),
        annotations: plain(tree.read('annotations', [])),
        panel: {
            open: panel.open !== false,
            width: typeof panel.width === 'number' && panel.width > 150 ? panel.width : 320
        },
        readOnly: tree.readBoolean('readOnly', false)
    };
}
