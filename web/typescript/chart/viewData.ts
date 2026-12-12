/**
 * Chain View and Capsule Time: what the chart reads and draws when it shows only a condition's
 * periods (capsules). Each closed capsule is read on its own, as a comparison with its own range
 * along x and its own width (one read per capsule; raw where it fits), and lands there moved by its
 * shift; a capsule still open is the chart's own live data, moved the same way. The pens, notes,
 * alarms, traces and brushes are then laid on the scale (timeScale.ts), so the canvas, the axis and
 * the x-trace work in x as they work in time. Pure.
 */
import { Capsule, MAX_PICKED, movedStart, pickedCapsules, viewable } from './conditions';
import { capsuleColor, CompareCurve, Comparison, shiftForward } from './compare';
import type { AlarmEvent, RenderPen } from './options';
import { BAD, GAP, GOOD, PenData, PenResult, sliceData } from './series';
import { Brush, ChartView, MAX_CAPSULE_COLORS, Note } from './state';
import { capsuleStartLabel, chainScale, Segment, sinceScale, TimeScale, timeNear, xNear } from './timeScale';

/** Narrowest and widest a capsule's read is sized for, px. */
const MIN_WIDTH = 8;
const MAX_WIDTH = 20_000;

/** What a view shows: its scale, its capsules (oldest first) and the read of each closed one. */
export interface ViewPlan {
    view: ChartView;
    scale: TimeScale;
    caps: Capsule[];
    /** Every capsule it may pick from (`viewable`), oldest first: what a chosen colour is kept against. */
    among: Capsule[];
    /** One per closed capsule, oldest first: its range along x, the shift its own time is read with, its width. */
    windows: Comparison[];
}

/** The part of a view's axis shown: all of it, or what a zoom or pan left (within it). */
export interface ViewWindow {
    x0: number;
    x1: number;
}

/** The key of a capsule's read. */
export const capsuleKey = (start: number) => `cap:${start}`;
/** The key of a reference period's read. */
export const refKey = (r: { start: number; end: number }) => `ref:${r.start}:${r.end}`;

/**
 * A view with only the reference periods a chart may read: none longer than its configuration's maximum range
 * (`maxSpan`), whose read the gateway refuses; the view itself when it keeps them all.
 */
export function readableRefs(view: ChartView, maxSpan: number): ChartView {
    const refs = view.refs?.filter((r) => r.end - r.start <= maxSpan);
    return !view.refs || refs!.length === view.refs.length ? view : { ...view, refs };
}

/**
 * The capsules a view shows of those it may (`among`): those it picks, at most MAX_PICKED with Capsule Time's
 * reference periods, each a read of its own, the newest kept.
 */
export function shownCapsules(view: ChartView, among: Capsule[]): Capsule[] {
    const refs = view.mode === 'capsule' ? view.refs?.length ?? 0 : 0;
    const picked = pickedCapsules(among, view.pick);
    return refs ? picked.slice(-(MAX_PICKED - refs)) : picked;
}

/**
 * The plan of a view of a condition whose capsules are `all`: those it picks, laid on its scale, and
 * the read of each closed one sized so the whole chain (or the longest capsule) fits the plot's
 * width, or the part of it a zoom shows. Null when the condition has no capsule to show.
 */
