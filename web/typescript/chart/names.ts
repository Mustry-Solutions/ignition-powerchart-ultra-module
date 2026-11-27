/**
 * Pen labels: one rule for every place a pen is named (legend, x-trace boxes, lane headers, the
 * phone readout, the Pens tab, the alarm list, notes and calculated pens). Pure.
 *
 * A tag pen without a name of its own is named by its tag path: the folders every such pen shares
 * are said once (the prefix, in the legend's head), each label is the rest. Fitted to a width,
 * folders are left out from the start of the path, never the tag name, its folder, or a folder
 * that tells two pens apart; the tag name is the last thing ever cut.
 */

export type LabelKind = 'path' | 'named' | 'bound' | 'calc';

/** A pen as the label rule needs it. */
export interface LabelPen {
    id: string;
    kind: 'tag' | 'bound' | 'calc';
    /** A tag pen's path, such as [default]Plant/Line1/FIC201/PV. */
    path?: string;
    /** A name set on the chart (or a calculated pen's name). */
    name?: string;
    /** A calculated pen's expression, pens in braces ({#p1}, {p1} or {Pen name}). */
    expr?: string;
    /** A bound pen's name from its binding (else its id is used). */
    boundName?: string;
    /** A bound pen's binding id. */
    ref?: string;
}

export interface PenLabel {
    kind: LabelKind;
    /** A path pen: the segments after the shared prefix. */
    rel: string[];
    /** A path pen: the segments of rel that always stay. */
    keep: Set<number>;
    /** Any other pen: its label. */
    text: string;
    /** The full path (tag pens), else the label: for tooltips and the Pens tab. */
    full: string;
}

/** Text with the parts that stand for what was left out marked, to draw those lighter. */
export interface FittedLabel {
    text: string;
    parts: Array<{ text: string; cut: boolean }>;
}

export const ELLIPSIS = '…';

function parsePath(path: string): { provider: string; segs: string[] } {
    const m = /^\[([^\]]*)\](.*)$/.exec(path);
    return { provider: m ? m[1] : '', segs: (m ? m[2] : path).split('/').filter(Boolean) };
}

/**
 * The chart's labels and the prefix every path pen shares. `resolve` finds the pen an expression's
 * reference is to ({#p1}, {p1} or a name), for calculated pens' labels.
 */
