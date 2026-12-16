/**
 * The data a chart draws per pen: tag pens' history (or their bars per period, once read for their
 * setting), bound pens' rows (only for the range their binding covers), calculated pens worked out
 * over those; and each comparison's earlier data per pen by the same rules. Everything it is
 * assembled from is handed in, and PenDataCache works it out again only when one of those inputs
 * changed (by identity), so the chart and its options are not rebuilt on every render. Pure.
 */
import { BoundPenDef, coverWords } from './boundPens';
import { derived, inputIds } from './calc';
import { capsulesOf, capsuleSteps } from './conditions';
import { calculate, evaluationOrder, ExprError } from './expr';
import { CompareCurve, Comparison, shiftForward } from './compare';
import { PenFacts } from './penFacts';
import { GAP, PenData, PenResult, sampleAt, sliceBracketed, sliceData } from './series';
import { ChartState, PenState } from './state';
import { EARLIEST, LATEST } from './timeModel';

/** A bar pen's bars of a comparison's earlier period, moved forward by the shift they were read for. */
export type CompareBars = PenResult & { spec: string; shift: number };

/**
 * Tag pens' history of a comparison's earlier period, per pen, moved forward by the shift it was
 * read for (a preset's shift changes across a change of daylight saving time).
 */
export interface CompareHistory {
    shift: number;
    pens: Record<string, PenData>;
}

/** What the chart's own data is assembled from. */
export interface PenDataInput {
    chart: Pick<ChartState, 'pens' | 'start' | 'end'> & { live?: boolean };
    facts: PenFacts;
    /** Tag pens' history as read and kept live. */
    data: Record<string, PenResult>;
    /** Bars per period, with the spec they were read for. */
    barData: Record<string, PenResult & { spec: string }>;
    /**
     * The end a range-bound pen should cover now: the end the chart last told its bindings (a live
     * chart tells them only every twentieth of its span), or a fixed range's end.
     */
    coverWanted: number;
}

/** What the comparisons' data is assembled from. */
export interface CompareInput {
    chart: Pick<ChartState, 'pens' | 'start' | 'end'>;
    facts: PenFacts;
    comparisons: Comparison[];
    /** Tag pens' earlier data per comparison (by its key), with the shift it was read for. */
    compare: Record<string, CompareHistory>;
    /** Bar pens' bars of each comparison's earlier period (by its key), then per pen. */
    compareBars: Record<string, Record<string, CompareBars>>;
}

/** The part of a range-bound pen still to come. Also part of the cache key. */
const enum Cover { Complete, Outside, Right, Invalid, Left, Both }

function coverState(b: BoundPenDef, start: number, wanted: number): Cover {
    if (b.coverProblem) return Cover.Invalid;
    if (!b.covers) return Cover.Complete;
    if (b.covers.end < start || b.covers.start > wanted) return Cover.Outside;
    const left = b.covers.start > start + 1000;
    const right = b.covers.end < wanted - 1000;
    return left ? (right ? Cover.Both : Cover.Left) : (right ? Cover.Right : Cover.Complete);
}

export function coverStates(bound: BoundPenDef[], start: number, coverWanted: number): string {
    return bound.map((b) => coverState(b, start, coverWanted)).join('');
}

/**
 * A wider range can expose rows the binding supplied before its start for drawing into it.
 * Keep just the value at the edge, never a stored sample or a line across the unread time.
 */
function fromCover(d: PenData, start: number, linear: boolean): PenData {
    if (!d.t.length || d.t[0] >= start) return d;
    const edge = sampleAt(d, start, linear);
    const hold = !!edge && edge.q !== GAP && (edge.interpolated || edge.t !== start);
    const out = sliceData(d, start, Infinity, hold);
    if (d.heldUntil !== undefined) out.heldUntil = d.heldUntil;
    if (hold && edge) {
        out.t[0] = start;
        out.v[0] = edge.v;
        if (out.q) out.q[0] = edge.q;
        if (out.min && out.max && edge.interpolated && typeof edge.v === 'number') out.min[0] = out.max[0] = edge.v;
        out.drawnOnly = [start];
    }
    return out;
}

/**
 * A range-bound pen's rows up to the end its binding covers, then a blank: its last value
 * is not held across time the binding has not answered for yet.
 */
export function withinCover(d: PenData, coverEnd: number, coverWanted: number): PenData {
    if (coverEnd >= coverWanted - 1000 || !d.t.length) return d;
    // (The row after stays, for the line up to the cover end; it is drawn only to there.)
    return { ...sliceBracketed(d, -Infinity, coverEnd), heldUntil: coverEnd };
}

