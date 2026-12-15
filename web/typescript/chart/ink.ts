/**
 * The colours the chart's canvas is drawn with. They are the component's `--pcu-*` custom
 * properties (powerchart.scss), so a theme, a style or a style class that sets one colours the
 * chart as it colours the rest. The canvas cannot read a custom property itself: the component
 * reads each one as the browser resolves it (`readInk`, `InkFollower`) and hands them in. Pure but
 * for those, `cssColor` and `carryColours`.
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

/** The dark theme's, as powerchart.scss sets them. */
export const DARK_INK: Ink = {
    primary: '#ececea', secondary: '#a6a59f', muted: '#76756f', grid: '#2e2e2b', surface: '#1a1a19', raised: '#232322',
    onFill: '#ffffff', critical: '#c93c36', serious: '#f18a59', warning: '#fbb315', limitHi: '#e0a526', limitHihi: '#f07f4f',
    stateOff: '#4a4945', future: '#7b9cc4'
};

/** Every custom property of the component's colours, as powerchart.scss declares them. */
export const PCU_PROPERTIES = [
    '--pcu-surface', '--pcu-surface-2', '--pcu-raised', '--pcu-line', '--pcu-grid', '--pcu-ink', '--pcu-ink-2', '--pcu-ink-3',
    '--pcu-inverse', '--pcu-inverse-ink', '--pcu-inverse-accent', '--pcu-scrim',
    '--pcu-accent', '--pcu-accent-hover', '--pcu-accent-soft', '--pcu-accent-line', '--pcu-accent-ink', '--pcu-accent-faint', '--pcu-on-fill',
    '--pcu-critical', '--pcu-critical-hover', '--pcu-critical-soft', '--pcu-critical-line', '--pcu-critical-ink', '--pcu-serious',
    '--pcu-warning', '--pcu-warning-soft', '--pcu-warning-line', '--pcu-warning-ink', '--pcu-good',
    '--pcu-limit-hi', '--pcu-limit-hihi', '--pcu-state-off', '--pcu-future',
    '--pcu-star', '--pcu-star-ink', '--pcu-tree-provider', '--pcu-tree-folder'
];

/**
 * How much of a shape on the chart shows while another pen is pointed at or edited: 18% on a light
 * plot, more on a dark one, where text and thin shapes at 18% all but vanish.
 */
export function fadeOf(ink: Ink): number {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(ink.surface);
    if (!m) return 0.18;
    const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.4 ? 0.36 : 0.18;
}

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
 * A colour as a browser's computed style says it, as `#rrggbb` when it is opaque (what the chart's
 * colour helpers take) and `rgba(...)` when not. `rgb()` and `rgba()` are read here; any other form
 * a browser may give (`color(srgb ...)` for a `color-mix()`, `oklch(...)`) is painted on a pixel
 * and read back. Null for what is no colour, and for a colour with nothing of it showing.
 */
export function cssColor(text: string): string | null {
    const t = text.trim();
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(t);
    if (m) {
        const a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
        return hexOrRgba([m[1], m[2], m[3]].map(Number), a);
    }
    if (/^#[0-9a-f]{6}$/i.test(t)) return t.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(t)) return t.toLowerCase().replace(/[0-9a-f]/g, '$&$&');
    if (!t || t === 'transparent') return null;
    return painted(t);
}

function hexOrRgba(rgb: number[], alpha: number): string | null {
    const [r, g, b] = rgb.map((x) => Math.max(0, Math.min(255, Math.round(x))));
    const a = Math.max(0, Math.min(1, alpha));
    if (!(a > 0)) return null;
    if (a >= 1) return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
    return `rgba(${r},${g},${b},${+a.toFixed(3)})`;
}

let pixel: CanvasRenderingContext2D | null | undefined;

/** A colour in any form the browser knows, painted on one pixel and read back. */
function painted(text: string): string | null {
    if (pixel === undefined) {
        try {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            pixel = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | null;
        } catch {
            pixel = null;
        }
    }
    if (!pixel) return null;
    // (A form it does not know leaves the fill as it was: nothing.)
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = 'rgba(0, 0, 0, 0)';
    pixel.fillStyle = text;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    return hexOrRgba([r, g, b], a / 255);
}

/**
 * The ink from each property's colour as the browser resolves it (`resolve`: a property's
 * computed colour, empty when it has none); a colour that cannot be read keeps the theme's
 * (`base`).
 */
export function inkOf(resolve: (property: string) => string, base: Ink = LIGHT_INK): Ink {
    const out = { ...base };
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
        // (Transparent when the property is not set: read as none, so the theme's own stays.)
        probe.style.color = `var(${INK_PROPERTIES[k]}, transparent)`;
        box.appendChild(probe);
        return probe;
    });
    el.appendChild(box);
    try {
        const colors = new Map(keys.map((k, i) => [INK_PROPERTIES[k], getComputedStyle(probes[i]).color]));
        const base = (el.closest('.pcu') ?? el).classList.contains('pcu--dark') ? DARK_INK : LIGHT_INK;
        return inkOf((p) => colors.get(p) ?? '', base);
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
    for (const name of PCU_PROPERTIES) {
        const value = style.getPropertyValue(name).trim();
        if (value) to.style.setProperty(name, value);
        else to.style.removeProperty(name);
    }
}

/**
 * Keeps a chart's ink as its root's colours are: read again when the root's classes or style
 * change (`check`, from each render; a cheap compare when nothing did), and when the page's
 * stylesheets do: a `<style>` or `<link>` added, removed or edited in the head, and a stylesheet
 * `<link>` once it has loaded (a theme switched in the session, a style class changed, the
 * project's stylesheet), at most once a frame. `changed` hears only of an ink that differs.
 */
export class InkFollower {
    ink: Ink = LIGHT_INK;
    private seen = '';
    private frame = 0;
    private observer: MutationObserver | null = null;
    private doc: Document | null = null;

    constructor(private readonly root: () => HTMLElement | null, private readonly changed: (ink: Ink) => void,
        private readonly read: (root: HTMLElement) => Ink = readInk) {}

    start(doc: Document = document): void {
        this.doc = doc;
        if (typeof MutationObserver !== 'undefined') {
            this.observer = new MutationObserver(this.soon);
            this.observer.observe(doc.head, {
                childList: true, subtree: true, characterData: true,
                attributes: true, attributeFilter: ['href', 'media', 'disabled', 'rel']
            });
        }
        // (A load does not bubble: heard on its way down.)
        doc.addEventListener('load', this.onLoad, true);
        this.check();
    }

    stop(): void {
        this.observer?.disconnect();
        this.observer = null;
        this.doc?.removeEventListener('load', this.onLoad, true);
        this.doc = null;
        if (this.frame) window.cancelAnimationFrame(this.frame);
        this.frame = 0;
    }

    /** The root's classes and style as they are now; the colours read again only when these changed, or `force`. */
    check(force = false): void {
        const root = this.root();
        if (!root) return;
        const seen = `${root.className}|${root.getAttribute('style') ?? ''}`;
        if (seen === this.seen && !force) return;
        this.seen = seen;
        const ink = this.read(root);
        if (sameInk(ink, this.ink)) return;
        this.ink = ink;
        this.changed(ink);
    }

    private readonly soon = (): void => {
        if (this.frame) return;
        this.frame = window.requestAnimationFrame(() => { this.frame = 0; this.check(true); });
    };

    private readonly onLoad = (e: Event): void => {
        const t = e.target as Element | null;
        if (t && t.nodeName === 'LINK' && /(^|\s)stylesheet(\s|$)/i.test((t as HTMLLinkElement).rel)) this.soon();
    };
}