export function labelModel(pens: LabelPen[], resolve?: (ref: string) => string | undefined): { prefix: string; labels: Map<string, PenLabel> } {
    const pathPens = pens.filter((p) => p.kind === 'tag' && !p.name && p.path);
    const parsed = new Map(pathPens.map((p) => [p.id, parsePath(p.path!)]));
    const providers = new Set([...parsed.values()].map((x) => x.provider));
    // From more than one tag provider: the provider is a segment of its own.
    if (providers.size > 1) parsed.forEach((x) => x.segs.unshift(`[${x.provider}]`));
    const all = [...parsed.values()];
    let k = 0;
    if (all.length) {
        const min = Math.min(...all.map((x) => x.segs.length));
        while (k < min && all.every((x) => x.segs[k] === all[0].segs[k])) k++;
        // (Every pen keeps at least its tag name and the folder it is in.)
        k = Math.min(k, ...all.map((x) => Math.max(0, x.segs.length - 2)));
    }
    const prefix = all.length && providers.size === 1
        ? `${/^\[/.test(pathPens[0].path!) ? `[${all[0].provider}]` : ''}${all[0].segs.slice(0, k).join('/')}${k ? '/' : ''}`
        : '';
    const labels = new Map<string, PenLabel>();
    for (const p of pens) {
        const me = parsed.get(p.id);
        if (me) {
            const n = me.segs.length;
            const keep = new Set([n - 1, n - 2].filter((i) => i >= k));
            // The segment that tells this pen from another whose tag name and folder are the same.
            for (const o of all) {
                if (o === me) continue;
                let j = 1;
                while (j <= n && j <= o.segs.length && me.segs[n - j] === o.segs[o.segs.length - j]) j++;
                if (j > 2 && j <= n && n - j >= k) keep.add(n - j);
            }
            const rel = me.segs.slice(k);
            labels.set(p.id, { kind: 'path', rel, keep: new Set([...keep].map((i) => i - k)), text: rel.join('/'), full: p.path! });
        } else if (p.kind === 'tag') {
            const text = p.name || p.path || p.id;
            labels.set(p.id, { kind: 'named', rel: [], keep: new Set(), text, full: p.path ?? text });
        } else if (p.kind === 'bound') {
            const text = p.name || p.boundName || p.ref || p.id;
            labels.set(p.id, { kind: 'bound', rel: [], keep: new Set(), text, full: text });
        } else {
            labels.set(p.id, { kind: 'calc', rel: [], keep: new Set(), text: p.name || p.expr || p.id, full: p.name || p.expr || p.id });
        }
    }
    // A calculated pen without a name of its own names its inputs by their shortest label.
    for (const p of pens) {
        const l = labels.get(p.id)!;
        if (l.kind !== 'calc' || p.name) continue;
        const expr = p.expr ?? '';
        const text = expr.replace(/\{\s*([^{}]+?)\s*\}/g, (whole, ref: string, at: number) => {
            const id = resolve ? resolve(ref) : ref.replace(/^#/, '');
            const r = id !== undefined && id !== p.id ? labels.get(id) : undefined;
            if (!r) return whole;
            if (r.kind !== 'calc') return shortestLabel(r);
            // (Another calculation in brackets, unless it is a whole argument already.)
            const before = expr.slice(0, at).trimEnd().slice(-1);
            const after = expr.slice(at + whole.length).trimStart().charAt(0);
            return /[(,]/.test(before) && /[),]/.test(after) ? r.text : `(${r.text})`;
        });
        l.text = text;
        l.full = text;
    }
    return { prefix, labels };
}

/** The segments of a path label, those not shown written as one "…" per run. */
function render(rel: string[], shown: boolean[]): FittedLabel {
    const parts: FittedLabel['parts'] = [];
    const push = (text: string, cut: boolean) => {
        const last = parts[parts.length - 1];
        if (last && last.cut === cut) last.text += text;
        else parts.push({ text, cut });
    };
    let gap = false;
    rel.forEach((s, i) => {
        if (shown[i]) {
            if (i > 0) push('/', gap);
            push(s, false);
            gap = false;
        } else if (!gap) {
            if (i > 0) push('/', true);
            push(ELLIPSIS, true);
            gap = true;
        }
    });
    return { text: parts.map((x) => x.text).join(''), parts };
}

/** A label in full (the relative path for a path pen). */
export function fullLabel(l: PenLabel): string {
    return l.kind === 'path' ? l.rel.join('/') : l.text;
}

/** Only the segments that must stay (for compact boxes, lists and expressions). */
export function shortestLabel(l: PenLabel): string {
    if (l.kind !== 'path') return l.text;
    return render(l.rel, l.rel.map((_, i) => l.keep.has(i))).text;
}

/**
 * Fits a label in maxPx: folders not in the keep set are left out from the start of the path, one
 * at a time (each run is one "…"); still too wide, characters are cut from the start ("…ixer/PV").
 * Other labels are cut at their end.
 */
export function fitLabel(l: PenLabel, maxPx: number, measure: (s: string) => number): FittedLabel {
    if (l.kind !== 'path') {
        if (measure(l.text) <= maxPx) return { text: l.text, parts: [{ text: l.text, cut: false }] };
        let s = l.text;
        while (s.length > 1 && measure(`${s}${ELLIPSIS}`) > maxPx) s = s.slice(0, -1);
        return { text: `${s}${ELLIPSIS}`, parts: [{ text: s, cut: false }, { text: ELLIPSIS, cut: true }] };
    }
    const shown = l.rel.map(() => true);
    let fit = render(l.rel, shown);
    for (let i = 0; i < l.rel.length; i++) {
        if (measure(fit.text) <= maxPx) return fit;
        if (l.keep.has(i)) continue;
        shown[i] = false;
        fit = render(l.rel, shown);
    }
    if (measure(fit.text) <= maxPx) return fit;
    // (A "…" already there is not kept behind the new one: "…/TIC101/PV", not "……/TIC101/PV".)
    let s = fit.text;
    while (s.length > 3 && (s.startsWith(ELLIPSIS) || measure(`${ELLIPSIS}${s}`) > maxPx)) s = s.slice(1);
    const lead = s.startsWith('/') ? `${ELLIPSIS}/` : ELLIPSIS;
    const rest = s.startsWith('/') ? s.slice(1) : s;
    return { text: `${lead}${rest}`, parts: [{ text: lead, cut: true }, { text: rest, cut: false }] };
}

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

/** The bar qualifier in words ("sum per hour") and short ("sum/h"). */
export function barQualifier(bars: { every: number; unit: string; value: string }, short = false): string {
    const longValue: Record<string, string> = { sum: 'sum', avg: 'average', median: 'median', min: 'minimum', max: 'maximum', count: 'count' };
    const shortValue: Record<string, string> = { sum: 'sum', avg: 'avg', median: 'median', min: 'min', max: 'max', count: 'count' };
    const longUnit: Record<string, [string, string]> = { minute: ['minute', 'minutes'], hour: ['hour', 'hours'], day: ['day', 'days'],
        week: ['week', 'weeks'], month: ['month', 'months'] };
    const shortUnit: Record<string, string> = { minute: 'min', hour: 'h', day: 'd', week: 'w', month: 'mo' };
    const n = Math.max(1, Math.round(bars.every));
    if (short) {
        const v = shortValue[bars.value] ?? bars.value;
        const u = shortUnit[bars.unit] ?? bars.unit;
        return n === 1 ? `${v}/${u}` : `${v}/${n} ${u}`;
    }
    const v = longValue[bars.value] ?? bars.value;
    const [one, many] = longUnit[bars.unit] ?? [bars.unit, `${bars.unit}s`];
    return n === 1 ? `${v} per ${one}` : `${v} per ${n} ${many}`;
}
