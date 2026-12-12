/**
 * What every series of the chart's option is drawn with: emphasis and fading when a pen is pointed
 * at, a colour with opacity, and a custom series' item (the colours themselves: ink.ts). Pure.
 */

/**
 * Pointing at a pen in the legend: that pen stands out (ECharts emphasis, focus on its series),
 * every other series fades to 18%.
 */
export const EMPHASIS = { focus: 'series', blurScope: 'global' } as const;

/** A series faded while another is pointed at. */
/** How opaque a line, band, point or bar drawn from a read's provisional slices is, until the read's own answer comes. */
export const PROVISIONAL_OPACITY = 0.45;

/** How strong a bar's fill is: lighter while its period is still running, and lighter again from provisional slices. */
export function barStrength(running: boolean, provisional: boolean): number {
    return (running ? 0.4 : 0.85) * (provisional ? PROVISIONAL_OPACITY : 1);
}

export const BLUR = { lineStyle: { opacity: 0.18 }, itemStyle: { opacity: 0.18 }, areaStyle: { opacity: 0.05 } };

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
