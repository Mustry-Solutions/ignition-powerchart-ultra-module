/**
 * The data a chart draws per pen: tag pens' history (or their bars per period, once read for their
 * setting), bound pens' rows (only for the range their binding covers), calculated pens worked out
 * over those; and each comparison's earlier data per pen by the same rules. Everything it is
 * assembled from is handed in, and PenDataCache works it out again only when one of those inputs
 * changed (by identity), so the chart and its options are not rebuilt on every render. Pure.
 */
import { BoundPenDef, coverWords } from './boundPens';
import { calculate, CalcError, evaluationOrder, parse, references } from './calc';
import { CompareCurve, Comparison, shiftForward } from './compare';
import { PenFacts } from './penFacts';
import { PenData, PenResult, sliceBracketed, sliceData } from './series';
import { ChartState, PenState } from './state';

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
    chart: Pick<ChartState, 'pens' | 'start' | 'end'>;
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

/** A range-bound pen's rows are for another range: it has not caught up with a move yet. */
function boundBehind(b: BoundPenDef | undefined, start: number): boolean {
    return !!b?.covers && (b.covers.start > start + 1000 || b.covers.end < start);
}

/**
 * Per range-bound pen, how its rows stand to the range on screen: 1 for another range, 2 for one
 * that ends before the end wanted, 3 for a range that is not one, 0 for covered. Part of what is shown, so part of the cache key.
 */
export function coverStates(bound: BoundPenDef[], start: number, coverWanted: number): string {
    const wanted = coverWanted - 1000;
    return bound.map((b) => (b.coverProblem ? 3 : !b.covers ? 0 : boundBehind(b, start) ? 1 : b.covers.end < wanted ? 2 : 0)).join('');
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
            const b = facts.binding(p);
            // A binding that says its rows are for another range (it has not caught up with
            // a move yet) shows nothing for now rather than old readings.
            // One whose range is not one says why, and shows none of its rows.
            out[p.id] = !b ? { error: { code: 'notFound', message: `No bound pen '${p.ref}' in props.boundPens.` } }
                : b.coverProblem ? { error: { code: 'badCover', message: coverWords(b) } }
                : boundBehind(b, chart.start) ? {} : { data: b.covers ? withinCover(b.data, b.covers.end, input.coverWanted) : b.data };
        }
    }
    // (Calculated each time the pens' data changes: the cache key has every input, bars per
    // period too, so a calculation over bars follows them as they load.)
    if (!chart.pens.some((p) => p.kind === 'calc')) return out;
    return { ...out, ...evaluateCalcs(chart.pens, out, facts) };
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
        const read = h && h.shift === shift ? h.pens : {};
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
                const a = chart.start - shift;
                const e = chart.end - shift;
                // The part of the earlier period the binding covers (it may trail the newest
                // part between output writes): drawn up to there, not held beyond it.
                const coverEnd = b?.covers ? Math.min(e, b.covers.end) : e;
                if (b && !b.coverProblem && (!b.covers || b.covers.start <= a + 1000) && coverEnd > a) {
                    // The earlier period's rows, with the row before it (a step or a
                    // sparse line holds its value from there, as the chart itself draws
                    // it) and, for a line, the row after it (the values in between); no
                    // further than the binding covers.
                    const held = facts.discrete(p) || p.line === 'step';
                    const earlier = held ? sliceData(b.data, a, coverEnd, true) : sliceBracketed(b.data, a, coverEnd);
                    if (earlier.t.length) {
                        const moved = shiftForward(earlier, shift);
                        inputs[p.id] = { data: coverEnd < e ? { ...moved, heldUntil: coverEnd + shift } : moved };
                    }
                }
            }
        }
        const calcs = chart.pens.some((p) => p.kind === 'calc') ? evaluateCalcs(chart.pens, inputs, facts) : {};
        for (const [id, r] of Object.entries({ ...inputs, ...calcs })) {
            if (r.data) (value[id] ??= []).push({ index: cmp.index, label: cmp.label, tag: cmp.tag, data: r.data, shift: cmp.shift, source: cmp.source });
        }
    }
    return value;
}

/** Which calculated pens evaluateCalcs works out, and how many values it may make in all. */
export interface CalcOptions {
    /** Only the calculated pens of these ids (absent: all of them); references still find every pen. */
    only?: ReadonlySet<string>;
    /**
     * Most values of all results together (absent: no limit), checked before each result is made;
     * also the most a series aligned within one may hold (absent: calc.MAX_POINTS, the chart's).
     */
    maxValues?: number;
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
 * The calculated pens over their inputs' data, in the order they depend on each other; a pen that
 * refers to itself, a missing input or a failed calculation says why. A result is only as long as
 * its inputs reach. With a limit (opts.maxValues), each pen's result is bounded before it is made:
 * never longer than its inputs together (a result has a value at each time of any input, or fewer),
 * and throws CalcTooLarge when that would take the results made past the limit.
 */
export function evaluateCalcs(pens: PenState[], inputs: Record<string, PenResult>, facts: PenFacts,
    opts: CalcOptions = {}): Record<string, PenResult> {
    const result: Record<string, PenResult> = {};
    const calcs = pens.filter((p) => p.kind === 'calc' && (!opts.only || opts.only.has(p.id)));
    const resolveId = (ref: string): PenState | undefined => facts.resolve(pens, ref);
    const refsOf = (id: string) => {
        const p = pens.find((x) => x.id === id);
        try {
            return p?.expr ? references(parse(p.expr)).map((r) => resolveId(r)?.id ?? r) : [];
        } catch {
            return [];
        }
    };
    const { order, cyclic } = evaluationOrder(calcs.map((c) => c.id), refsOf);
    cyclic.forEach((id) => { result[id] = { error: { code: 'invalid', message: 'This expression refers to itself.' } }; });
    let made = 0;
    for (const id of order) {
        const pen = pens.find((p) => p.id === id)!;
        if (opts.maxValues !== undefined) {
            const most = made + [...new Set(refsOf(id))].reduce((n, r) => n + ((result[r] ?? inputs[r])?.data?.t.length ?? 0), 0);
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
                const target = resolveId(ref);
                if (!target) {
                    const named = pens.filter((p) => facts.name(p).toLowerCase() === ref.toLowerCase());
                    throw new CalcError(named.length > 1 ? `{${ref}} names more than one pen: use its id, such as {${named[0].id}}.`
                        : ref.startsWith('#') ? `The pen it used ({${ref.slice(1)}}) is no longer on this chart.`
                            : `No pen {${ref}} on this chart.`);
                }
                const r = result[target.id] ?? inputs[target.id];
                if (!r || !r.data) throw new CalcError(r?.error ? `{${ref}}: ${r.error.message}` : `{${ref}} has no data yet.`);
                if (r.data.heldUntil !== undefined) cut = Math.min(cut, r.data.heldUntil);
                return r.data;
            }, aligned);
            // (The row after the cut stays, for the value up to it; reading and drawing
            // stop at the cut.)
            const data = Number.isFinite(cut) ? { ...sliceBracketed(raw, -Infinity, cut), heldUntil: cut } : raw;
            result[id] = { data };
            made += data.t.length;
        } catch (e) {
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
            input.barData, facts.input.tagInfo, facts.input.tz];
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