/** Show the overlap while the binding follows a move. Only its answer can say the range is empty. */
function boundResult(p: PenState, facts: PenFacts, start: number, wanted: number): PenResult {
    const b = facts.binding(p);
    if (!b) return { error: { code: 'notFound', message: `No bound pen '${p.ref}' in props.boundPens.` } };
    if (b.coverProblem) return { error: { code: 'badCover', message: coverWords(b) } };
    const state = coverState(b, start, wanted);
    if (!b.covers || state === Cover.Complete) return { data: b.data };
    if (state === Cover.Outside) return { awaitingBinding: true };
    const d = withinCover(b.data, b.covers.end, wanted);
    const linear = !facts.discrete(p) && p.line !== 'step';
    return { awaitingBinding: true, data: state === Cover.Right ? d : fromCover(d, b.covers.start, linear) };
}

/** Data per pen id: tag pens from the gateway, bound pens from props, calculated ones over them. */
export function penData(input: PenDataInput): Record<string, PenResult> {
    const { chart, facts } = input;
    const out: Record<string, PenResult> = {};
    for (const p of chart.pens) {
        if (p.kind === 'tag') {
            // (Shown as one bar per period: the bars, once read for its setting; nothing until then.)
            const spec = facts.barsKey(p);
            const b = spec ? input.barData[p.id] : undefined;
            const r = spec ? (b && b.spec === spec ? b : {}) : input.data[p.id];
            if (r) out[p.id] = r;
        } else if (p.kind === 'bound') {
            out[p.id] = boundResult(p, facts, chart.start, input.coverWanted);
        }
    }
    // (Calculated each time the pens' data changes: the cache key has every input, bars per
    // period too, so a calculation over bars follows them as they load.)
    if (!chart.pens.some(derived)) return out;
    return { ...out, ...evaluateCalcs(chart.pens, out, facts, { from: chart.start, ...heldTo(chart, Date.now()) }) };
}

/**
 * Up to where a chart's conditions hold, and whether a period true there is open: a live chart's to
 * now, past its end too; a fixed range's to its end, or to now while that is still to come.
 */
export function heldTo(chart: { start: number; end: number; live?: boolean }, now: number): { live: boolean; until: number } {
    if (chart.live) return { live: true, until: Math.max(chart.end, now) };
    return chart.end > now ? { live: true, until: Math.max(chart.start, now) } : { live: false, until: chart.end };
}

/**
 * The comparison curves per pen, one per comparison: tag pens read that much earlier,
 * bound pens their own rows moved forward, calculated pens calculated over their inputs'
 * comparison curves. The same rules for every comparison.
 */
export function compareData(input: CompareInput): Record<string, CompareCurve[]> {
    const { chart, facts } = input;
    const value: Record<string, CompareCurve[]> = {};
    for (const cmp of input.comparisons) {
        const shift = cmp.shift;
        // (Only history moved forward by this comparison's shift, as for bars: while the history
        // for a new shift is read, the old one is not drawn an hour off.)
        const h = input.compare[cmp.key];
        // (A capsule of a view laid out anew, a cut widening: its history moved along, not read again
        // before it is drawn.)
        const read = !h ? {} : h.shift === shift ? h.pens : cmp.source === 'capsule'
            ? Object.fromEntries(Object.entries(h.pens).map(([id, d]) => [id, shiftForward(d, shift - h.shift)])) : {};
        const inputs: Record<string, PenResult> = {};
        for (const p of chart.pens) {
            const spec = facts.barsKey(p);
            if (spec) {
                // A pen shown as bars per period compares bars: the earlier period's, read with its
                // own period and value (never the earlier values as a line beside them).
                // (Only bars moved forward by this comparison's shift: a preset's shift changes
                // across a change of daylight saving time.)
                const b = input.compareBars[cmp.key]?.[p.id];
                if (b && b.spec === spec && b.shift === shift && b.data) inputs[p.id] = { data: b.data };
            } else if (p.kind === 'tag' && read[p.id]) {
                inputs[p.id] = { data: read[p.id] };
            } else if (p.kind === 'bound') {
                // Only the binding's rows of the earlier period: never today's rows moved
                // into view. A binding that says it does not cover that period has none.
                const b = facts.binding(p);
                // (A condition's period: its own range.)
                const a = (cmp.range?.start ?? chart.start) - shift;
                const e = (cmp.range?.end ?? chart.end) - shift;
                // The part of the earlier period the binding covers (it may trail the newest
                // part between output writes): drawn up to there, not held beyond it.
                const coverEnd = b?.covers ? Math.min(e, b.covers.end) : e;
                if (b && !b.coverProblem && (!b.covers || b.covers.start < coverEnd) && coverEnd > a) {
                    // The earlier period's rows, with the row before it (a step or a
                    // sparse line holds its value from there, as the chart itself draws
                    // it) and, for a line, the row after it (the values in between); no
                    // further than the binding covers.
                    const held = facts.discrete(p) || p.line === 'step';
                    const earlier = held ? sliceData(b.data, a, coverEnd, true) : sliceBracketed(b.data, a, coverEnd);
                    if (earlier.t.length) {
                        const overlap = b.covers && b.covers.start > a + 1000 ? fromCover(earlier, b.covers.start, !held) : earlier;
                        if (!overlap.t.length) continue;
                        const moved = shiftForward(overlap, shift);
                        inputs[p.id] = { data: coverEnd < e ? { ...moved, heldUntil: coverEnd + shift } : moved };
                    }
                }
            }
        }
        const calcs = chart.pens.some(derived) ? evaluateCalcs(chart.pens, inputs, facts, { until: cmp.range?.end ?? chart.end }) : {};
        for (const [id, r] of Object.entries({ ...inputs, ...calcs })) {
            if (r.data) (value[id] ??= []).push({ key: cmp.key, index: cmp.index, label: cmp.label, tag: cmp.tag, data: r.data, shift: cmp.shift, source: cmp.source });
        }
    }
    return value;
}

