/**
 * A pen's data in the browser, columnar as the gateway sends it, and the live append that
 * keeps a live chart steady: new values are added at the end, old ones dropped at the
 * start, nothing in between is touched. Pure.
 */

import type { Capsule } from './conditions';
import { crc32 } from './zip';

export type Value = number | string | null;

export const GOOD = 0;
export const UNCERTAIN = 1;
export const BAD = 2;
/**
 * No value: nothing was stored here for longer than the pen stores at most (its tag's history
 * settings, or a bound pen's gapAfter). The line breaks; unlike bad quality nothing is shaded.
 */
export const GAP = 3;

export interface PenData {
    mode: 'raw' | 'agg';
    t: number[];
    v: Value[];
    min?: Array<number | null>;
    max?: Array<number | null>;
    /** Quality per point; absent when all good. */
    q?: number[];
    /**
     * The longest time between two stored values that is no gap (ms), when the pen has one: a
     * point of quality GAP stands where values are further apart.
     */
    gapAfter?: number;
    truncated?: boolean;
    /** A discrete pen whose changes were reduced to two per slice: zoom in for all of them. */
    reduced?: boolean;
    /** Live values came faster than the gateway could buffer: some were skipped. */
    overrun?: boolean;
    /**
     * A read's provisional slices, drawn lighter until its own answer replaces them, up to when their
     * read was made (`readAt`). Only ever a RenderPen's `preview`: never a pen's data (see previews).
     */
    provisional?: boolean;
    /**
     * When it was read, the time its last value is held to at least on a chart that is not live (the chart's own
     * read time is the read before's until every pen came); provisional slices: when their read was made too.
     */
    readAt?: number;
    /** Width of the slices live values were folded into, once folding started. */
    foldMs?: number;
    /**
     * The last value is not held past this time (a range-bound pen whose binding has not
     * answered for later time yet): the line ends here instead of running on.
     */
    heldUntil?: number;
    /**
     * Times of rows that only hold the value before them on to there (a capsule's end in a view of
     * a condition): drawn, but no stored value, so statistics leave them out.
     */
    drawnOnly?: number[];
    /**
     * The last value the historian held when this data was read (from the gateway): live
     * values after it are not in the history yet.
     */
    storedUntil?: number;
    /** Bars per period: where each bar's period ends (its start is t), from the gateway. */
    ends?: number[];
    /** Bars per period: how many stored values each bar was made of. */
    counts?: number[];
    /** Bars per period: what each bar is of its values (sum, avg, median, min, max, count). */
    barValue?: string;
    /**
     * Bars per period made from the historian's own aggregates, which may include bad-quality
     * values (the pen holds too many values to read one by one; see BARS_QUALITY_MIXED).
     */
    qualityMixed?: boolean;
    /**
     * Bars per period: some periods have no bar because part of them holds values the historian
     * gives no usable aggregate for (see BARS_INCOMPLETE), rather than a bar of the rest.
     */
    incomplete?: boolean;
    /**
     * Bars per period built from more than one read (mergeBars): the times each read's
     * `qualityMixed` and `incomplete` were said for, kept with them so a flag goes once the bars it
     * was said of are read again or out of view. Without it, the flags hold for every bar.
     */
    barFlags?: BarFlags[];
    /** Exact text of values JavaScript numbers cannot hold (large integers), by index. */
    exact?: Record<number, string>;
    /** The live slice still filling at the end of the series (always its last point). */
    open?: OpenSlice;
}

/** What a bars read said of the bars it gave from `from` to `to` (see PenData.barFlags). */
export interface BarFlags {
    from: number;
    to: number;
    qualityMixed?: boolean;
    incomplete?: boolean;
}

/**
 * A live slice still taking values: its index and running statistics of every sample counted
 * (count, sum, lowest, highest, worst quality, oldest and newest time), and the last samples that
 * came (at most OPEN_WINDOW), so a sample sent again is not counted twice and a refresh can
 * rebuild the slice from the samples the history lacks.
 */
export interface OpenSlice {
    slice: number;
    n: number;
    sum: number;
    min: number;
    max: number;
    /** The worst quality of its samples. */
    q: number;
    first: number;
    newest: number;
    /** The last samples that came, in that order: time, value and quality. */
    ts: number[];
    vs: number[];
    qs: number[];
}

/** Samples an open live slice keeps one by one (see OpenSlice); the rest only count in its statistics. */
export const OPEN_WINDOW = 64;