export function viewPlan(view: ChartView, all: Capsule[], now: number, plotWidth: number, tz: string,
    shown?: ViewWindow | null, colors?: Record<string, string>): ViewPlan | null {
    const among = viewable(all);
    const since = view.mode === 'capsule';
    const refs = since ? view.refs ?? [] : [];
    const caps = shownCapsules(view, among);
    if (!caps.length) return null;
    const base = since ? sinceScale(caps, now) : chainScale(caps, now);
    // (Capsule Time's axis reaches as far as its longest period, a reference's too. Past every capsule only
    // references are drawn, and x there is no time of the chart's: no note, alarm or pinned trace lands there.)
    const longest = refs.reduce((m, r) => Math.max(m, r.end - r.start), 0);
    const scale: TimeScale = base.min + longest > base.max ? { ...base, max: base.min + longest } : base;
    const span = shown ? Math.max(1, shown.x1 - shown.x0) : Math.max(1, scale.max - scale.min);
    const windows: Comparison[] = [];
    const n = scale.segments.length;
    scale.segments.forEach((seg, k) => {
        if (seg.open) return;
        const dur = seg.end - seg.start;
        const x0 = view.mode === 'chain' ? seg.x0 : scale.min;
        const width = Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, (plotWidth * dur) / span)));
        // (Its year only when it is not the year of the newest capsule's end.)
        const label = capsuleStartLabel(seg.start, tz, now || caps[caps.length - 1].end);
        // (Capsule Time: by age, 0 the newest older one; the newest is the pen's own line.)
        const age = view.mode === 'capsule' ? Math.max(0, n - 2 - k) : 0;
        windows.push({ key: capsuleKey(seg.start), shift: x0 - seg.start, label, tag: label, index: age, source: 'capsule',
            range: { start: x0, end: x0 + dur }, width,
            ...(view.mode === 'capsule' ? { color: capsuleColor(age, chosenColor(colors, among, caps[k])) } : {}) });
    });
    // (Each reference period read on its own as a capsule is, from the same start, after them in the head.)
    refs.forEach((r, i) => {
        const dur = r.end - r.start;
        const width = Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, (plotWidth * dur) / span)));
        windows.push({ key: refKey(r), shift: scale.min - r.start, label: r.name, tag: r.name, index: MAX_PICKED + i, source: 'capsule',
            range: { start: scale.min, end: scale.min + dur }, width, ref: true });
    });
    return { view, scale, caps, among, windows };
}

/**
 * The capsules the legend's head lists as it lists comparisons: none in Chain View (one line runs
 * through them all); in Capsule Time the reference periods, then each older one, newest first (the
 * newest is the pens' own line).
 */
export function headWindows(plan: ViewPlan): Comparison[] {
    if (plan.view.mode === 'chain') return [];
    const segs = plan.scale.segments;
    const newest = segs.length ? capsuleKey(segs[segs.length - 1].start) : null;
    // (References first: they are what the others are held against.)
    return plan.windows.filter((w) => w.key !== newest).sort((a, b) => Number(!!b.ref) - Number(!!a.ref) || a.index - b.index);
}

/** The key a capsule's chosen colour is kept under: its start in whole ms. */
const colorKey = (start: number) => String(Math.round(start));

/**
 * Whether a colour kept under `key` is the capsule `cap`'s, one of `among` (every capsule a view may
 * pick, oldest first): kept by its start, found again while that start moves within what it is
 * known to (`rough`, an edge read from an aggregated slice), and once a finer read moves it
 * further, by `movedStart`.
 */
function keyOf(among: Capsule[], cap: Capsule, key: number): boolean {
    // (Within it, as a tick is: a start a finer read moved earlier.)
    if (key >= cap.start - (cap.rough ?? 0) - 1 && key < cap.end) return true;
    const k = among.findIndex((c) => c.start === cap.start);
    return k > 0 && movedStart(key, among[k - 1].end, cap);
}

/** The colour chosen for the capsule `cap`, one of `among`, if any. */
export function chosenColor(colors: Record<string, string> | undefined, among: Capsule[], cap: Capsule): string | undefined {
    if (!colors) return undefined;
    const exact = colors[colorKey(cap.start)];
    if (exact) return exact;
    const hit = Object.keys(colors).find((x) => keyOf(among, cap, Number(x)));
    return hit === undefined ? undefined : colors[hit];
}

/**
 * What the Pens tab's list says of each capsule's colour in Capsule Time, by its start: an older
 * one's colour and whether it was chosen; the newest drawn in each pen's own colour (`own`), which
 * the pen's own swatch changes. None in Chain View, which draws each pen in its colour.
 */
export function capsuleColorRows(plan: ViewPlan, colors: Record<string, string> | undefined): Map<number, { color?: string; chosen: boolean; own?: true }> {
    const out = new Map<number, { color?: string; chosen: boolean; own?: true }>();
    if (plan.view.mode !== 'capsule') return out;
    const n = plan.caps.length;
    plan.caps.forEach((c, k) => {
        if (k === n - 1) {
            out.set(c.start, { chosen: false, own: true });
            return;
        }
        const chosen = chosenColor(colors, plan.among, c);
        out.set(c.start, { color: plan.windows.find((w) => w.key === capsuleKey(c.start))?.color ?? capsuleColor(n - 2 - k, chosen), chosen: !!chosen });
    });
    return out;
}

