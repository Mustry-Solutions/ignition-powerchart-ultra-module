/**
 * The colours the chart's canvas is drawn with. They are the component's `--pcu-*` custom
 * properties (powerchart.scss), so a theme, a style or a style class that sets one colours the
 * chart as it colours the rest. The canvas cannot read a custom property itself: the component
 * reads each one as the browser resolves it (`readInk`) and hands them in. Pure but for `readInk`
 * and `carryColours`.
 */

export interface Ink {
    /** Text on the chart: limit labels, note and alarm labels. `--pcu-ink`. */
    primary: string;
    /** Axis labels, units, a step lane's header, note bands. `--pcu-ink-2`. */
    secondary: string;
    /** Axis lines and ticks. `--pcu-ink-3`. */
    muted: string;
    /** Grid lines. `--pcu-grid`. */
    grid: string;
    /** The plot's ground: the edges between a lane's states, a marker's ring. `--pcu-surface`. */
    surface: string;
    /** The ground of labels on the plot (limits, bar caps, notes) and of a line's stitch beyond a limit. `--pcu-raised`. */
    raised: string;
    /** Text on a state's colour. `--pcu-on-fill`. */
    onFill: string;
    /** Bad quality and critical alarms. `--pcu-critical`. */
    critical: string;
    /** High priority alarms. `--pcu-serious`. */
    serious: string;
    /** Medium priority alarms, and the band beyond a Hi or Lo limit. `--pcu-warning`. */
    warning: string;
    /** Hi and Lo limits. `--pcu-limit-hi`. */
    limitHi: string;
    /** HiHi and LoLo limits. `--pcu-limit-hihi`. */
    limitHihi: string;
    /** False, off and 0 in a step lane (FALSE_COLOR). `--pcu-state-off`. */
    stateOff: string;
    /** The part of a range not read yet. `--pcu-future`. */
    future: string;
}

/** The light theme's, as powerchart.scss sets them. */
export const LIGHT_INK: Ink = {
    primary: '#0b0b0b', secondary: '#52514e', muted: '#8a8984', grid: '#e6e5e0', surface: '#fcfcfb', raised: '#ffffff',
    onFill: '#ffffff', critical: '#d03b3b', serious: '#ec835a', warning: '#fab219', limitHi: '#a66f00', limitHihi: '#c25a2b',
    stateOff: '#c8c7c1', future: '#5b7fa6'
};

/** False, off and 0 in a step lane when no colour is set for it (discrete.stateColor). */
export const FALSE_COLOR = '#c8c7c1';

/** A note's colour when none is picked (the note dialog's, and a chart's own note without one). */
export const NOTE_COLOR = '#52514e';

/**
 * A colour of a chart's data as drawn: the chart's own neutral defaults, kept with its data or
 * picked by nothing (a false state's grey, a note's grey), in the theme's colours, so they read on
 * a dark plot too; any other colour as it is.
 */
export function themed(color: string, ink: Ink): string {
    return color === FALSE_COLOR ? ink.stateOff : color === NOTE_COLOR ? ink.secondary : color;
}

/** The same for the page's styles (the x-trace, the legend, the notes list). */
export function themedCss(color: string): string {
    return color === FALSE_COLOR ? 'var(--pcu-state-off)' : color === NOTE_COLOR ? 'var(--pcu-ink-2)' : color;
}

/** The custom property each colour is read from. */
export const INK_PROPERTIES: Record<keyof Ink, string> = {
    primary: '--pcu-ink', secondary: '--pcu-ink-2', muted: '--pcu-ink-3', grid: '--pcu-grid', surface: '--pcu-surface',
    raised: '--pcu-raised', onFill: '--pcu-on-fill', critical: '--pcu-critical', serious: '--pcu-serious', warning: '--pcu-warning',
    limitHi: '--pcu-limit-hi', limitHihi: '--pcu-limit-hihi', stateOff: '--pcu-state-off', future: '--pcu-future'
};

/**
 * A colour as a browser's computed style says it (`rgb(r, g, b)`, `rgba(r, g, b, a)`), as `#rrggbb`
 * when it is opaque (what the chart's colour helpers take) and `rgba(...)` when not. Null for
 * anything else, and for a colour with nothing of it showing.
 */
export function cssColor(text: string): string | null {
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(text.trim());
    if (!m) return /^#[0-9a-f]{6}$/i.test(text.trim()) ? text.trim().toLowerCase() : null;
    const [r, g, b] = [m[1], m[2], m[3]].map((x) => Math.max(0, Math.min(255, Math.round(Number(x)))));
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4]) / (m[5] ? 100 : 1)));
    if (!(a > 0)) return null;
    if (a >= 1) return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
    return `rgba(${r},${g},${b},${+a.toFixed(3)})`;
}

/**
 * The ink from each property's colour as the browser resolves it (`resolve`: a property's
 * computed colour, empty when it has none); a colour that cannot be read keeps the light theme's.
 */
export function inkOf(resolve: (property: string) => string): Ink {
    const out = { ...LIGHT_INK };
    for (const key of Object.keys(INK_PROPERTIES) as Array<keyof Ink>) {
        const c = cssColor(resolve(INK_PROPERTIES[key]) ?? '');
        if (c) out[key] = c;
    }
    return out;
}

export function sameInk(a: Ink, b: Ink): boolean {
    return (Object.keys(INK_PROPERTIES) as Array<keyof Ink>).every((k) => a[k] === b[k]);
}

/**
 * The ink of the chart in `el` (an element inside the component's `.pcu` root): each property
 * resolved as a colour on one probe each, all read after one style pass.
 */
export function readInk(el: HTMLElement): Ink {
    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none';
    const keys = Object.keys(INK_PROPERTIES) as Array<keyof Ink>;
    const probes = keys.map((k) => {
        const probe = document.createElement('span');
        // (Transparent when the property is not set: read as none, so the light theme's stays.)
        probe.style.color = `var(${INK_PROPERTIES[k]}, transparent)`;
        box.appendChild(probe);
        return probe;
    });
    el.appendChild(box);
    try {
        const colors = new Map(keys.map((k, i) => [INK_PROPERTIES[k], getComputedStyle(probes[i]).color]));
        return inkOf((p) => colors.get(p) ?? '');
    } finally {
        box.remove();
    }
}

/**
 * A part of the component drawn outside its root (the time picker's panel, on the page itself):
 * the root's theme and every `--pcu-*` value it has, from its style, style classes or
 * stylesheets, carried onto it, so it is drawn in the same colours.
 */
export function carryColours(from: Element, to: HTMLElement): void {
    to.classList.toggle('pcu--dark', from.classList.contains('pcu--dark'));
    const style = getComputedStyle(from);
    for (let i = 0; i < style.length; i++) {
        const name = style[i];
        if (name.startsWith('--pcu-')) to.style.setProperty(name, style.getPropertyValue(name));
    }
}