/**
 * Most points a live pen keeps: the oldest go once it has more (a discrete pen, or bad readings,
 * are never folded into slices), and the chart reads the history again for the time they covered.
 */
export const LIVE_MAX_POINTS = 120_000;

function newOpen(slice: number, t: number, v: number, q: number): OpenSlice {
    return { slice, n: 1, sum: v, min: v, max: v, q, first: t, newest: t, ts: [t], vs: [v], qs: [q] };
}

/** The slice with one more sample counted. */
function addToOpen(o: OpenSlice, t: number, v: number, q: number): OpenSlice {
    const keep = o.ts.length >= OPEN_WINDOW ? 1 : 0;
    return { slice: o.slice, n: o.n + 1, sum: o.sum + v, min: Math.min(o.min, v), max: Math.max(o.max, v), q: Math.max(o.q, q),
        first: Math.min(o.first, t), newest: Math.max(o.newest, t),
        ts: [...o.ts.slice(keep), t], vs: [...o.vs.slice(keep), v], qs: [...o.qs.slice(keep), q] };
}

/** Whether the slice counted this sample already, as far as it can tell (see OpenSlice). */
function openHas(o: OpenSlice, t: number): boolean {
    if (o.ts.includes(t)) return true;
    // (Older than every sample it still keeps, once it dropped some: taken as sent again.)
    if (o.n > o.ts.length) {
        let oldest = Infinity;
        for (const x of o.ts) oldest = Math.min(oldest, x);
        return t < oldest;
    }
    return false;
}

/**
 * The part of an open slice the history does not hold: its samples after `cut`, and a bad or
 * uncertain one after `stored`. From its kept samples when it still has all of them, or when
 * every sample it dropped is from before the cut; else (some dropped ones may be after it) the
 * whole slice, which may count a few stored samples again: the smaller harm. Null: nothing.
 */
export function openSince(o: OpenSlice, cut: number, stored: number): OpenSlice | null {
    if (o.first > cut) return o;
    let oldest = Infinity;
    for (const x of o.ts) oldest = Math.min(oldest, x);
    if (o.n > o.ts.length && cut < oldest) return o;
    let out: OpenSlice | null = null;
    for (let k = 0; k < o.ts.length; k++) {
        const t = o.ts[k];
        const q = o.qs[k];
        if (!(t > cut || (q !== GOOD && t > stored))) continue;
        out = out ? addToOpen(out, t, o.vs[k], q) : newOpen(o.slice, t, o.vs[k], q);
    }
    return out;
}

/** How a live pen folds its values once it has more than it should draw raw. */
export interface LiveFold {
    /** Width of one slice in milliseconds (about one pixel). */
    sliceMs: number;
    /** Most points a pen keeps raw before new values are folded into slices. */
    rawBudget: number;
}

/**
 * Whether data was read after the chart's last whole read (`asOf`, the read before's until every pen of a read
 * came; none before the first): then it holds what was stored up to its own `readAt`.
 */
export function ownRead(d: PenData, asOf: number | undefined): d is PenData & { readAt: number } {
    return d.readAt !== undefined && (asOf === undefined || d.readAt >= asOf);
}

/** The time data holds what was stored up to: its own read's (ownRead), else the chart's last whole read. A read of some pens (a retry) is no whole read. */
export function readTo(d: PenData, asOf: number | undefined): number | undefined {
    return ownRead(d, asOf) ? d.readAt : asOf;
}

/**
 * What a pen shows under provisional slices still drawn over it (see PenResult.provisional), else what it
 * shows: the one rule for whatever must not be taken from slices whose read has not answered for them
 * (a calculation, a condition and its capsules, live values, the next read).
 */
export function settled(r: PenResult | undefined): PenResult | undefined {
    return r?.provisional ? r.provisional.was : r;
}

/**
 * Every pen as it shows without the provisional slices drawn over it (settled): the chart's data, the
 * one boundary past which no slices of a read still on its way are taken for a pen's values. The
 * one before (`was`) when every pen's is the same as in it, so slices that come change no data and
 * nothing worked out from it is worked out again.
 */