/**
 * The chart's capsule colours with the capsule `cap`'s set (`color`) or back to its default (null),
 * any other key it was kept under taken away; past MAX_CAPSULE_COLORS, only those of the capsules
 * `shown`. `among`: every capsule the view may pick, oldest first. Undefined when none is left.
 */
export function withCapsuleColor(colors: Record<string, string> | undefined, among: Capsule[], cap: Capsule, color: string | null,
    shown: Capsule[]): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    for (const [key, v] of Object.entries(colors ?? {})) if (!keyOf(among, cap, Number(key))) out[key] = v;
    if (color) out[colorKey(cap.start)] = color;
    if (Object.keys(out).length > MAX_CAPSULE_COLORS) {
        for (const key of Object.keys(out)) if (!shown.some((c) => keyOf(among, c, Number(key)))) delete out[key];
    }
    return Object.keys(out).length ? out : undefined;
}

/** A view's zooms for Back: the windows before each zoom, of the axis they were made on (`axis`). */
export interface ZoomBack {
    axis: string;
    stack: Array<ViewWindow | null>;
}

export const NO_ZOOM_BACK: ZoomBack = { axis: '', stack: [] };

/** Most zooms of a view Back goes through. */
const MAX_ZOOM_BACK = 50;

/**
 * What a view's axis is, for its zooms: its view and its capsules (the open one by its start only,
 * as it grows). Another pick, range or capsule is another axis, whose windows
 * Back does not take.
 */
export function viewAxisKey(plan: ViewPlan): string {
    // (By their real times: a cut widening as an open one grows moves no capsule to another axis.)
    const segs = plan.scale.segments.map((g) => (g.open ? `${g.start}+` : `${g.start}:${g.end - g.start}`)).join(',');
    return `${plan.view.mode}:${plan.view.cond}:${segs}`;
}

/**
 * The zooms with one more made from `current` to `next` on `axis`: none when the window stays as it
 * was, nor while one zoom goes on (`ongoing`, wheel notches close together: one Back takes them all).
 */
export function pushZoom(back: ZoomBack, axis: string, current: ViewWindow | null, next: ViewWindow | null, ongoing: boolean): ZoomBack {
    const stack = back.axis === axis ? back.stack : [];
    if (sameWindow(current, next)) return back.axis === axis ? back : { axis, stack };
    if (ongoing && stack.length) return { axis, stack };
    return { axis, stack: [...stack, current].slice(-MAX_ZOOM_BACK) };
}

/** Back on `axis`: the window before the last zoom and the zooms left, or null when there is none. */
export function popZoom(back: ZoomBack, axis: string): { window: ViewWindow | null; back: ZoomBack } | null {
    if (back.axis !== axis || !back.stack.length) return null;
    return { window: back.stack[back.stack.length - 1], back: { axis, stack: back.stack.slice(0, -1) } };
}

function sameWindow(a: ViewWindow | null, b: ViewWindow | null): boolean {
    return a === b || (!!a && !!b && a.x0 === b.x0 && a.x1 === b.x1);
}

/**
 * A view's zooms moved from the scale `from` to `to` with the same capsules laid out anew (a cut
 * widening as an open capsule grows): each window kept on the real times it showed.
 */
export function movedZoom(w: ViewWindow | null, back: ZoomBack, from: TimeScale, to: TimeScale): { window: ViewWindow | null; back: ZoomBack } {
    const move = (x: ViewWindow | null): ViewWindow | null => {
        if (!x) return null;
        const a = timeNear(from, x.x0, 1);
        const b = timeNear(from, x.x1, -1);
        const x0 = a === null ? null : xNear(to, a, 1);
        const x1 = b === null ? null : xNear(to, b, -1);
        return x0 !== null && x1 !== null && x1 > x0 ? clampWindow(to, { x0, x1 }) : null;
    };
    return { window: move(w), back: { axis: back.axis, stack: back.stack.map(move) } };
}