/** Which calculated pens and conditions evaluateCalcs works out, and how many values it may make in all. */
export interface CalcOptions {
    /** Only the pens of these ids (absent: all of them); inputs still find every pen. */
    only?: ReadonlySet<string>;
    /**
     * Most values of all results together (absent: no limit), checked before each result is made;
     * also the most a series aligned within one may hold (absent: expr.MAX_POINTS, the chart's).
     */
    maxValues?: number;
    /** Where a calculation of no pen (a constant) holds from and to: the export's range; absent, every time a chart shows. */
    span?: { start: number; end: number };
    /** Where a condition's last value holds to, and whether a period true there is open (a live chart). */
    until?: number;
    /** Where the chart's range starts: a condition's periods that end before it are not in the range (data held from earlier reads may hold them). */
    from?: number;
    live?: boolean;
}

/**
 * Refused before a calculated pen's result was made: it could take the results past
 * CalcOptions.maxValues. `values`: the most it and the results before it could hold.
 */
export class CalcTooLarge extends Error {
    constructor(readonly penId: string, readonly values: number) {
        super(`Calculating ${penId} could make ${values} values.`);
    }
}

/**
 * The calculated pens and conditions over their inputs' data, in the order they depend on each
 * other; a pen that uses itself, a missing input or a failed calculation says why. A result is only
 * as long as its inputs reach. A condition's data is 1 inside its periods and 0 outside, with the
 * periods (`capsules`). With a limit (opts.maxValues), each pen's result is bounded before it is
 * made: never longer than its inputs together (a result has a value at each time of any input, or
 * fewer), and throws CalcTooLarge when that would take the results made past the limit.
 */
