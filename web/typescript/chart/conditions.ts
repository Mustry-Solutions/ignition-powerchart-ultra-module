/**
 * Conditions: the periods where an expression is true, as capsules. A condition's result is worked
 * out like a calculated pen's (chart/expr.ts); here it becomes periods. Over raw data a period runs
 * from the point where it turns true to the point where it turns false. Over aggregated data each
 * slice's lowest and highest value decide: a slice wholly true is inside, one wholly false outside,
 * and one that is both holds an edge, which is then known to that slice (put in its middle). Periods
 * apart by less than the condition's bridge are joined, then those shorter than its minimum are left
 * out. A period still true at the end of a live chart is open: it grows as values come. Pure.
 */
import { BAD, GAP, PenData } from './series';
import { truthy } from './expr';

export interface Capsule {
    start: number;
    end: number;
    /** Still true at the end of a live chart's data: its end is where the data ends, for now. */
    open?: boolean;
    /** Its start or end came from an aggregated slice: known to within this many milliseconds. */
    rough?: number;
    /** True since before the chart's range: its start is the range's, not when it began. */
    before?: true;
    /** Still true where the range ends: its end is the range's, not when it ended. */
    after?: true;
    /** Its start or end meets a time the condition has no value (a bad value or a gap): when it turned is not known. */
    unsure?: true;
}

/**
 * The capsules a view lays out: not one true since before the range, whose start is not known
 * (and moves with a live chart's range, which would move the whole view on every tick).
 */
export function viewable(caps: Capsule[]): Capsule[] {
    return caps.some((c) => c.before) ? caps.filter((c) => !c.before) : caps;
}

export interface ConditionRules {
    /** Periods shorter than this are left out (ms). */
    minMs: number;
    /** Periods apart by less than this are joined (ms). */
    bridgeMs: number;
}

type Slice = 'in' | 'out' | 'edge';

function sliceState(d: PenData, i: number): Slice {
    const v = d.v[i];
    if (v === null || (d.q && (d.q[i] === BAD || d.q[i] === GAP))) return 'out';
    const lo = d.min?.[i];
    const hi = d.max?.[i];
    if (typeof lo === 'number' && typeof hi === 'number') {
        const a = truthy(lo);
        const b = truthy(hi);
        return a && b ? 'in' : !a && !b ? 'out' : 'edge';
    }
    return truthy(v) ? 'in' : 'out';
}

/**
 * The capsules of a condition's result, each period where it is true, joined over gaps shorter than
 * the bridge and without the ones shorter than the minimum. `until`: where its last value holds to
 * (the end of the data read, or now while live). `live`: a period true up to `until` is open.
 */
export function capsulesOf(d: PenData, rules: ConditionRules, until: number, live = false): Capsule[] {
    const n = d.t.length;
    const raw: Capsule[] = [];
    const states: Slice[] = [];
    for (let i = 0; i < n; i++) states.push(sliceState(d, i));
    // (Never past `until`: a row after it, a planned one of a binding too, is not yet.)
    const endOf = (i: number) => Math.min(i + 1 < n ? d.t[i + 1] : Infinity, Math.max(d.t[i], until));
    const add = (a: number, b: number, rough: number) => {
        if (!(b > a)) return;
        const last = raw[raw.length - 1];
        if (last && last.end >= a) {
            last.end = Math.max(last.end, b);
            if (rough) last.rough = Math.max(last.rough ?? 0, rough);
            return;
        }
        raw.push(rough ? { start: a, end: b, rough } : { start: a, end: b });
    };
    for (let i = 0; i < n; i++) {
        const a = d.t[i];
        const b = endOf(i);
        const s = states[i];
        if (s === 'in') {
            add(a, b, 0);
        } else if (s === 'edge') {
            // (The edge somewhere in the slice: in its middle, on the side of the inside next to it.)
            const mid = a + (b - a) / 2;
            const before = i > 0 && states[i - 1] !== 'out';
            const after = i + 1 < n && states[i + 1] !== 'out';
            const half = (b - a) / 2;
            if (before && after) add(a, b, half);
            else if (before) add(a, mid, half);
            else if (after) add(mid, b, half);
            else add(a + (b - a) / 4, b - (b - a) / 4, half);
        }
    }
    // Joined over short gaps, then the short ones left out.
    const joined: Capsule[] = [];
    for (const c of raw) {
        const last = joined[joined.length - 1];
        if (last && c.start - last.end < rules.bridgeMs) {
            last.end = c.end;
            if (c.rough) last.rough = Math.max(last.rough ?? 0, c.rough);
        } else {
            joined.push({ ...c });
        }
    }
    // (One true up to `until` with no row turning it false there: open on a live chart, else still
    // true where the range ends, `after`. A row at its end that is still true, holds an edge, or has a bad
    // value or a gap (no value known) turns it false nowhere.)
    const closes = new Set<number>();
    // (Where a row of no value starts and ends: a capsule meeting one, turned true after it or false into it, turned
    // at a time not known.)
    const unknownFrom = new Set<number>();
    const unknownTo = new Set<number>();
    for (let i = 0; i < n; i++) {
        const known = d.v[i] !== null && !(d.q && (d.q[i] === BAD || d.q[i] === GAP));
        if (states[i] === 'out' && known) closes.add(d.t[i]);
        if (!known) {
            unknownFrom.add(d.t[i]);
            unknownTo.add(endOf(i));
        }
    }
    return joined.filter((c) => c.end - c.start >= rules.minMs)
        .map((c) => (unknownTo.has(c.start) || unknownFrom.has(c.end) ? { ...c, unsure: true as const } : c))
        .map((c) => (c.end < until || closes.has(c.end) ? c : live ? { ...c, open: true } : { ...c, after: true }));
}