export function settledAll(data: Record<string, PenResult>, was?: Record<string, PenResult>): Record<string, PenResult> {
    if (!Object.values(data).some((r) => r?.provisional)) return data;
    const out: Record<string, PenResult> = {};
    for (const [id, r] of Object.entries(data)) {
        const u = settled(r);
        if (u) out[id] = u;
    }
    const ids = Object.keys(out);
    return was && ids.length === Object.keys(was).length && ids.every((id) => was[id] === out[id]) ? was : out;
}

/** The provisional slices drawn for each pen that has them, apart from its data (see settledAll), for drawing alone. */
export function previews(data: Record<string, PenResult>): Record<string, PenData> {
    const out: Record<string, PenData> = {};
    for (const [id, r] of Object.entries(data)) {
        if (r?.provisional && r.data) out[id] = r.data;
    }
    return out;
}

export interface PenResult {
    data?: PenData;
    /** A binding has yet to answer for part or all of the visible range. */
    awaitingBinding?: boolean;
    error?: { code: string; message: string };
    /** A condition: its periods (its data is then 1 inside, 0 outside). */
    capsules?: Capsule[];
    /**
     * Drawn from a read's provisional slices until its own answer comes: what the pen showed
     * before (`was`), which that answer is merged with and a read that brings none puts back.
     */
    provisional?: { was?: PenResult };
}

export function emptyData(): PenData {
    return { mode: 'raw', t: [], v: [] };
}

/** Reads a series as the gateway sends it; anything malformed becomes an error. */
export function readSeries(raw: unknown): PenResult {
    if (typeof raw !== 'object' || raw === null) {
        return { error: { code: 'error', message: 'No data.' } };
    }
    const o = raw as Record<string, unknown>;
    if (typeof o.error === 'string') {
        return { error: { code: o.error, message: typeof o.message === 'string' ? o.message : o.error } };
    }
    if (!Array.isArray(o.t) || !Array.isArray(o.v) || o.t.length !== o.v.length) {
        return { error: { code: 'error', message: 'The gateway sent data the chart cannot read.' } };
    }
    const data: PenData = { mode: o.mode === 'agg' ? 'agg' : 'raw', t: o.t as number[], v: o.v as Value[] };
    if (Array.isArray(o.min) && Array.isArray(o.max)) {
        data.min = o.min as Array<number | null>;
        data.max = o.max as Array<number | null>;
    }
    if (Array.isArray(o.q) && o.q.length === o.t.length) {
        data.q = o.q as number[];
    }
    if (o.truncated === true) {
        data.truncated = true;
    }
    if (o.reduced === true) {
        data.reduced = true;
    }
    if (typeof o.stored === 'number') {
        data.storedUntil = o.stored;
    }
    if (typeof o.gap === 'number' && o.gap > 0) {
        data.gapAfter = o.gap;
    }
    if (Array.isArray(o.ends) && o.ends.length === o.t.length) {
        data.ends = o.ends as number[];
        if (Array.isArray(o.counts) && o.counts.length === o.t.length) data.counts = o.counts as number[];
        if (typeof o.barValue === 'string') data.barValue = o.barValue;
        if (o.qualityMixed === true) data.qualityMixed = true;
        if (o.incomplete === true) data.incomplete = true;
    }
    if (typeof o.exact === 'object' && o.exact !== null) {
        const exact: Record<number, string> = {};
        for (const [k, v] of Object.entries(o.exact as Record<string, unknown>)) {
            if (typeof v === 'string' && /^\d+$/.test(k)) exact[+k] = v;
        }
        data.exact = exact;
    }
    return { data };
}

function quality(d: PenData, i: number): number {
    return d.q ? d.q[i] : GOOD;
}

/**
 * Appends live values that are newer than what the pen has (a value at the same
 * timestamp replaces nothing), then drops points before keepFrom except the last one
 * before it, which still draws the line into the chart, and the oldest beyond `maxPoints`.
 */
