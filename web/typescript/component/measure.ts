/**
 * Text widths for the chart's labels, measured with a canvas: the browser end of the label
 * fitting in chart/names.ts, whose functions take a measure function.
 */

/** Measures text with a canvas in a given CSS font, each string once. */
export function textMeasurer(font: string): (s: string) => number {
    const cache = new Map<string, number>();
    let ctx: CanvasRenderingContext2D | null = null;
    return (s: string) => {
        const hit = cache.get(s);
        if (hit !== undefined) return hit;
        if (!ctx && typeof document !== 'undefined') {
            try {
                ctx = document.createElement('canvas').getContext('2d');
            } catch {
                ctx = null;
            }
        }
        let w: number;
        if (ctx) {
            ctx.font = font;
            w = ctx.measureText(s).width;
        } else {
            // (No canvas, as in tests: about the width of the UI font at 12 px.)
            w = s.length * 6.6;
        }
        cache.set(s, w);
        return w;
    };
}
