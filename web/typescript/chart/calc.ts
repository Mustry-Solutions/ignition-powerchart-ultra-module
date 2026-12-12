/**
 * Calculated pens and conditions: the pens each uses (its inputs), and from them the pens a chart
 * needs the data of. Their expressions are chart/expr.ts's, their periods chart/conditions.ts's.
 * Pure.
 */
import { limitPenIds, PenLimits } from './limits';
import { PenInput } from './state';

/** A pen as these rules need it. */
export interface DerivedPen {
    id: string;
    kind: string;
    visible: boolean;
    inputs?: PenInput[];
    limits?: PenLimits;
}

/** Whether a pen is worked out in the browser from other pens: a calculated pen or a condition. */
export function derived(p: { kind: string }): boolean {
    return p.kind === 'calc' || p.kind === 'cond';
}

/** The pen ids a calculated pen or a condition uses, each once, in its inputs' order. */
export function inputIds(p: { kind: string; inputs?: PenInput[] }): string[] {
    return derived(p) ? [...new Set((p.inputs ?? []).map((i) => i.pen))] : [];
}

/**
 * The pens a chart needs the data of: the visible ones, those `also` names (the condition a view
 * shows), and every pen these use, at any depth (a calculation over a hidden calculation over a
 * hidden tag: a pen used only as an input may be hidden and is still read), and every pen a level
 * of their limits follows (hidden by default, read all the same), unless `limits` is false (an export,
 * whose file holds no limits). The one rule for history reads and exports.
 */
export function penDependencies<P extends DerivedPen>(pens: readonly P[], also: readonly string[] = [], { limits = true } = {}): Set<string> {
    const out = new Set<string>();
    const byId = new Map(pens.map((p) => [p.id, p]));
    const visit = (p: P, depth: number) => {
        if (depth > 40 || out.has(p.id)) return;
        out.add(p.id);
        for (const id of [...inputIds(p), ...(limits ? limitPenIds(p) : [])]) {
            const t = byId.get(id);
            if (t) visit(t, depth + 1);
        }
    };
    pens.filter((p) => p.visible || also.includes(p.id)).forEach((p) => visit(p, 0));
    return out;
}

/**
 * What a chart reads for the pens it needs (penDependencies): ordinary history, and each
 * comparison's, for the pens not drawn as bars per period; bars for those that are. A pen drawn
 * as bars is drawn, compared and calculated with from its bars, so its history is not read for
 * the chart, visible or not (an export reads it raw, through penDependencies); a hidden one is
 * read only when a visible calculation or condition uses it.
 */
export function penReads<P extends DerivedPen>(pens: readonly P[], asBars: (p: P) => boolean, also: readonly string[] = []):
    { history: Set<string>; bars: Set<string> } {
    const needed = penDependencies(pens, also);
    const history = new Set<string>();
    const bars = new Set<string>();
    for (const p of pens) {
        if (needed.has(p.id)) (asBars(p) ? bars : history).add(p.id);
    }
    return { history, bars };
}

/**
 * Whether making `pen` use `input` would make a pen use itself, also through other pens: the
 * editor refuses such an input, with why.
 */
export function wouldCycle<P extends DerivedPen>(pens: readonly P[], pen: string, input: string): boolean {
    if (pen === input) return true;
    const byId = new Map(pens.map((p) => [p.id, p]));
    const seen = new Set<string>();
    const reaches = (id: string): boolean => {
        if (id === pen) return true;
        if (seen.has(id)) return false;
        seen.add(id);
        const p = byId.get(id);
        return !!p && inputIds(p).some(reaches);
    };
    return reaches(input);
}
