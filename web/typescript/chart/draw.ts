/**
 * What every series of the chart's option is drawn with: emphasis and fading when a pen is pointed
 * at, the ink colours, a colour with opacity, and a custom series' item. Pure.
 */

/**
 * Pointing at a pen in the legend: that pen stands out (ECharts emphasis, focus on its series),
 * every other series fades to 18%.
 */
export const EMPHASIS = { focus: 'series', blurScope: 'global' } as const;

/** A series faded while another is pointed at. */
export const BLUR = { lineStyle: { opacity: 0.18 }, itemStyle: { opacity: 0.18 }, areaStyle: { opacity: 0.05 } };

export const INK = { primary: '#0b0b0b', secondary: '#52514e', muted: '#8a8984', grid: '#e6e5e0', surface: '#fcfcfb' };


/** A #rrggbb colour with opacity a. */
export function alpha(hex: string, a: number): string {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) {
        return hex;
    }
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * What a custom series draws for an item: these children and nothing else. (ECharts keeps a group's
 * old children when the new list is empty, so shading of limits since changed would stay drawn on a
 * chart that gets no further option, such as one on a range in the past.)
 */
export function group(children: unknown[]): Record<string, unknown> {
    return { type: 'group', $mergeChildren: false, children };
}
