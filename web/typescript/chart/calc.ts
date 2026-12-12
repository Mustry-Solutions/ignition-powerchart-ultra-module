/**
 * Calculated pens and conditions: the pens each uses (its inputs), and from them the pens a chart
 * needs the data of. Their expressions are chart/expr.ts's, their periods chart/conditions.ts's.
 * Pure.
 */
import { PenInput } from './state';

/** A pen as these rules need it. */
export interface DerivedPen {
    id: string;
    kind: string;
    visible: boolean;
    inputs?: PenInput[];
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
 * hidden tag: a pen used only as an input may be hidden and is still read). The one rule for
 * history reads and exports.
 */
export function penDependencies<P extends DerivedPen>(pens: readonly P[], also: readonly string[] = []): Set<string> {
    const out = new Set<string>();
    const byId = new Map(pens.map((p) => [p.id, p]));
    const visit = (p: P, depth: number) => {
        if (depth > 40 || out.has(p.id)) return;
        out.add(p.id);
        for (const id of inputIds(p)) {
            const t = byId.get(id);
            if (t) visit(t, depth + 1);
        }
    };
    pens.filter((p) => p.visible || also.includes(p.id)).forEach((p) => visit(p, 0));
    return out;
}

/** The pens one pen uses, at any depth, itself included (penDependencies of that pen alone). */
export function usedBy<P extends DerivedPen>(pens: readonly P[], id: string): Set<string> {
    return penDependencies(pens.map((p) => ({ ...p, visible: false })), [id]);
}

/**
 * The ends of a history read on its way for the pens whose answer came (HistoryLoader.arrivedEnds) with the
 * calculated pens and conditions: each once no pen it uses (at any depth) still waits for that read (`waits`,
 * HistoryLoader.waitsFor), at the earliest end of those that came (none: the latest end that came), so a
 * calculation whose inputs came is a reading of what they cover while unrelated pens still load.
 */
export function arrivedWithDerived<P extends DerivedPen>(pens: readonly P[], ends: ReadonlyMap<string, number>,
    waits: (id: string) => boolean): ReadonlyMap<string, number> {
    if (!ends.size || !pens.some(derived)) return ends;
    const out = new Map(ends);
    const latest = Math.max(...ends.values());
    for (const p of pens) {
        if (!derived(p)) continue;
        const used = [...usedBy(pens, p.id)].filter((id) => id !== p.id);
        if (used.some(waits)) continue;
        const came = used.flatMap((id) => ends.get(id) ?? []);
        out.set(p.id, came.length ? Math.min(...came) : latest);
    }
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
