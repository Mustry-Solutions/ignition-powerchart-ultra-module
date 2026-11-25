/**
 * A pen's data in the browser, columnar as the gateway sends it, and the live append that
 * keeps a live chart steady: new values are added at the end, old ones dropped at the
 * start, nothing in between is touched. Pure.
 */

export type Value = number | string | null;

export const GOOD = 0;
export const UNCERTAIN = 1;
export const BAD = 2;

export interface PenData {
    mode: 'raw' | 'agg';
    t: number[];
    v: Value[];
    min?: Array<number | null>;
    max?: Array<number | null>;
    /** Quality per point; absent when all good. */
    q?: number[];
    truncated?: boolean;
    /** A discrete pen whose changes were reduced to two per slice: zoom in for all of them. */
    reduced?: boolean;
    /** Live values came faster than the gateway could buffer: some were skipped. */
    overrun?: boolean;
    /** Exact text of values JavaScript numbers cannot hold (large integers), by index. */
    exact?: Record<number, string>;
}

export interface PenResult {
    data?: PenData;
    error?: { code: string; message: string };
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
 * before it, which still draws the line into the chart.
 */
export function appendLive(d: PenData, incoming: PenData, keepFrom: number): PenData {
    let last = d.t.length ? d.t[d.t.length - 1] : -Infinity;
    const t = d.t.slice();
    const v = d.v.slice();
    const min = d.min ? d.min.slice() : undefined;
    const max = d.max ? d.max.slice() : undefined;
    let q = d.q ? d.q.slice() : undefined;
    for (let i = 0; i < incoming.t.length; i++) {
        // Only newer values: the series stays in time order even if a batch is not.
        if (!(incoming.t[i] > last)) {
            continue;
        }
        last = incoming.t[i];
        const qi = quality(incoming, i);
        if (qi !== GOOD && !q) {
            q = new Array(t.length).fill(GOOD);
        }
        t.push(incoming.t[i]);
        const value = incoming.v[i];
        v.push(value);
        if (min && max) {
            const n = typeof value === 'number' ? value : null;
            min.push(n);
            max.push(n);
        }
        if (q) {
            q.push(qi);
        }
    }
    // Drop what scrolled out, keeping one point before the window for the line.
    let cut = 0;
    while (cut + 1 < t.length && t[cut + 1] < keepFrom) {
        cut++;
    }
    const out: PenData = { mode: d.mode, t: t.slice(cut), v: v.slice(cut) };
    if (min && max) {
        out.min = min.slice(cut);
        out.max = max.slice(cut);
    }
    if (q) {
        out.q = q.slice(cut);
    }
    if (d.truncated) out.truncated = true;
    if (d.reduced) out.reduced = true;
    if (d.overrun || incoming.truncated) out.overrun = true;
    return out;
}

/**
 * History that replaces a live pen's data keeps the live values newer than what the
 * history read covered, so a refresh never takes back values already on screen.
 */
export function withLiveTail(history: PenData, current: PenData | undefined, coveredUntil: number): PenData {
    if (!current) return history;
    const from = current.t.findIndex((x) => x > coveredUntil);
    if (from < 0) return history;
    const tail: PenData = { mode: 'raw', t: current.t.slice(from), v: current.v.slice(from),
        q: current.q ? current.q.slice(from) : undefined };
    return appendLive(history, tail, -Infinity);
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

/** Points with a timestamp in [start, end]: [first index, last index + 1). */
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
}

/**
 * The pen's value at time `at` for the x-trace: the stored value at or before it for step
 * pens and text, linear interpolation for linear pens. Null outside the data or in a
 * bad-quality gap.
 */
export function sampleAt(d: PenData, at: number, linear: boolean): Sample | null {
    const i = indexAtOrBefore(d.t, at);
    if (i < 0) {
        return null;
    }
    const v = d.v[i];
    const q = quality(d, i);
    if (v === null || q === BAD) {
        return { t: d.t[i], v: null, q: BAD, interpolated: false };
    }
    if (!linear || typeof v !== 'number' || d.t[i] === at || i + 1 >= d.t.length) {
        return { t: d.t[i], v, q, interpolated: false };
    }
    const v2 = d.v[i + 1];
    if (typeof v2 !== 'number' || quality(d, i + 1) === BAD) {
        return { t: d.t[i], v, q, interpolated: false };
    }
    const f = (at - d.t[i]) / (d.t[i + 1] - d.t[i]);
    return { t: at, v: v + (v2 - v) * f, q: Math.max(q, quality(d, i + 1)), interpolated: true };
}

/** Bad-quality periods: [start, end] where the pen's values are bad or missing. */
export function badPeriods(d: PenData, until: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let from: number | null = null;
    for (let i = 0; i < d.t.length; i++) {
        const bad = d.v[i] === null || quality(d, i) === BAD;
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