export function appendLive(d: PenData, incoming: PenData, keepFrom: number, fold?: LiveFold,
    maxPoints = LIVE_MAX_POINTS): PenData {
    let last = d.t.length ? d.t[d.t.length - 1] : -Infinity;
    let t = d.t.slice();
    let v = d.v.slice();
    let min = d.min ? d.min.slice() : undefined;
    let max = d.max ? d.max.slice() : undefined;
    let q = d.q ? d.q.slice() : undefined;
    let mode = d.mode;
    // The open slice is only valid while it is still the last point.
    let open: OpenSlice | undefined = d.open && d.t.length && d.t[d.t.length - 1] === d.open.newest ? d.open : undefined;
    let foldMs = d.foldMs;
    const exact: Record<number, string> = d.exact ? { ...d.exact } : {};
    // Values older than the newest point (a batch out of order) are merged in at their
    // place afterwards rather than dropped.
    const late: PenData = { mode: 'raw', t: [], v: [], q: [] };
    const foldable = (value: Value, qi: number) => !!fold && fold.sliceMs > 0 && typeof value === 'number'
        && qi !== BAD && (mode === 'agg' || t.length > fold.rawBudget);
    for (let i = 0; i < incoming.t.length; i++) {
        const ti = incoming.t[i];
        const qi = quality(incoming, i);
        const value = incoming.v[i];
        // Folding: a pen already aggregated, or past its raw budget, takes new numeric values
        // into slices of about a pixel. Only the open slice (the last point) changes.
        if (open && foldable(value, qi) && Math.floor(ti / fold!.sliceMs) === open.slice) {
            if (openHas(open, ti)) continue; // the same sample sent again
            const k = t.length - 1;
            open = addToOpen(open, ti, value as number, qi);
            v[k] = open.sum / open.n;
            delete exact[k]; // a mean has no exact digits
            min![k] = Math.min(min![k] ?? (value as number), value as number);
            max![k] = Math.max(max![k] ?? (value as number), value as number);
            if (qi !== GOOD) {
                q = q ?? new Array(t.length).fill(GOOD);
                q[k] = Math.max(q[k], qi);
            }
            // The slice's point sits at its newest sample, so later points come after it.
            if (ti > t[k]) t[k] = ti;
            last = Math.max(last, ti);
            continue;
        }
        if (!(ti > last)) {
            late.t.push(ti);
            late.v.push(value);
            late.q!.push(qi);
            const x = incoming.exact?.[i];
            if (x !== undefined) (late.exact ||= {})[late.t.length - 1] = x;
            continue;
        }
        last = ti;
        if (foldable(value, qi)) {
            if (!min || !max) {
                min = v.map((x) => (typeof x === 'number' ? x : null));
                max = min.slice();
            }
            mode = 'agg';
            foldMs = fold!.sliceMs;
            open = newOpen(Math.floor(ti / fold!.sliceMs), ti, value as number, qi);
        } else {
            open = undefined;
        }
        if (qi !== GOOD && !q) {
            q = new Array(t.length).fill(GOOD);
        }
        t.push(ti);
        v.push(value);
        const text = incoming.exact?.[i];
        if (text !== undefined) exact[t.length - 1] = text;
        if (min && max) {
            const n = typeof value === 'number' ? value : null;
            min.push(n);
            max.push(n);
        }
        if (q) {
            q.push(qi);
        }
    }
    if (late.t.length) {
        const order = late.t.map((_, i) => i).sort((a, b) => late.t[a] - late.t[b]);
        const sorted: PenData = { mode: 'raw', t: order.map((i) => late.t[i]), v: order.map((i) => late.v[i]),
            q: late.q!.some((x) => x !== GOOD) ? order.map((i) => late.q![i]) : undefined };
        if (late.exact) {
            sorted.exact = {};
            order.forEach((i, k) => { if (late.exact![i] !== undefined) sorted.exact![k] = late.exact![i]; });
        }
        const merged = mergePoints({ mode, t, v, min, max, q, exact: Object.keys(exact).length ? exact : undefined }, sorted);
        t = merged.t;
        v = merged.v;
        min = merged.min;
        max = merged.max;
        q = merged.q;
        for (const k of Object.keys(exact)) delete exact[+k];
        Object.assign(exact, merged.exact ?? {});
    }
    // Drop what scrolled out, keeping one point before the window for the line; and the oldest
    // beyond the most a live pen keeps.
    let cut = 0;
    while (cut + 1 < t.length && t[cut + 1] < keepFrom) {
        cut++;
    }
    cut = Math.max(cut, t.length - maxPoints);
    const out: PenData = { mode, t: t.slice(cut), v: v.slice(cut) };
    if (min && max) {
        out.min = min.slice(cut);
        out.max = max.slice(cut);
    }
    if (q) {
        out.q = q.slice(cut);
    }
    if (open) out.open = open;
    if (foldMs) out.foldMs = foldMs;
    if (d.storedUntil !== undefined) out.storedUntil = d.storedUntil;
    if (d.gapAfter !== undefined) out.gapAfter = d.gapAfter;
    // Exact digits follow their points as the start is trimmed.
    const kept = Object.entries(exact).filter(([k]) => +k >= cut);
    if (kept.length) out.exact = Object.fromEntries(kept.map(([k, x]) => [+k - cut, x]));
    if (d.truncated) out.truncated = true;
    if (d.reduced) out.reduced = true;
    if (d.overrun || incoming.truncated) out.overrun = true;
    return out;
}