/**
 * A condition's capsules as a step series: 1 inside, 0 outside, from its data's first time (or the
 * first capsule) on. What another pen that uses the condition reads, and what an export writes.
 */
export function capsuleSteps(caps: Capsule[], from: number): PenData {
    const t: number[] = [];
    const v: number[] = [];
    if (!caps.length || caps[0].start > from) {
        t.push(from);
        v.push(0);
    }
    for (const c of caps) {
        if (t.length && t[t.length - 1] === c.start) v[v.length - 1] = 1;
        else {
            t.push(c.start);
            v.push(1);
        }
        // (One still true where the range or the data ends turns false nowhere in it.)
        if (!c.open && !c.after) {
            t.push(c.end);
            v.push(0);
        }
    }
    return { mode: 'raw', t, v };
}

/** Most capsules Chain View and Capsule Time show at once. */
export const MAX_PICKED = 20;

/** The choices of how many of the latest capsules to show. */
export const LAST_CHOICES = [3, 5, 10, 20];

/** Which capsules a view shows: the latest so many, or those ticked, by their start. */
export type CapsulePick = { last: number } | { starts: number[] };

export const DEFAULT_PICK: CapsulePick = { last: 10 };

/** The pick as a chart keeps it from a link or a saved chart: a number of the latest, or starts, within bounds; else the default. */
export function pickOf(raw: unknown): CapsulePick {
    if (typeof raw === 'object' && raw !== null) {
        const o = raw as Record<string, unknown>;
        if (typeof o.last === 'number' && Number.isFinite(o.last)) return { last: Math.max(1, Math.min(MAX_PICKED, Math.round(o.last))) };
        if (Array.isArray(o.starts)) {
            const starts = [...new Set(o.starts.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 8.64e15))]
                .sort((a, b) => a - b).slice(-MAX_PICKED);
            return { starts };
        }
    }
    return DEFAULT_PICK;
}

/**
 * The capsules a pick shows, in time order: the latest so many, or the ticked ones still there. A
 * ticked start picks the capsule it falls in (or within its rough edge): a capsule whose start
 * moved as its data was read finer, or one that grew from an earlier start, stays picked.
 */
export function pickedCapsules(caps: Capsule[], pick: CapsulePick): Capsule[] {
    if ('last' in pick) return caps.slice(-Math.max(1, Math.min(MAX_PICKED, pick.last)));
    // (A tick is kept by the start it was given, found again within the capsule, within what its edge
    // is known to (`rough`), or once a finer read moved its start, `movedStart`.)
    return caps.filter((c, i) => pick.starts.some((t) => (t >= c.start - (c.rough ?? 0) && t <= c.end + (c.rough ?? 0))
        || (i > 0 && movedStart(t, caps[i - 1].end, c)))).slice(-MAX_PICKED);
}

/**
 * Whether a start kept for a capsule (a tick, a chosen colour) is the capsule `cap`'s after a finer
 * read moved its start: in it, or nearer its start than the end of the capsule before it (`prevEnd`),
 * so a capsule that is gone between them hands its start to neither.
 */
export function movedStart(key: number, prevEnd: number, cap: Capsule): boolean {
    return key < cap.end && key > (prevEnd + cap.start) / 2;
}

/** The pick with one capsule ticked or unticked: from then on the ticked ones, at most MAX_PICKED. */
export function togglePick(caps: Capsule[], pick: CapsulePick, start: number): CapsulePick {
    const now = pickedCapsules(caps, pick).map((c) => c.start);
    const next = now.includes(start) ? now.filter((s) => s !== start) : [...now, start];
    return { starts: next.sort((a, b) => a - b).slice(-MAX_PICKED) };
}

/** A duration in words: "45 s", "12 min", "2 h 27 min", "3 d 4 h". */
export function durationText(ms: number): string {
    const s = Math.round(Math.abs(ms) / 1000);
    if (s < 60) return `${s} s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
    const d = Math.floor(h / 24);
    return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}
