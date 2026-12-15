/**
 * A bar pen's series: its bars as rectangles in time, the caps of bars beyond the plot. Pure.
 */
import { capLabelInset, FLAG_HALF } from './bars';
import { COMPARE_DASHES, compareColor, CompareCurve } from './compare';
import { alpha, barStrength, EMPHASIS, group, PROVISIONAL_OPACITY } from './draw';
import { formatValue } from './format';
import { fadeOf, Ink, LIGHT_INK } from './ink';
import { levelsAt, Limit, limitBreach, limitInk, periodLevels } from './limits';
import type { RenderPen } from './options';
import type { BarRect } from './marks';

/**
 * A pen's bars, drawn as rectangles in time by the chart itself (a custom series): ECharts' own
 * bars widen the axis they sit on to make room, which would move them off their times. Each bar
 * reaches from zero (or the bottom of the plot when the axis does not show zero) to its value.
 * One whose period has not ended yet (still filling) is lighter, with a dashed edge; one whose
 * period the view cuts (at the left or the right edge) fades out towards that edge, as it goes on
 * outside the view. Under the line pens: a line over a bar stays in view.
 */
export function barSeries(pen: RenderPen, plot: number, yi: number, rects: BarRect[],
    bad: Array<[number, number]>, start: number, end: number, limits: Limit[] = [], ink: Ink = LIGHT_INK): Record<string, unknown> {
    // (A bar beyond a limit is in that limit's colour, as a line is.)
    const limitColors = limitInk(ink);
    // (Against the limits as they were at the bar's start: a level that follows a pen steps with it.)
    const colorOf = (v: number, levels: Limit[]) => (levels.length ? limitBreach(v, levels) : null)?.level;
    return {
        id: `pen:${pen.id}`,
        ...(pen.data?.provisional ? { pcuProvisional: true } : {}),
        name: pen.name,
        type: 'custom',
        xAxisIndex: plot,
        yAxisIndex: yi,
        // (The value sets the y axis's range; the two times are the bar's edges.)
        encode: { x: [0, 1], y: 2 },
        data: rects,
        clip: true,
        animation: false,
        silent: true,
        emphasis: EMPHASIS,
        z: 2,
        renderItem: (params: any, api: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            const a = api.coord([api.value(0), api.value(2)]);
            const b = api.coord([api.value(1), 0]);
            const bottom = cs.y + cs.height;
            const base = Math.max(cs.y, Math.min(bottom, b[1]));
            const w = b[0] - a[0];
            // (A small gap between neighbours, while a bar is wide enough to keep one.)
            const gap = w > 6 ? 1.5 : 0;
            const running = api.value(3) === 1;
            const cut = api.value(4) as number;
            // (Against the limits at the bar's own moment, as its x-trace says: readings.reading.)
            const at = api.value(5);
            // (A bar per period against its levels at its start, or each where it is first known within the period: periodLevels.)
            const over = colorOf(api.value(2), typeof at === 'number' && Number.isFinite(at) ? levelsAt(limits, at) : periodLevels(limits, api.value(0), api.value(1)));
            const color = over ? limitColors[over] : pen.color;
            // (Provisional slices lighter, as their line is, until the pen's own answer comes.)
            const strong = barStrength(running, !!pen.data?.provisional);
            // (Drawn as far as the plot's edges, so a cut bar fades out where the view cuts it.)
            const x0 = Math.max(cs.x, a[0] + gap);
            const x1 = Math.min(cs.x + cs.width, b[0] - gap);
            const width = Math.max(1, x1 - x0);
            const fill = cut ? cutFill(color, strong, (cut & 1) !== 0, (cut & 2) !== 0, width) : alpha(color, strong);
            return {
                type: 'rect',
                shape: { x: x0, y: Math.min(a[1], base), width, height: Math.abs(base - a[1]),
                    r: w > 8 ? [(cut & 1) ? 0 : 2, (cut & 2) ? 0 : 2, 0, 0] : 0 },
                style: running ? { fill, stroke: pen.data?.provisional ? alpha(color, PROVISIONAL_OPACITY) : color, lineWidth: 1, lineDash: [3, 2] } : { fill },
                blur: { style: { opacity: 0.18 } }
            };
        },
        markArea: bad.length ? {
            silent: true,
            itemStyle: { color: alpha(ink.critical, 0.10), borderColor: alpha(ink.critical, 0.5), borderWidth: 0 },
            label: { show: false },
            data: bad.map(([a, b]) => [{ xAxis: Math.max(a, start) }, { xAxis: Math.min(b, end) }])
        } : undefined
    };
}

/**
 * A cut bar's fill: full strength, fading out over the last 32 px (at most 60% of the bar) towards
 * each edge the view cuts, the same on either side.
 */
function cutFill(color: string, strong: number, left: boolean, right: boolean, width: number): Record<string, unknown> {
    const weak = strong * 0.2;
    const fade = Math.min(0.6, 32 / width);
    const stops = [
        { offset: 0, color: alpha(color, left ? weak : strong) },
        { offset: left ? fade : 0, color: alpha(color, strong) },
        { offset: right ? 1 - fade : 1, color: alpha(color, strong) },
        { offset: 1, color: alpha(color, right ? weak : strong) }
    ];
    return { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops: stops, global: false };
}