/**
 * Both series' points in time order. At a timestamp both have, `base` wins. Bands and
 * qualities are kept; exact digits follow their points.
 */
export function mergePoints(base: PenData, add: PenData): PenData {
    if (!add.t.length) return base;
    const band = !!(base.min && base.max) || !!(add.min && add.max) || base.mode === 'agg';
    const anyQ = !!base.q || !!add.q;
    const out: PenData = { mode: base.mode, t: [], v: [] };
    if (band) { out.min = []; out.max = []; }
    if (anyQ) out.q = [];
    const exact: Record<number, string> = {};
    const push = (d: PenData, i: number) => {
        const k = out.t.length;
        out.t.push(d.t[i]);
        out.v.push(d.v[i]);
        if (band) {
            const n = typeof d.v[i] === 'number' ? d.v[i] as number : null;
            out.min!.push(d.min ? d.min[i] : n);
            out.max!.push(d.max ? d.max[i] : n);
        }
        if (anyQ) out.q!.push(d.q ? d.q[i] : GOOD);
        const x = d.exact?.[i];
        if (x !== undefined) exact[k] = x;
    };
    let i = 0;
    let j = 0;
    while (i < base.t.length || j < add.t.length) {
        if (j >= add.t.length || (i < base.t.length && base.t[i] <= add.t[j])) {
            if (j < add.t.length && base.t[i] === add.t[j]) j++;
            push(base, i++);
        } else {
            push(add, j++);
        }
    }
    if (Object.keys(exact).length) out.exact = exact;
    if (base.truncated) out.truncated = true;
    if (base.reduced) out.reduced = true;
    if (base.overrun || add.overrun) out.overrun = true;
    if (base.storedUntil !== undefined) out.storedUntil = base.storedUntil;
    if (base.gapAfter !== undefined) out.gapAfter = base.gapAfter;
    return out;
}

/**
 * History that replaces a live pen's data keeps the live values it does not have: every
 * point newer than its last stored point within the read (a bounding point after the
 * read's end does not count) and newer than the previous read (`liveFrom`), so a refresh
 * never takes back values already on screen, even when the historian has not stored the
 * last seconds yet.
 */