/** A view window within the scale, at least a second wide; null for all of it. */
export function clampWindow(scale: TimeScale, w: ViewWindow | null): ViewWindow | null {
    if (!w) return null;
    const full = scale.max - scale.min;
    const span = Math.max(1000, Math.min(full, w.x1 - w.x0));
    if (span >= full) return null;
    const x0 = Math.max(scale.min, Math.min(scale.max - span, w.x0));
    return { x0, x1: x0 + span };
}

/**
 * A capsule's data on x from `a` to `b`: the rows there, the one before held from `a`, and the last
 * value held to `b`. `shift` moves real time onto x (0: already moved).
 */
export function clipTo(d: PenData, a: number, b: number, shift = 0): PenData {
    const moved = shift ? shiftForward(d, shift) : d;
    // (Where its values are known to on x: a pen whose binding has not answered for later time yet.)
    const known = d.heldUntil !== undefined ? d.heldUntil + shift : Infinity;
    // (The row before is held from `a` only when no row is at `a` itself.)
    const all = sliceData(moved, a, b, !moved.t.includes(a));
    // (A capsule ends where its condition turns false: a value stored at its very end is the one
    // after it, so it is left out and the value before held to the end instead; a part whose only
    // row is there has no value in the capsule.)
    const cut = all.t.length && all.t[all.t.length - 1] >= b ? cutLast(all) : all;
    // (Changes reduced to two per slice stay so in a capsule's part: its rows are no count of what is stored. Nor
    // are a read cut short or live values skipped: the part keeps saying not every value was read.)
    const s = { ...cut, ...(d.reduced ? { reduced: true } : {}), ...(d.truncated ? { truncated: true } : {}),
        ...(d.overrun ? { overrun: true } : {}) };
    const { heldUntil: _h, ...rest } = s;
    void _h;
    if (!s.t.length) return rest;
    const t = s.t.slice();
    // (The value before held from `a`: drawn there, never a sample stored in the capsule.)
    const heldIn = t[0] < a;
    if (heldIn) t[0] = a;
    const out: PenData = { ...rest, t, ...(known < b ? { heldUntil: known } : {}), ...(heldIn ? { drawnOnly: [a, ...(s.drawnOnly ?? [])] } : {}) };
    // (Held to the capsule's end, as the chart holds a value to the range's end, never past what is known.)
    const to = Math.min(b, known);
    const last = t.length - 1;
    if (t[last] < to && s.v[last] !== null && (!s.q || s.q[last] !== GAP)) {
        out.t = [...t, to];
        out.v = [...s.v, s.v[last]];
        if (s.q) out.q = [...s.q, s.q[last]];
        if (s.min && s.max) {
            out.min = [...s.min, s.min[last]];
            out.max = [...s.max, s.max[last]];
        }
        out.drawnOnly = [...(out.drawnOnly ?? []), to];
    }
    return out;
}

/** Data without its last row. */
function cutLast(d: PenData): PenData {
    const k = d.t.length - 1;
    const out: PenData = { ...d, t: d.t.slice(0, k), v: d.v.slice(0, k) };
    if (d.q) out.q = d.q.slice(0, k);
    if (d.min) out.min = d.min.slice(0, k);
    if (d.max) out.max = d.max.slice(0, k);
    return out;
}

/**
 * Parts laid one after another along x, a gap point between one's end and the next one's start. `linear`: a line drawn
 * straight between values, so a part known only to a time inside it ends there on its line, not at its last row.
 */