/** The text of a bar's overflow cap: "▲ 102,138.9 so far". */
export function capText(v: number, dir: number, running: boolean, format?: string, unit?: string): string {
    return `${dir > 0 ? '▲' : '▼'} ${formatValue(v, format, unit || undefined)}${running ? ' so far' : ''}`;
}

/**
 * Bars beyond the plot (a period still filling that has outgrown the finished ones, or an axis
 * scaled by hand): at the edge where the bar is cut, a line across it and its value in a label
 * ("▲ 102,138.9 so far"), without hovering. Over the lines, so the value is never hidden. A
 * finished bar too narrow for its label keeps only the mark. `flags`: the note flags on its plot, each
 * from its flag to the end of its period (pixels from the plot's left); a label at the top goes below
 * a flag, or a period's title, it would cover.
 */
export function capSeries(pen: RenderPen, plot: number, yi: number, caps: BarRect[],
    unit: string | undefined, flags: Array<[number, number]>, ink: Ink = LIGHT_INK): Record<string, unknown> {
    return {
        id: `barcap:${pen.id}`,
        type: 'custom',
        xAxisIndex: plot,
        yAxisIndex: yi,
        encode: { x: [0, 1] },
        data: caps,
        clip: true,
        animation: false,
        silent: true,
        emphasis: EMPHASIS,
        z: 6,
        tooltip: { show: false },
        renderItem: (params: any, api: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            const x0 = Math.max(cs.x, api.coord([api.value(0), 0])[0]);
            const x1 = Math.min(cs.x + cs.width, api.coord([api.value(1), 0])[0]);
            const v = api.value(2) as number;
            const running = api.value(3) === 1;
            const up = (api.value(4) as number) > 0;
            const edge = up ? cs.y : cs.y + cs.height;
            const text = capText(v, up ? 1 : -1, running, pen.format, unit);
            const tw = text.length * 6.3 + 12;
            const children: any[] = [
                { type: 'line', shape: { x1: x0 + 1, y1: edge + (up ? 1 : -1), x2: x1 - 1, y2: edge + (up ? 1 : -1) },
                    style: { stroke: pen.color, lineWidth: 3 }, blur: { style: { opacity: 0.18 } } }
            ];
            if (running || x1 - x0 >= tw) {
                const cx = Math.max(cs.x + 2 + tw / 2, Math.min(cs.x + cs.width - 2 - tw / 2, (x0 + x1) / 2));
                // (Below the note flags at the top of the plot where one, or the title of a period beside
                // its flag, would sit under the label.)
                const flagged = up && flags.some(([a, b]) => cs.x + a - FLAG_HALF < cx + tw / 2 && cs.x + b + FLAG_HALF > cx - tw / 2);
                const inset = capLabelInset(flagged);
                children.push({ type: 'text', x: cx, y: up ? edge + inset : edge - inset,
                    style: { text, align: 'center', verticalAlign: up ? 'top' : 'bottom', fill: ink.primary,
                        font: '600 11px sans-serif', backgroundColor: alpha(ink.raised, 0.94), borderColor: pen.color,
                        borderWidth: 1, borderRadius: 3, padding: [2, 5] },
                    blur: { style: { opacity: fadeOf(ink) } } });
            }
            return group(children);
        }
    };
}

/**
 * A comparison of a bar pen: the bars of the earlier period, read with the same period and value
 * as the pen's own and moved forward by the comparison's shift, drawn as outlines in the
 * comparison's shade and dash over the pen's bars, so both read at once.
 */
export function compareBarSeries(pen: RenderPen, c: CompareCurve, plot: number, yi: number,
    rects: BarRect[]): Record<string, unknown> {
    const color = compareColor(pen.color, c.index);
    return {
        // (The first keeps the id pattern of the other comparison series: barcmp, barcmp1 ...)
        id: c.index === 0 ? `barcmp:${pen.id}` : `barcmp${c.index}:${pen.id}`,
        name: `${pen.name} (${c.label})`,
        type: 'custom',
        xAxisIndex: plot,
        yAxisIndex: yi,
        encode: { x: [0, 1], y: 2 },
        data: rects,
        clip: true,
        animation: false,
        silent: true,
        emphasis: EMPHASIS,
        z: 3,
        renderItem: (params: any, api: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            const a = api.coord([api.value(0), api.value(2)]);
            const b = api.coord([api.value(1), 0]);
            const bottom = cs.y + cs.height;
            const base = Math.max(cs.y, Math.min(bottom, b[1]));
            const w = b[0] - a[0];
            const gap = w > 6 ? 1.5 : 0;
            const x0 = Math.max(cs.x, a[0] + gap);
            const x1 = Math.min(cs.x + cs.width, b[0] - gap);
            return {
                type: 'rect',
                shape: { x: x0, y: Math.min(a[1], base), width: Math.max(1, x1 - x0), height: Math.abs(base - a[1]) },
                style: { fill: alpha(color, 0.08), stroke: color, lineWidth: 1.5, lineDash: COMPARE_DASHES[c.index % COMPARE_DASHES.length] },
                blur: { style: { opacity: 0.18 } }
            };
        }
    };
}