export function withLiveTail(history: PenData, current: PenData | undefined, readEnd = Infinity,
    liveFrom = -Infinity, liveOnly?: { from: number; to: number }): PenData {
    if (!current) return history;
    // Only values that came in live (from `from`), and up to `to`: the rest of what is on
    // screen came from earlier reads, which this one replaces.
    if (liveOnly) {
        const [a, b] = windowOf(current.t, liveOnly.from, liveOnly.to);
        const only: PenData = { ...current, t: current.t.slice(a, b), v: current.v.slice(a, b),
            q: current.q?.slice(a, b), min: current.min?.slice(a, b), max: current.max?.slice(a, b), exact: undefined };
        if (current.exact) {
            const ex = Object.entries(current.exact).filter(([k]) => +k >= a && +k < b);
            if (ex.length) only.exact = Object.fromEntries(ex.map(([k, x]) => [+k - a, x]));
        }
        if (current.open && b < current.t.length) delete only.open;
        current = only;
    }
    // What the historian holds: the gateway says up to when (its last stored value), else
    // the history's last point within the read.
    let stored = -Infinity;
    for (let i = history.t.length - 1; i >= 0; i--) {
        if (history.t[i] <= readEnd) { stored = history.t[i]; break; }
    }
    const known = history.storedUntil !== undefined;
    if (known) stored = history.storedUntil!;
    // Good values: only what came in live after what the previous history held (that, the
    // new read replaces at its own resolution), and only what the historian does not hold
    // yet (an aggregated read's slices hold the rest).
    const prev = current.storedUntil ?? liveFrom;
    const last = Math.max(stored, prev);
    const goodFrom = !known && history.mode === 'agg' && Number.isFinite(readEnd) ? Math.max(last, readEnd) : last;
    // A bad or uncertain one is kept whenever the history's own points do not reach it: the
    // historian may not have stored it yet, and a fault must not vanish (an earlier read's
    // end proves nothing about it).
    const cq = current.q;
    const isNotGood = (i: number) => cq !== undefined && cq[i] !== GOOD;
    const from = current.t.findIndex((x, i) => x > goodFrom || (x > stored && isNotGood(i)));
    if (from < 0) return current.overrun && !history.overrun ? { ...history, overrun: true } : history;
    const tail: PenData = {
        mode: current.mode, t: [], v: [], q: current.q ? [] : undefined,
        min: current.min ? [] : undefined, max: current.max ? [] : undefined
    };
    const openAt = current.open ? current.t.length - 1 : -1;
    // Once a bad or uncertain reading is kept, everything after it is kept too: its
    // recovery must not be dropped, or the fault would seem to last until the next change.
    let keepAll = false;
    for (let i = from; i < current.t.length; i++) {
        if (isNotGood(i) && current.t[i] > stored) keepAll = true;
        if (!keepAll && current.t[i] <= goodFrom) continue;
        let v = current.v[i];
        let lo = current.min?.[i] ?? null;
        let hi = current.max?.[i] ?? null;
        let qi = current.q ? current.q[i] : GOOD;
        if (i === openAt && current.open) {
            // The open slice is rebuilt from its samples the history does not have yet.
            // While a fault is kept, by what the history itself holds (not the previous read).
            const o = openSince(current.open, keepAll ? stored : last, stored);
            if (!o) continue;
            v = o.sum / o.n;
            lo = o.min;
            hi = o.max;
            qi = o.q;
        }
        // (A closed live slice that began before what the historian holds is kept as it is:
        // its later samples, a spike say, are not stored yet; its mean may repeat a few
        // stored ones, which is the smaller harm.)
        tail.t.push(current.t[i]);
        tail.v.push(v);
        const x = current.exact?.[i];
        if (x !== undefined && i !== openAt) (tail.exact ||= {})[tail.t.length - 1] = x;
        if (qi !== GOOD && !tail.q) tail.q = new Array(tail.t.length - 1).fill(GOOD);
        tail.q?.push(qi);
        tail.min?.push(lo);
        tail.max?.push(hi);
    }
    // (Where live values are kept, they cover the time: a gap the history ends on, nothing stored
    // for a while before the read, gives way to them.)
    const merged = tail.t.length ? mergePoints(withoutGapsFrom(history, tail.t[0]), tail) : history;
    const out: PenData = { ...merged };
    if (history.storedUntil !== undefined) out.storedUntil = history.storedUntil;
    else delete out.storedUntil;
    // Folded live points keep the series aggregated, with its band.
    if (tail.t.length && current.mode === 'agg') out.mode = 'agg';
    if (current.overrun) out.overrun = true;
    if (current.foldMs) out.foldMs = current.foldMs;
    // A live slice still filling stays open if it is still the last point.
    if (current.open && out.t.length && out.t[out.t.length - 1] === current.t[current.t.length - 1]) {
        const o = openSince(current.open, keepAll ? stored : last, stored);
        if (o) out.open = o;
    }
    return out;
}

/** The data without its gap points at or after `from`. */
function withoutGapsFrom(d: PenData, from: number): PenData {
    if (!d.q || !d.q.some((x, i) => x === GAP && d.t[i] >= from)) return d;
    const keep = d.t.map((_, i) => i).filter((i) => !(d.q![i] === GAP && d.t[i] >= from));
    const out: PenData = { ...d, t: keep.map((i) => d.t[i]), v: keep.map((i) => d.v[i]), q: keep.map((i) => d.q![i]) };
    if (d.min && d.max) {
        out.min = keep.map((i) => d.min![i]);
        out.max = keep.map((i) => d.max![i]);
    }
    if (d.exact) {
        const exact: Record<number, string> = {};
        keep.forEach((i, k) => { if (d.exact![i] !== undefined) exact[k] = d.exact![i]; });
        out.exact = Object.keys(exact).length ? exact : undefined;
    }
    return out;
}

/**
 * Gap points in rows of a pen that stores at least every `gapAfter` ms (a bound pen that says so):
 * where two rows are further apart, a point of quality GAP `gapAfter` after the first, so the line
 * breaks there. Rows that are bad or no value already break it.
 */