export function evaluateCalcs(pens: PenState[], inputs: Record<string, PenResult>, facts: PenFacts,
    opts: CalcOptions = {}): Record<string, PenResult> {
    void facts;
    const result: Record<string, PenResult> = {};
    const calcs = pens.filter((p) => derived(p) && (!opts.only || opts.only.has(p.id)));
    const byId = new Map(pens.map((p) => [p.id, p]));
    const { order, cyclic } = evaluationOrder(calcs.map((c) => c.id), (id) => inputIds(byId.get(id)!));
    cyclic.forEach((id) => { result[id] = { error: { code: 'invalid', message: 'It uses itself, through its inputs: remove that input.' } }; });
    let made = 0;
    for (const id of order) {
        const pen = byId.get(id)!;
        const ids = inputIds(pen);
        const waiting = ids.map((key) => result[key] ?? inputs[key]).filter((r) => r?.awaitingBinding);
        if (waiting.some((r) => !r.data)) {
            result[id] = { awaitingBinding: true };
            continue;
        }
        if (opts.maxValues !== undefined) {
            const most = made + ids.reduce((n, r) => n + ((result[r] ?? inputs[r])?.data?.t.length ?? 0), 0);
            if (most > opts.maxValues) throw new CalcTooLarge(id, most);
        }
        // With a limit, what is left of it bounds every series the expression aligns too: no longer
        // than its inputs together, checked above, so only the limit refuses, never the chart's own.
        const aligned = opts.maxValues !== undefined ? opts.maxValues - made : undefined;
        try {
            // A result is only as long as its inputs reach: the earliest time an input's
            // values are held to ends it too.
            let cut = Infinity;
            const raw = calculate(pen.expr ?? '', (ref) => {
                const want = ref.trim().toLowerCase();
                // (A calculation from before 1.3 may still call a pen by a name only the chart knows as
                // it shows, a binding's or a tag's friendly name: read as 1.2 read it, PenFacts.resolve.)
                const legacy = (pen.inputs ?? []).some((i) => i.name.toLowerCase() === want) ? undefined : facts.resolve(pens, ref.trim());
                const input = legacy && legacy.id !== pen.id ? { pen: legacy.id, name: ref.trim() }
                    : (pen.inputs ?? []).find((i) => i.name.toLowerCase() === want);
                if (!input) throw new ExprError(`No input is called {${ref}}: add it under Inputs, or correct the name.`);
                if (!byId.has(input.pen)) throw new ExprError(`The pen of {${input.name}} is no longer on this chart: choose another for it.`);
                const r = result[input.pen] ?? inputs[input.pen];
                if (!r || !r.data) throw new ExprError(r?.error ? `{${input.name}}: ${r.error.message}` : `{${input.name}} has no data yet.`);
                if (r.data.heldUntil !== undefined) cut = Math.min(cut, r.data.heldUntil);
                return r.data;
            }, { maxPoints: aligned, span: opts.span ?? { start: EARLIEST, end: LATEST } });
            // (The row after the cut stays, for the value up to it; reading and drawing
            // stop at the cut.)
            const data = Number.isFinite(cut) ? { ...sliceBracketed(raw, -Infinity, cut), heldUntil: cut } : raw;
            if (pen.kind === 'cond') {
                const until = Math.min(cut, opts.until ?? (data.t.length ? data.t[data.t.length - 1] : 0));
                const from = opts.from ?? -Infinity;
                const capsules = capsulesOf(data, { minMs: pen.minMs ?? 0, bridgeMs: pen.bridgeMs ?? 0 }, until, !!opts.live && !Number.isFinite(cut))
                    .filter((c) => c.end > from && c.start < until)
                    // (One true since before the range starts there: the value before it is held from
                    // when it was stored, which says nothing of when the period began. One true past
                    // the range's end ends there: the row after it is outside the range.)
                    .map((c) => (c.start < from || c.end > until
                        ? { ...c, start: Math.max(c.start, from), end: Math.min(c.end, until), ...(c.start < from ? { before: true as const } : {}),
                            ...(c.end > until ? { after: true as const } : {}) } : c));
                const steps = capsuleSteps(capsules, data.t.length ? data.t[0] : until);
                result[id] = { data: Number.isFinite(cut) ? { ...steps, heldUntil: cut } : steps, capsules };
                made += steps.t.length;
            } else {
                result[id] = { data };
                made += data.t.length;
            }
            if (waiting.length) result[id].awaitingBinding = true;
        } catch (e) {
            if (e instanceof CalcTooLarge) throw e;
            result[id] = { error: { code: 'invalid', message: e instanceof Error ? e.message : String(e) } };
        }
    }
    return result;
}

/** Whether two keys hold the same inputs (each by identity). */
function sameKey(a: unknown[], b: unknown[]): boolean {
    return a.length === b.length && a.every((k, i) => k === b[i]);
}

/**
 * Keeps the last data worked out for the chart and its comparisons, and works it out again only
 * when an input it depends on changed. The inputs count by identity (a new state object is a
 * change), plus how each range-bound pen stands to the range (coverStates).
 */
export class PenDataCache {
    private dataKey: unknown[] = [];
    private dataValue: Record<string, PenResult> = {};
    private compareKey: unknown[] = [];
    private compareValue: Record<string, CompareCurve[]> = {};

    penData(input: PenDataInput): Record<string, PenResult> {
        const { chart, facts } = input;
        // (Every input of penData: tag info and the zone decide which pens are bars and how
        // calculations find their pens by name.)
        const key = [chart.pens, input.data, facts.input.bound, coverStates(facts.input.bound, chart.start, input.coverWanted),
            input.barData, facts.input.tagInfo, facts.input.tz, chart.live,
            // (A condition's periods are those in the range: a zoom that reads nothing still changes them.)
            ...(chart.pens.some((p) => p.kind === 'cond') ? [chart.start, chart.end] : [])];
        if (sameKey(key, this.dataKey)) return this.dataValue;
        this.dataKey = key;
        this.dataValue = penData(input);
        return this.dataValue;
    }

    compareData(input: CompareInput): Record<string, CompareCurve[]> {
        const { chart, facts } = input;
        const key = [chart.pens, input.comparisons, input.compare, input.compareBars, facts.input.tagInfo, facts.input.bound,
            facts.input.tz, chart.start, chart.end];
        if (sameKey(key, this.compareKey)) return this.compareValue;
        this.compareKey = key;
        this.compareValue = compareData(input);
        return this.compareValue;
    }
}