export function joinParts(parts: Array<{ data: PenData | undefined; end: number }>, linear = false): PenData | undefined {
    const shown = parts.filter((p) => p.data && p.data.t.length);
    if (!shown.length) return undefined;
    const agg = shown.some((p) => p.data!.mode === 'agg' && p.data!.min);
    const out: PenData = { mode: shown.some((p) => p.data!.mode === 'agg') ? 'agg' : 'raw', t: [], v: [], q: [],
        ...(shown.some((p) => p.data!.reduced) ? { reduced: true } : {}),
        ...(shown.some((p) => p.data!.truncated) ? { truncated: true } : {}),
        ...(shown.some((p) => p.data!.overrun) ? { overrun: true } : {}) };
    const min: Array<number | null> = [];
    const max: Array<number | null> = [];
    const drawnOnly: number[] = [];
    shown.forEach((p, k) => {
        const d = p.data!;
        drawnOnly.push(...(d.drawnOnly ?? []));
        // (A part before the last known only up to a time inside it (a binding's rows): its line breaks there, as the
        // last part's ends at its heldUntil below; nothing it holds is carried on.)
        const knownTo = k < shown.length - 1 && d.heldUntil !== undefined && d.heldUntil < p.end ? d.heldUntil : Infinity;
        let lastI = -1;
        for (let i = 0; i < d.t.length; i++) {
            if (d.t[i] > knownTo) {
                // (A line straight to the next value reaches the time it is known to on its way there: drawn to that point,
                // never a value stored, so statistics leave it out.)
                const v0 = lastI >= 0 ? d.v[lastI] : null;
                const v1 = d.v[i];
                const good = (j: number) => !d.q || (d.q[j] !== BAD && d.q[j] !== GAP);
                if (linear && lastI >= 0 && d.t[lastI] < knownTo && typeof v0 === 'number' && typeof v1 === 'number' && good(lastI) && good(i)
                    && out.t[out.t.length - 1] === d.t[lastI]) {
                    const at = v0 + (v1 - v0) * ((knownTo - d.t[lastI]) / (d.t[i] - d.t[lastI]));
                    out.t.push(knownTo);
                    out.v.push(at);
                    out.q!.push(d.q ? d.q[lastI] : GOOD);
                    if (agg) {
                        min.push(at);
                        max.push(at);
                    }
                    drawnOnly.push(knownTo);
                }
                break;
            }
            lastI = i;
            if (out.t.length && d.t[i] <= out.t[out.t.length - 1]) continue;
            out.t.push(d.t[i]);
            out.v.push(d.v[i]);
            out.q!.push(d.q ? d.q[i] : GOOD);
            if (agg) {
                const v = d.v[i];
                min.push(d.min ? d.min[i] : typeof v === 'number' ? v : null);
                max.push(d.max ? d.max[i] : typeof v === 'number' ? v : null);
            }
        }
        // (A row at that time itself, a value stored there or the hold row clipTo ends it with, is kept: the gap right after.)
        if (Number.isFinite(knownTo) && (!out.t.length || knownTo >= out.t[out.t.length - 1])) {
            out.t.push(out.t.length && out.t[out.t.length - 1] === knownTo ? knownTo + 1 : knownTo);
            out.v.push(null);
            out.q!.push(GAP);
            if (agg) {
                min.push(null);
                max.push(null);
            }
            return;
        }
        const end = Math.max(p.end, out.t[out.t.length - 1]);
        const next = k < shown.length - 1 ? shown[k + 1].data!.t[0] : end;
        if (next > end) {
            // (The line breaks right after the capsule: neither the cut nor a capsule after it whose
            // data has not come is time it held a value through.)
            out.t.push(Math.min((end + next) / 2, end + 1));
            out.v.push(null);
            out.q!.push(GAP);
            if (agg) {
                min.push(null);
                max.push(null);
            }
        }
    });
    if (out.q!.every((x) => x === GOOD)) delete out.q;
    if (agg) {
        out.min = min;
        out.max = max;
    }
    const gaps = shown.map((p) => p.data!.gapAfter).filter((x): x is number => x !== undefined);
    if (gaps.length) out.gapAfter = Math.max(...gaps);
    if (drawnOnly.length) out.drawnOnly = drawnOnly;
    // (Only the last part's: the parts before it end at a cut. Parts after it without data yet: its
    // line ends with it, never held across them.)
    const lastPart = shown[shown.length - 1];
    const last = lastPart.data!;
    const unread = parts.indexOf(lastPart) < parts.length - 1 ? Math.max(lastPart.end, out.t[out.t.length - 1]) : Infinity;
    const until = Math.min(last.heldUntil ?? Infinity, unread);
    if (Number.isFinite(until)) out.heldUntil = until;
    return out;
}

/** The end of a segment along x. */
const segEnd = (s: Segment) => s.x0 + (s.end - s.start);

