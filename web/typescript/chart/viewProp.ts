import { CapsulePick, DEFAULT_PICK, MAX_PICKED } from './conditions';
import { ChartState, inputNameOk, MAX_CONDITION_MS, newPenId, nextColor, RefPeriod, refsOf, tagPath } from './state';
import { MAX_EXPR, renameReference } from './expr';
import { EARLIEST, LATEST, MAX_SPAN } from './timeModel';

/**
 * The `view` prop: Chain View or Capsule Time of a condition, set by the view (a click in an event list
 * that opens "this batch against golden"), with the periods to show and the references beside them.
 */
export interface ViewProp {
    mode: 'chain' | 'capsule';
    /** A condition on the chart by its name (or id), or one to add with its tags (ViewCondition). */
    condition: string | ViewCondition;
    /** The latest so many periods (when no periods are given). */
    last?: number;
    /** The periods to show, each the capsule it falls in; the chart's range is moved to cover them. */
    periods: Array<{ start: number; end: number }>;
    refs?: RefPeriod[];
}

/** A condition the prop adds when the chart has none of its name: its expression over tags by name. */
export interface ViewCondition {
    name: string;
    expr: string;
    inputs: Array<{ name: string; path: string }>;
    minMs?: number;
    bridgeMs?: number;
}

/** The share of the periods' span the range is given on each side of them. */
export const PERIODS_MARGIN = 0.05;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const text = (x: unknown, max: number): string | undefined => (typeof x === 'string' && x.trim() && x.length <= max ? x.trim() : undefined);
const time = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) && x >= EARLIEST && x <= LATEST ? x : undefined);
const ms = (x: unknown): number | undefined =>
    (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.min(MAX_CONDITION_MS, Math.round(x)) : undefined);

/** The prop as the chart takes it, or null: no mode, no condition, or nothing else it could show. */
export function viewPropOf(raw: unknown): ViewProp | null {
    if (!isObj(raw) || (raw.mode !== 'chain' && raw.mode !== 'capsule')) return null;
    const condition = conditionOf(raw.condition);
    if (!condition) return null;
    const periods: ViewProp['periods'] = [];
    for (const p of Array.isArray(raw.periods) ? raw.periods.slice(0, 100) : []) {
        const start = isObj(p) ? time(p.start) : undefined;
        const end = isObj(p) ? time(p.end) : undefined;
        if (start !== undefined && end !== undefined && end > start) periods.push({ start, end });
    }
    periods.sort((a, b) => a.start - b.start);
    const last = typeof raw.last === 'number' && Number.isFinite(raw.last) ? Math.max(1, Math.min(MAX_PICKED, Math.round(raw.last))) : undefined;
    const refs = refsOf(raw.refs);
    return { mode: raw.mode, condition, periods: periods.slice(-MAX_PICKED), ...(last ? { last } : {}), ...(refs ? { refs } : {}) };
}

function conditionOf(raw: unknown): string | ViewCondition | undefined {
    if (typeof raw === 'string') return text(raw, 200);
    if (!isObj(raw)) return undefined;
    const name = text(raw.name, 200);
    // (As long as a chart keeps one: normalizeState drops a longer condition, and the view with it.)
    const expr = text(raw.expression, MAX_EXPR);
    if (!name || !expr) return undefined;
    const inputs: ViewCondition['inputs'] = [];
    if (isObj(raw.inputs)) {
        for (const [n, p] of Object.entries(raw.inputs).slice(0, 20)) {
            const path = typeof p === 'string' ? tagPath(p) : '';
            if (inputNameOk(n) && path && !inputs.some((i) => i.name.toLowerCase() === n.trim().toLowerCase())) inputs.push({ name: n.trim(), path });
        }
    }
    const minMs = ms(raw.minimum);
    const bridgeMs = ms(raw.bridge);
    return { name, expr, inputs, ...(minMs ? { minMs } : {}), ...(bridgeMs ? { bridgeMs } : {}) };
}

/**
 * The chart with the prop's view on: its condition found by name or id (ignoring case), else added
 * with its inputs' tags (a tag not on the chart yet added hidden, as a condition reads hidden inputs);
 * the periods picked by their middles (each picks the capsule it falls in, whatever its edges were
 * given as) and the range moved to cover them, PERIODS_MARGIN on each side, not live; the references
 * as given. A condition named that the chart has not, with no definition, leaves the chart as it is
 * and says why.
 */
export function withViewProp(chart: ChartState, prop: ViewProp): { chart: ChartState; problem?: string } {
    const pens = [...chart.pens];
    const c = prop.condition;
    const key = (typeof c === 'string' ? c : c.name).toLowerCase();
    let cond = pens.find((p) => p.kind === 'cond' && ((p.name ?? '').toLowerCase() === key || p.id.toLowerCase() === key));
    if (!cond && typeof c === 'string') {
        return { chart, problem: `The view asks for the condition "${c}", which this chart does not have.` };
    }
    if (!cond && typeof c !== 'string') {
        // (A chart keeps one input per pen: of two names for one tag the shorter is kept, the other written as it in the
        // expression, so the expression never grows past what the prop's was.)
        let expr = c.expr;
        const inputs: Array<{ pen: string; name: string }> = [];
        for (const i of c.inputs) {
            let pen = pens.find((p) => p.kind === 'tag' && p.path?.toLowerCase() === i.path.toLowerCase());
            if (!pen) {
                pen = { id: newPenId(pens), kind: 'tag', path: i.path, color: nextColor(pens), visible: false, axis: 'auto', line: 'linear' };
                pens.push(pen);
            }
            const named = inputs.find((x) => x.pen === pen!.id);
            if (named && i.name.length < named.name.length) {
                expr = renameReference(expr, named.name, i.name);
                named.name = i.name;
            } else if (named) expr = renameReference(expr, i.name, named.name);
            else inputs.push({ pen: pen.id, name: i.name });
        }
        cond = { id: newPenId(pens, 'k'), kind: 'cond', expr, name: c.name, inputs, color: nextColor(pens), visible: true,
            axis: 'auto', line: 'step', ...(c.minMs ? { minMs: c.minMs } : {}), ...(c.bridgeMs ? { bridgeMs: c.bridgeMs } : {}) };
        pens.push(cond);
    }
    const pick: CapsulePick = prop.periods.length ? { starts: prop.periods.map((p) => Math.round((p.start + p.end) / 2)) }
        : prop.last ? { last: prop.last } : chart.view?.cond === cond!.id ? chart.view.pick : DEFAULT_PICK;
    const view = { mode: prop.mode, cond: cond!.id, pick, ...(prop.refs ? { refs: prop.refs } : {}) };
    const next: ChartState = { ...chart, pens, view };
    if (!prop.periods.length) return { chart: next };
    const from = prop.periods[0].start;
    const to = Math.max(...prop.periods.map((p) => p.end));
    const pad = Math.max(1000, (to - from) * PERIODS_MARGIN);
    const start = Math.max(EARLIEST, from - pad);
    const end = Math.min(LATEST, to + pad, start + MAX_SPAN);
    // (A fixed range: no expression relative to now is kept for it.)
    const fixed: ChartState = { ...next, start, end, live: false };
    delete fixed.expr;
    return { chart: fixed };
}

/** The prop's text as compared between updates: a change of it applies again. */
export function viewPropKey(raw: unknown): string {
    return JSON.stringify(raw ?? null);
}