/**
 * Most characters of a text value a chart keeps, as the gateway's `Series.MAX_CHART_TEXT`: a
 * longer one is cut as it enters a chart's series (`chartText`), an export keeps it whole.
 */
export const MAX_CHART_TEXT = 256;

/**
 * A text value as a chart shows it, by the gateway's rule (`Series.chartText`): itself up to
 * MAX_CHART_TEXT characters (UTF-16 code units, a pair never split), else its first ones, then
 * `… (n characters, #crc)` with its count of code points and the CRC-32 of its UTF-8 bytes, so a
 * bound pen's long value reads as the same value would from the gateway, and two values that
 * differ only past the cut stay two states.
 */
export function chartText(text: string): string {
    if (text.length <= MAX_CHART_TEXT) return text;
    let end = MAX_CHART_TEXT;
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
    const crc = crc32([new TextEncoder().encode(text)]).toString(16).padStart(8, '0');
    let points = text.length;
    for (let i = 0; i + 1 < text.length; i++) {
        const c = text.charCodeAt(i);
        const next = text.charCodeAt(i + 1);
        if (c >= 0xd800 && c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
            points--;
            i++;
        }
    }
    return `${text.slice(0, end)}\u2026 (${points} characters, #${crc})`;
}

/**
 * The data with every text value cut as a chart keeps it (`chartText`) but those `whole` keeps;
 * the same data when none is cut.
 */
export function chartTexts(d: PenData, whole: (text: string) => boolean = () => false): PenData {
    const cut = (v: Value) => typeof v === 'string' && v.length > MAX_CHART_TEXT && !whole(v);
    if (!d.v.some(cut)) return d;
    return { ...d, v: d.v.map((v) => (cut(v) ? chartText(v as string) : v)) };
}

export function markGaps(d: PenData, gapAfter: number): PenData {
    if (!(gapAfter > 0)) return d;
    const at: number[] = [];
    for (let i = 1; i < d.t.length; i++) {
        const prevBreaks = d.v[i - 1] === null || (d.q ? d.q[i - 1] >= BAD : false);
        if (d.t[i] - d.t[i - 1] > gapAfter && !prevBreaks) at.push(d.t[i - 1] + gapAfter);
    }
    if (!at.length) return { ...d, gapAfter };
    const gaps: PenData = { mode: 'raw', t: at, v: at.map(() => null), q: at.map(() => GAP) };
    return { ...mergePoints({ ...d, q: d.q ?? d.t.map(() => GOOD) }, gaps), gapAfter };
}

/**
 * Whether the pen has something to show in [start, end]: a point in it, or a value held into it
 * from before, that is not a gap (a bad value is data too, shown as such).
 */
export function hasDataIn(d: PenData, start: number, end: number): boolean {
    const first = Math.max(0, indexAtOrBefore(d.t, start));
    for (let i = first; i < d.t.length && d.t[i] <= end; i++) {
        if (!d.q || d.q[i] !== GAP) return true;
    }
    return false;
}

/**
 * Whether the pen has a stored number in [start, end]: what points and bars centred on their points draw
 * (marks.spacedMarks), which show no value held into the range from before (hasDataIn), nor a gap or a bad point.
 */
export function hasPointIn(d: PenData, start: number, end: number): boolean {
    for (let i = Math.max(0, indexAtOrBefore(d.t, start)); i < d.t.length && d.t[i] <= end; i++) {
        if (d.t[i] >= start && typeof d.v[i] === 'number' && Number.isFinite(d.v[i])) return true;
    }
    return false;
}