/**
 * The pens as a view draws them, from the pens as drawn on time (`pens`, whose comparison curves
 * are the capsules' reads) and the chart's own data (`main`, for a capsule still open). Chain View:
 * each pen one line over its capsules, broken at each cut, and no comparisons. Capsule Time: the
 * newest capsule as the pen's line, each older one a solid curve from the same start in its own
 * colour (the capsule's, on every pen), newest first. A
 * condition keeps its lane, its capsules laid on the scale (in Capsule Time only the viewed one's,
 * each from the common start), and bars per period (`periodBars`) are not laid on a view.
 */
export function viewPens(pens: RenderPen[], plan: ViewPlan, main: Record<string, PenResult>,
    periodBars: (id: string) => boolean = () => false): RenderPen[] {
    const { scale, view } = plan;
    return pens.map((p) => {
        // (In Capsule Time no condition has a row: every capsule starts at the same place.)
        if (p.condition) {
            return { ...p, data: undefined, compare: undefined, condition: {
                capsules: capsulesOn(p.id === view.cond ? plan.caps : p.condition.capsules, plan, p.id === view.cond),
                ...(view.mode === 'capsule' ? { row: false as const } : {}) } };
        }
        // (Bars per period only: a pen drawn as bars on its stored points is laid as any line is.)
        if (periodBars(p.id)) return { ...p, data: undefined, compare: undefined };
        const curves = new Map((p.compare ?? []).filter((c) => c.source === 'capsule' && c.key).map((c) => [c.key!, c]));
        const live = main[p.id]?.data;
        const partOf = (seg: Segment, at: number): PenData | undefined => {
            const end = at + (seg.end - seg.start);
            if (seg.open) return live ? clipTo(live, at, end, at - seg.start) : undefined;
            const c = curves.get(capsuleKey(seg.start));
            // (Until its own read comes, as a capsule that just closed: the chart's own data, which holds it too.)
            return c ? clipTo(c.data, at, end) : live ? clipTo(live, at, end, at - seg.start) : undefined;
        };
        if (view.mode === 'chain') {
            const data = joinParts(scale.segments.map((seg) => ({ data: partOf(seg, seg.x0), end: segEnd(seg) })), p.line === 'linear' && !p.discrete);
            return { ...p, data, compare: undefined };
        }
        // (Each capsule's line ends with it: its last value is not held on to the axis's end.)
        const ownPart = (seg: Segment): PenData | undefined => {
            const d = partOf(seg, scale.min);
            return d && { ...d, heldUntil: Math.min(d.heldUntil ?? Infinity, scale.min + (seg.end - seg.start)) };
        };
        const segs = scale.segments;
        const newest = segs[segs.length - 1];
        const data = ownPart(newest);
        const older: CompareCurve[] = [];
        for (let k = segs.length - 2, age = 0; k >= 0; k--, age++) {
            const seg = segs[k];
            const d = ownPart(seg);
            const c = curves.get(capsuleKey(seg.start));
            const w = plan.windows.find((x) => x.key === capsuleKey(seg.start));
            if (d && c) older.push({ ...c, index: age, data: d, color: w?.color });
        }
        // (Each reference period from the same start, ending with it, after the capsules.)
        for (const w of plan.windows) {
            const c = w.ref ? curves.get(w.key) : undefined;
            if (!c || !w.range) continue;
            const d = clipTo(c.data, w.range.start, w.range.end);
            older.push({ ...c, index: w.index, data: { ...d, heldUntil: Math.min(d.heldUntil ?? Infinity, w.range.end) }, ref: true });
        }
        return { ...p, data, compare: older.length ? older : undefined };
    });
}

/** A condition's capsules laid on a view's scale: in Chain View where they meet its capsules; in Capsule Time the viewed one's from the common start. */
function capsulesOn(caps: Capsule[], plan: ViewPlan, viewed: boolean): Capsule[] {
    const { scale } = plan;
    if (plan.view.mode === 'capsule') {
        return viewed ? caps.map((c) => ({ start: scale.min, end: scale.min + (c.end - c.start), ...(c.open ? { open: true } : {}) })) : [];
    }
    const out: Capsule[] = [];
    for (const c of caps) {
        const a = xNear(scale, c.start);
        const b = xNear(scale, c.end, -1);
        if (a !== null && b !== null && b > a) out.push({ start: a, end: b, ...(c.open ? { open: true } : {}) });
    }
    return out;
}

