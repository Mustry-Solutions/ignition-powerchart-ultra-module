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
    /**
     * Lines it takes (fitted with `wholeName`): more than one when even its tag name alone is wider
     * than the room. It is then shown whole over that many lines, broken after a "/" where it can.
     */
    lines?: number;
}

/** Most lines a label whose name is wider than its room takes. */
export const MAX_LABEL_LINES = 4;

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
        const text = exprLabel(p.expr ?? '', p.id, labels, resolve);
        l.text = text;
        l.full = text;
    }
    return { prefix, labels };
}

/**
 * A calculated pen's expression as people read it: each pen it refers to ({#p1}, {p1} or a name) by
 * its shortest label, as in the legend, never by an id or a tag's tooltip: "derivative(Line1/Flow)".
 * Only for showing: the pen keeps its expression with ids. A reference to no pen stays as written;
 * another calculation is put in brackets unless it is a whole argument already.
 */
export function exprLabel(expr: string, selfId: string, labels: Map<string, PenLabel>, resolve?: (ref: string) => string | undefined): string {
    return expr.replace(/\{\s*([^{}]+?)\s*\}/g, (whole, ref: string, at: number) => {
        const id = resolve ? resolve(ref) : ref.replace(/^#/, '');
        const r = id !== undefined && id !== selfId ? labels.get(id) : undefined;
        if (!r) return whole;
        if (r.kind !== 'calc') return shortestLabel(r);
        const before = expr.slice(0, at).trimEnd().slice(-1);
        const after = expr.slice(at + whole.length).trimStart().charAt(0);
        return /[(,]/.test(before) && /[),]/.test(after) ? r.text : `(${r.text})`;
    });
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
 *
 * With `wholeName` (the legend and the phone readout, where a row can grow) nothing is ever cut
 * inside a name: a path label loses whole folders only, the kept ones too, never its tag name, and
 * one still too wide takes more lines (see {@link wrapLabel}). Other labels likewise take more
 * lines rather than being cut.
 */
export function fitLabel(l: PenLabel, maxPx: number, measure: (s: string) => number, wholeName = false): FittedLabel {
    if (wholeName) return fitWhole(l, maxPx, measure);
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

/** fitLabel with `wholeName`: whole folders only, on one line if it can; else over more lines. */
function fitWhole(l: PenLabel, maxPx: number, measure: (s: string) => number): FittedLabel {
    if (l.kind !== 'path') {
        if (measure(l.text) <= maxPx) return { text: l.text, parts: [{ text: l.text, cut: false }], lines: 1 };
        return wrapLabel(l, maxPx, measure);
    }
    for (const shown of dropOrder(l)) {
        const fit = render(l.rel, shown);
        if (measure(fit.text) <= maxPx) return { ...fit, lines: 1 };
    }
    return wrapLabel(l, maxPx, measure);
}

/**
 * The folders shown as a path label gets shorter by whole folders: all of them, then without those
 * that need not stay (from the start), then without the kept ones too (from the start); the tag
 * name always.
 */
function dropOrder(l: PenLabel): boolean[][] {
    const n = l.rel.length;
    const shown = l.rel.map(() => true);
    const out = [shown.slice()];
    for (const keep of [false, true]) {
        for (let i = 0; i < n - 1; i++) {
            if (shown[i] && l.keep.has(i) === keep) {
                shown[i] = false;
                out.push(shown.slice());
            }
        }
    }
    return out;
}

/**
 * Lines text takes in lines maxPx wide, broken as the legend breaks it: after a "/" or a space
 * where it can, inside a word only when the word alone is wider than a line. `tail` (a unit) flows after it.
 */
export function linesOf(text: string, maxPx: number, measure: (s: string) => number, tail = ''): number {
    const room = Math.max(1, maxPx * 0.96);
    const tokens = text.split(/(?<=[/ ])/);
    if (tail) tokens.push(` ${tail}`);
    let lines = 1;
    let used = 0;
    for (const tok of tokens) {
        const w = measure(used === 0 ? tok.trimStart() : tok);
        if (used + w <= room) {
            used += w;
            continue;
        }
        // On a new line (a "/" or a space is where it breaks)...
        if (used > 0) lines++;
        const own = measure(tok.trimStart());
        if (own <= room) {
            used = own;
            continue;
        }
        // ...and a word wider than a line runs on over the next.
        const more = Math.ceil(own / room) - 1;
        lines += more;
        used = own - more * room;
    }
    return lines;
}

/**
 * A label over more lines, maxPx wide, with `tail` (its unit) flowing after it: never cut inside a
 * name. A path label shows the whole folders that take the fewest lines (of those, the most
 * folders): "Line1/" over "Temperature °C" rather than "Temperatu" over "re".
 */
export function wrapLabel(l: PenLabel, maxPx: number, measure: (s: string) => number, tail = ''): FittedLabel {
    if (l.kind !== 'path') {
        return { text: l.text, parts: [{ text: l.text, cut: false }], lines: Math.min(MAX_LABEL_LINES, linesOf(l.text, maxPx, measure, tail)) };
    }
    let best: FittedLabel | null = null;
    for (const shown of dropOrder(l)) {
        const fit = render(l.rel, shown);
        const lines = linesOf(fit.text, maxPx, measure, tail);
        if (!best || lines < best.lines!) best = { ...fit, lines };
    }
    return { ...best!, lines: Math.min(MAX_LABEL_LINES, best!.lines!) };
}

/** Measures text with a canvas in a given CSS font, each string once. */
/**
 * A title cut in the middle to fit: its start and its end with "…" between, so titles that differ
 * only at the end ("... Reactor A", "... Reactor B") stay apart. Words are kept whole where they
 * can be. A title that fits is left whole.
 */
export function cutMiddle(text: string, maxPx: number, measure: (s: string) => number): string {
    if (measure(text) <= maxPx) return text;
    const words = text.split(' ');
    // The end: whole words up to about a third of the room (at least the last word, cut if it must be).
    let tail = words[words.length - 1];
    for (let i = words.length - 2; i > 0; i--) {
        const next = `${words[i]} ${tail}`;
        if (measure(next) > maxPx * 0.36) break;
        tail = next;
    }
    while (tail.length > 1 && measure(`${ELLIPSIS}${tail}`) > maxPx * 0.6) tail = tail.slice(1);
    // The start: as much as fits before it, to a whole word when that leaves most of the room used.
    const room = maxPx - measure(` ${ELLIPSIS} ${tail}`);
    let head = text.slice(0, text.length - tail.length);
    while (head.length > 1 && measure(head) > room) head = head.slice(0, -1);
    const space = head.lastIndexOf(' ');
    if (space > 0 && measure(head.slice(0, space)) > room * 0.7) head = head.slice(0, space);
    return `${head.trimEnd()} ${ELLIPSIS} ${tail}`;
}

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