/** Index of the last point at or before t, or -1. */
export function indexAtOrBefore(t: number[], at: number): number {
    let lo = 0;
    let hi = t.length - 1;
    let ans = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (t[mid] <= at) {
            ans = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return ans;
}

/** Cutting a series to a range cannot make an incomplete count exact. */
function sliceRows(d: PenData, a: number, b: number): PenData {
    const out: PenData = { mode: d.mode, t: d.t.slice(a, b), v: d.v.slice(a, b) };
    if (d.min && d.max) { out.min = d.min.slice(a, b); out.max = d.max.slice(a, b); }
    if (d.q) out.q = d.q.slice(a, b);
    if (d.truncated) out.truncated = true;
    if (d.overrun) out.overrun = true;
    if (d.reduced) out.reduced = true;
    return out;
}

/** The points in [start, end], with the one before start (which draws the line into it) if asked. */
export function sliceData(d: PenData, start: number, end: number, withPrior = true): PenData {
    const [a0, b] = windowOf(d.t, start, end);
    const a = withPrior ? Math.max(0, a0 - 1) : a0;
    return sliceRows(d, a, b);
}

/**
 * Rows in [start, end] with the one before and the one after (where there are), for a line
 * drawn and read across the edges as the chart draws it: held from the row before when
 * nothing follows.
 */
export function sliceBracketed(d: PenData, start: number, end: number): PenData {
    const [a0, b0] = windowOf(d.t, start, end);
    const a = a0 > 0 ? a0 - 1 : a0;
    const b = b0 < d.t.length ? b0 + 1 : b0;
    return sliceRows(d, a, b);
}

export function windowOf(t: number[], start: number, end: number): [number, number] {
    let a = indexAtOrBefore(t, start - 1) + 1;
    const b = indexAtOrBefore(t, end) + 1;
    if (a > b) {
        a = b;
    }
    return [a, b];
}

export interface Sample {
    t: number;
    v: Value;
    q: number;
    /** Interpolated between two stored points (linear pens). */
    interpolated: boolean;
    /** For an interpolated value: the times of the stored points on either side. */
    between?: [number, number];
}

/**
 * The pen's value at time `at` for the x-trace: the stored value at or before it for step
 * pens and text, linear interpolation for linear pens. Null outside the data, and on a
 * linear pen between a good value and a bad one (where the line stops); bad quality at and
 * after a bad value.
 */
export function sampleAt(d: PenData, at: number, linear: boolean): Sample | null {
    // Past the time its values are held to (a binding that has not answered yet): no data.
    if (d.heldUntil !== undefined && at > d.heldUntil) return null;
    const i = indexAtOrBefore(d.t, at);
    if (i < 0) {
        return null;
    }
    const v = d.v[i];
    const q = quality(d, i);
    if (q === GAP) {
        // Nothing stored here: no value, said as such (not bad quality).
        return { t: d.t[i], v: null, q: GAP, interpolated: false };
    }
    if (v === null || q === BAD) {
        return { t: d.t[i], v: null, q: BAD, interpolated: false };
    }
    if (!linear || typeof v !== 'number' || d.t[i] === at || i + 1 >= d.t.length || quality(d, i + 1) === GAP) {
        // (Before a gap the last value is held, never drawn towards a value after it.)
        return { t: d.t[i], v, q, interpolated: false };
    }
    const v2 = d.v[i + 1];
    if (quality(d, i + 1) === BAD) {
        // The line stops at the last good value before a bad one: what follows is read as the bad
        // quality it leads into, as the band drawn there says.
        return { t: d.t[i + 1], v: null, q: BAD, interpolated: false };
    }
    if (typeof v2 !== 'number') {
        // A gap (no value stored): nothing to read in between.
        return null;
    }
    const f = (at - d.t[i]) / (d.t[i + 1] - d.t[i]);
    return { t: at, v: v + (v2 - v) * f, q: Math.max(q, quality(d, i + 1)), interpolated: true, between: [d.t[i], d.t[i + 1]] };
}

const steps = new WeakMap<number[], number>();

/** A pen's usual time between stored points (the median of up to 200 gaps), for telling a long gap. */
export function typicalStep(d: PenData): number {
    const known = steps.get(d.t);
    if (known !== undefined) return known;
    const n = d.t.length;
    const every = Math.max(1, Math.floor(n / 200));
    const gaps: number[] = [];
    for (let i = every; i < n; i += every) gaps.push((d.t[i] - d.t[i - every]) / every);
    gaps.sort((a, b) => a - b);
    const step = gaps.length ? gaps[Math.floor(gaps.length / 2)] : Infinity;
    steps.set(d.t, step);
    return step;
}

/** Bad-quality periods: [start, end] where the pen's values are bad or missing (a gap is neither: nothing stored). */
export function badPeriods(d: PenData, until: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let from: number | null = null;
    for (let i = 0; i < d.t.length; i++) {
        const bad = quality(d, i) !== GAP && (d.v[i] === null || quality(d, i) === BAD);
        if (bad && from === null) {
            from = d.t[i];
        } else if (!bad && from !== null) {
            out.push([from, d.t[i]]);
            from = null;
        }
    }
    if (from !== null) {
        out.push([from, Math.max(from, until)]);
    }
    return out;
}