/** Notes laid on the scale: those it shows, at their place along x (a range note cut to what it shows). */
export function viewNotes(notes: Note[], scale: TimeScale): Note[] {
    const out: Note[] = [];
    for (const n of notes) {
        const x = scale.toX(n.t);
        if (n.t2 === undefined) {
            if (x !== null) out.push({ ...n, t: x });
            continue;
        }
        const a = xNear(scale, n.t);
        const b = xNear(scale, n.t2, -1);
        if (a !== null && b !== null && b > a) out.push({ ...n, t: a, t2: b });
    }
    return out;
}

/** Alarms laid on the scale: their periods cut to what it shows. */
export function viewAlarms(alarms: AlarmEvent[], scale: TimeScale, now: number): AlarmEvent[] {
    const out: AlarmEvent[] = [];
    for (const a of alarms) {
        const x0 = xNear(scale, a.active);
        const x1 = xNear(scale, a.clear ?? now, -1);
        if (x0 === null || x1 === null || x1 < x0 || (x1 === x0 && scale.toX(a.active) === null)) continue;
        out.push({ ...a, active: x0, ...(a.clear !== undefined ? { clear: x1 } : {}), ...(a.ack !== undefined ? { ack: xNear(scale, a.ack) ?? undefined } : {}) });
    }
    return out;
}

/** Pinned traces (real times) laid on the scale: those it shows. */
export function viewTraces(traces: number[], scale: TimeScale): number[] {
    return traces.map((t) => scale.toX(t)).filter((x): x is number => x !== null);
}

/** Range brushes (real times) laid on the scale, their edges at the nearest edge it shows. */
export function viewBrushes(brushes: Brush[] | undefined, scale: TimeScale): Brush[] | undefined {
    if (!brushes) return undefined;
    return brushes.map((b) => {
        let a = xNear(scale, b.start);
        let e = xNear(scale, b.end, -1);
        // (Capsule Time: a brush reaching from before a capsule into it starts where the capsules do,
        // one reaching past a capsule's end ends with it.)
        if (scale.kind === 'since') {
            // (The newest capsule only: the times x stands for.)
            const newest = scale.segments[scale.segments.length - 1];
            const into = newest && b.end > newest.start && b.start < newest.end ? newest : undefined;
            if (a === null && into && b.start < into.start) a = scale.min;
            if (e === null && into && b.end > into.end) e = scale.min + (into.end - into.start);
        }
        // (One the view does not show stays in its place in the list, before the axis, so none is drawn for it.)
        return a !== null && e !== null && e > a ? { ...b, start: a, end: e } : { ...b, start: scale.min - 2, end: scale.min - 1 };
    });
}

/**
 * A brush of a view's table: the real times it says and the time in capsules it holds (in Capsule
 * Time its one capsule's, the capsules lying over each other), or `hidden` with its own times
 * (`own`) when the view does not show it (viewBrushes put it before the axis). Null when neither.
 */
export function viewBrushReal(plan: ViewPlan, b: Brush, own: Brush | undefined): { brush: Brush; ms: number; hidden?: true } | null {
    const { scale } = plan;
    if (b.end <= scale.min) return own ? { brush: own, ms: own.end - own.start, hidden: true } : null;
    const t = brushTimes(scale, b.start, b.end);
    if (!t) return null;
    const ms = scale.kind === 'since' ? t.end - t.start
        : scale.segments.reduce((n, g) => n + Math.max(0, Math.min(b.end, segEnd(g)) - Math.max(b.start, g.x0)), 0);
    return { brush: t, ms };
}

/** A brush drawn along x as real times: an edge in a cut moves to the capsule on the brush's side. */
export function brushTimes(scale: TimeScale, a: number, b: number): { start: number; end: number } | null {
    const start = timeNear(scale, Math.min(a, b), 1);
    let end = timeNear(scale, Math.max(a, b), -1);
    // (Capsule Time: a brush reaching into another capsule's part of the axis, or past every capsule into the
    // reference periods' alone, ends with the one it starts in.)
    const seg = start === null ? undefined : scale.segments.find((g) => start >= g.start && start <= g.end);
    if (scale.kind === 'since' && seg && (end === null || end < seg.start || end > seg.end)) end = seg.end;
    return start !== null && end !== null && end > start ? { start, end } : null;
}
