/**
 * One time model for every chart: a range with an optional live flag. Presets set the
 * span, absolute fields set the edges, span lock keeps the span while moving, "Go to
 * now" jumps to the present and follows it. There is no separate realtime mode. Pure.
 */
import { BAR_SETTLE_MS } from './bars';
import { ChartState, DAY, defaultState, HOUR, notesNotice, PenLimitSource, penLimitNotice, withinPenLimit } from './state';
import { parseTime, RangeExpr, resolveRange, spanWords } from './timeRange';

export const MIN_SPAN = 1000;

const UNITS: Record<string, number> = {
    s: 1000,
    sec: 1000,
    m: 60_000,
    min: 60_000,
    h: HOUR,
    hr: HOUR,
    d: DAY,
    w: 7 * DAY,
    mo: 30 * DAY,
    y: 365 * DAY
};

/**
 * "30s", "15m", "8h", "7d", "2w", "1M" or "1mo" (a month of 30 days), "1y" (365 days) or plain
 * milliseconds; NaN when not a span. As in the time picker, `M` is a month and `m` a minute; the
 * other units are read in either case.
 */
export function parseSpan(text: string | number): number {
    if (typeof text === 'number') {
        return text > 0 ? text : NaN;
    }
    const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr|d|w|mo|y)?\s*$/i.exec(text);
    if (!m) {
        return NaN;
    }
    const n = parseFloat(m[1]);
    const unit = m[2] === 'M' ? 'mo' : (m[2] ?? '').toLowerCase();
    const ms = unit ? n * UNITS[unit] : n;
    return ms > 0 ? Math.round(ms) : NaN;
}

/**
 * The times any chart shows, whatever its configuration allows: from 1 February 1970 (the gateway
 * reads nothing before 1970, and the whole month a first bar covers starts after it in every zone)
 * to 31 December 9999, at most MAX_SPAN long.
 */
export const EARLIEST = Date.UTC(1970, 1, 1);
export const LATEST = Date.UTC(9999, 11, 31);
/** The longest range: 100 years (of 365 days). */
export const MAX_SPAN = 100 * 365 * DAY;

/** A span within MIN_SPAN and the shorter of the maximum range and MAX_SPAN. */
export function clampSpan(spanMs: number, maxRange: number): number {
    return Math.max(MIN_SPAN, Math.min(maxRange, MAX_SPAN, spanMs));
}

/** The longest span a chart shows under a maximum range (Infinity: none), MAX_SPAN at most. */
export function longestSpan(maxRange: number): number {
    return clampSpan(maxRange, maxRange);
}

/**
 * A range within the times a chart shows (EARLIEST to LATEST, at most MAX_SPAN, at least
 * MIN_SPAN): one past them keeps its end, within them, and loses its start.
 */
export function inTime(start: number, end: number): { start: number; end: number } {
    const e = Math.min(LATEST, Math.max(EARLIEST + MIN_SPAN, end));
    return { start: Math.min(e - MIN_SPAN, Math.max(EARLIEST, e - MAX_SPAN, start)), end: e };
}

type Range = Pick<ChartState, 'start' | 'end' | 'live'>;

/** The range set on a state, within the times a chart shows (inTime); a range that is no number leaves it as it was. */
function withRange<T extends Range>(state: T, start: number, end: number, live: boolean): T {
    if (Number.isNaN(start) || Number.isNaN(end)) return state;
    const r = inTime(start, end);
    return { ...state, start: Math.round(r.start), end: Math.round(r.end), live };
}

/** "Go to now": same span, ending now, following the clock. */
export function goToNow<T extends Range>(state: T, now: number): T {
    const s = state.end - state.start;
    return withRange(state, now - s, now, true);
}

/** Live on jumps to now; live off freezes the range where it is. */
export function setLive<T extends Range>(state: T, live: boolean, now: number): T {
    return live ? goToNow(state, now) : withRange(state, state.start, state.end, false);
}

/** While live, the range moves with the clock. */
export function tick<T extends Range>(state: T, now: number): T {
    if (!state.live || state.end === now) {
        return state;
    }
    const s = state.end - state.start;
    return withRange(state, now - s, now, true);
}

/**
 * Moves the range by deltaMs. Moving back stops following now; the range never goes past
 * now. A move that reaches now keeps the chart where it is: "Go to now" resumes live.
 */
export function pan<T extends Range>(state: T, deltaMs: number, now: number): T {
    const s = state.end - state.start;
    // (Back stops at the earliest time with the span kept.)
    let end = Math.max(state.end + deltaMs, EARLIEST + s);
    if (end > now) {
        end = now;
    }
    if (deltaMs >= 0 && state.live) {
        return state;
    }
    return withRange(state, end - s, end, false);
}

/**
 * Zooms around an anchor (0 = left edge, 1 = right edge) by factor (< 1 zooms in). Span
 * lock refuses. A live chart zooms around now and stays live.
 */
export function zoom<T extends Range & { spanLock: boolean }>(state: T, factor: number, anchor: number,
    now: number, maxRange: number): T {
    if (state.spanLock || !(factor > 0)) {
        return state;
    }
    const s = state.end - state.start;
    const next = clampSpan(s * factor, maxRange);
    if (state.live) {
        return withRange(state, now - next, now, true);
    }
    const a = Math.max(0, Math.min(1, anchor));
    const pivot = state.start + s * a;
    // (Out past the earliest time it grows forward, and past now back.)
    let start = Math.max(EARLIEST, pivot - next * a);
    let end = start + next;
    if (end > now) {
        end = now;
        start = end - next;
    }
    return withRange(state, start, end, false);
}

/**
 * Box zoom or typed range. With span lock the span stays and the range centres on the
 * box. The range is clamped to the configuration's maximum and to now.
 */
export function setRange<T extends Range & { spanLock: boolean }>(state: T, start: number, end: number,
    now: number, maxRange: number): T {
    if (!(end > start)) {
        return state;
    }
    let s = end - start;
    let a = start;
    if (state.spanLock) {
        const keep = state.end - state.start;
        a = start + s / 2 - keep / 2;
        s = keep;
    }
    s = clampSpan(s, maxRange);
    let b = a + s;
    if (b > now) {
        b = now;
        a = b - s;
    }
    return withRange(state, a, b, false);
}

/**
 * A range picked in the time picker, as picked: a live one ends now and follows the clock,
 * a fixed one may end in the future (Today runs to midnight). Longer than allowed keeps
 * its end and loses the start.
 */
export function pickRange<T extends Range>(state: T, start: number, end: number, live: boolean, now: number,
    maxRange: number): T {
    const s = clampSpan(end - start, maxRange);
    return live ? withRange(state, now - s, now, true) : withRange(state, end - s, end, false);
}

/** The picker's arrows: back or forward by half the span. Forward stops at now. */
export function shiftHalf<T extends Range>(state: T, direction: -1 | 1, now: number): T {
    const half = (state.end - state.start) / 2;
    if (direction > 0 && state.end + half >= now && state.end <= now) {
        return withRange(state, now - (state.end - state.start), now, false);
    }
    return pan(state, direction * half, now);
}

/** The picker's zoom out: twice the span around the middle (a live chart stays live). */
export function zoomOut<T extends Range & { spanLock: boolean }>(state: T, now: number, maxRange: number): T {
    return { ...zoom({ ...state, spanLock: false }, 2, 0.5, now, maxRange), spanLock: state.spanLock };
}

/**
 * A range as the zoom history keeps it and a sync group shares it: its ends and Live, and a range
 * kept relative to now (now-8h, Today so far) with the zone that expression is worked out in, so
 * it comes back meaning the same hours.
 */
export interface KeptRange {
    start: number;
    end: number;
    live: boolean;
    /** A range kept relative to now, as the chart that kept it had it. */
    expr?: RangeExpr;
    /** The zone the expression is worked out in (absent: the chart's own when it comes back). */
    zone?: string;
}

/** A chart's range as kept (a copy); `zone`: the one its expression is worked out in. */
export function keptRange(c: KeptRange, zone = c.zone): KeptRange {
    return c.expr ? { start: c.start, end: c.end, live: c.live, expr: { ...c.expr }, ...(zone ? { zone } : {}) }
        : { start: c.start, end: c.end, live: c.live };
}

/** The same kept range: its ends, Live, expression and zone. */
export function sameKept(a: KeptRange, b: KeptRange): boolean {
    return a.start === b.start && a.end === b.end && a.live === b.live && (a.expr?.from ?? null) === (b.expr?.from ?? null)
        && (a.expr?.to ?? null) === (b.expr?.to ?? null) && (a.expr ? a.zone ?? null : null) === (b.expr ? b.zone ?? null : null);
}

/** Zoom and pan history: Back returns to the previous range, Reset to the first. */
export interface RangeHistory {
    stack: KeptRange[];
    home: KeptRange | null;
    /** The range before the first navigation, even after the bounded Back stack drops it. */
    origin?: KeptRange;
}

export const MAX_HISTORY = 50;

export function emptyHistory(home: KeptRange | null = null): RangeHistory {
    return { stack: [], home: home ? keptRange(home) : null };
}

export function pushHistory(h: RangeHistory, current: KeptRange, rememberOrigin = false): RangeHistory {
    const top = h.stack[h.stack.length - 1];
    if (top && sameKept(top, current)) {
        return rememberOrigin && !h.origin ? { ...h, origin: top } : h;
    }
    const range = keptRange(current);
    const stack = [...h.stack, range];
    return { ...h, stack: stack.slice(-MAX_HISTORY), origin: h.origin ?? (rememberOrigin ? range : undefined) };
}

/** The previous range and the history without it; null when there is nothing to go back to. */
export function popHistory(h: RangeHistory): { range: KeptRange; history: RangeHistory } | null {
    if (h.stack.length === 0) {
        return null;
    }
    const range = h.stack[h.stack.length - 1];
    const stack = h.stack.slice(0, -1);
    const origin = h.origin === range ? undefined : h.origin;
    return { range, history: { ...h, stack, origin } };
}

/**
 * A kept range as it is now: its expression worked out again in its zone (`tz` when it names
 * none), keeping the expression and the zone it came with; a live range without one ends now with its span; a
 * fixed one as it was. An expression that no longer reads as a range goes.
 */
export function rangeNow(r: KeptRange, now: number, tz: string): KeptRange {
    if (r.expr) {
        const x = resolveRange(r.expr.from, r.expr.to, r.zone ?? tz, now);
        if (x.ok) return { start: x.start, end: x.end, live: x.live, expr: { ...r.expr }, ...(r.zone ? { zone: r.zone } : {}) };
    }
    const span = r.end - r.start;
    return r.live ? { start: now - span, end: now, live: true } : { start: r.start, end: r.end, live: false };
}

/** A range from the zoom history on the chart (restore), and the whole range it stands for now. */
export interface Restored<T> {
    chart: T;
    full: KeptRange;
}

/**
 * Restores a range from history (Back, Reset): as it is now (rangeNow: "Today so far" still starts
 * at midnight in its zone, a live range comes back live at now), with its expression. Within the
 * chart's maximum range: a longer one keeps its end and loses the start (the history of a sync
 * group keeps the group's range, which may be longer than this chart allows); `full` is the range
 * whole. `tz`: the zone of an expression kept without one.
 */
export function restore<T extends Range & { expr?: RangeExpr }>(state: T, r: KeptRange, now: number, maxRange: number,
    tz: string): Restored<T> {
    const full = rangeNow(r, now, tz);
    const start = Math.max(full.start, full.end - longestSpan(maxRange));
    const chart: T = { ...withRange(state, start, full.end, full.live), expr: full.expr ? { ...full.expr } : undefined };
    return { chart, full };
}

/**
 * Whether a range changed by more than Live creeping forward does: its span, or its start by over
 * 5% of it (a zoom, a pan, a jump).
 */
export function rangeMoved(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
    const span = b.end - b.start;
    return Math.abs((a.end - a.start) - span) > 1 || Math.abs(a.start - b.start) > span * 0.05;
}

/**
 * Whether a fixed range whose end has passed is read once more, so its last values (and its last,
 * partial bar) are there: once its end has settled (the time store and forward may still bring
 * values for it, BAR_SETTLE_MS), when what is shown of the range was read (`readAt`, null: none of
 * this range yet) before that, and the final read was not made for this range yet (`last`, so it
 * is made once, also when it fails). A live range, or one still ending later, is read on its own clock.
 */
export function finalReadDue(chart: { start: number; end: number; live: boolean }, readAt: number | null, now: number,
    last: { start: number; end: number } | null, settle = BAR_SETTLE_MS): boolean {
    if (chart.live || readAt === null || now < chart.end + settle || readAt >= chart.end + settle) return false;
    return !(last && last.start === chart.start && last.end === chart.end);
}

/**
 * The clock moved: a live range follows it, one kept as an expression (now-8h, Today so far)
 * takes its start from the expression again, within the chart's maximum range.
 */
export function followClock<T extends Pick<ChartState, 'start' | 'end' | 'live' | 'expr'>>(c: T, now: number, tz: string,
    maxRange: number): T {
    if (c.live && c.expr) {
        const from = parseTime(c.expr.from, tz, now);
        const start = from === null ? null : Math.max(from, inTime(now - longestSpan(maxRange), now).start);
        if (start !== null && start < now && (start !== c.start || now !== c.end)) return { ...c, start, end: now };
    }
    return tick(c, now);
}

/** What a configuration allows a chart now: its pens and its range. */
export interface ChartLimits {
    /** Most pens (penLimit). */
    maxPens: number;
    /** Longest range in ms (Infinity: no limit). */
    maxRange: number;
    /** The zone a range kept as expressions is worked out in. */
    tz: string;
}

/** A chart snapshot as it opens now, and what of it was cut to the limits. */
export interface AdaptedChart {
    state: ChartState;
    /** Pens left out past the pen limit. */
    leftOut: number;
    /** The span the snapshot stood for when it was cut to the maximum range, else null. */
    cutSpan: number | null;
}

/**
 * A chart snapshot (a saved chart, a link, the view's own chart, the chart on screen after a
 * switch of configuration) as it opens under the configuration now: its first pens up to the pen
 * limit, a range kept as expressions worked out now, a live one ending now, and a range longer
 * than the maximum cut to its newest part (a live one stays live with the shorter span; an
 * expression it no longer is goes). The snapshot itself is left as it is, so a saved chart stays
 * the chart it was saved as; what was cut is in the answer, for the notice (adaptNotice).
 */
export function adaptChart(snapshot: ChartState, limits: ChartLimits, now: number): AdaptedChart {
    const pens = withinPenLimit(snapshot, limits.maxPens);
    let c = pens.state;
    if (c.expr) {
        const r = resolveRange(c.expr.from, c.expr.to, limits.tz, now);
        c = r.ok ? { ...c, start: r.start, end: r.end, live: r.live } : { ...c, expr: undefined };
    }
    if (!c.expr && c.live) c = goToNow(c, now);
    const full = c.end - c.start;
    const max = longestSpan(limits.maxRange);
    let cutSpan: number | null = null;
    if (full > max) {
        cutSpan = full;
        c = { ...c, start: c.end - max, expr: undefined };
    }
    // (Within the times any chart shows, also a range before 1970 or beyond the year 9999.)
    const within = inTime(c.start, c.end);
    if (within.start !== c.start || within.end !== c.end) c = { ...c, ...within, expr: undefined };
    return { state: c, leftOut: pens.leftOut, cutSpan };
}

/**
 * The chart on screen under a configuration changed in place: cut as a snapshot is (adaptChart)
 * only when it has more pens or a longer range than the configuration allows now; null when it
 * fits, so it stays exactly as it is.
 */
export function adaptOnScreen(chart: ChartState, limits: ChartLimits, now: number): AdaptedChart | null {
    const a = adaptChart(chart, limits, now);
    return a.leftOut || a.cutSpan !== null ? a : null;
}

/** What a view asks a chart to start with besides its pens (props.initial). */
export interface ViewStart {
    span: string;
    live: boolean;
    stacked: boolean;
}

/** The chart a view asks for without its pens, at `now`: its span (8 hours when it names none), Live and stacking. */
export function emptyChart(initial: ViewStart, now: number): ChartState {
    const spanMs = parseSpan(initial.span);
    return { ...defaultState(now, Number.isFinite(spanMs) ? spanMs : 8 * HOUR), live: initial.live, stacked: initial.stacked };
}

/**
 * A view's own empty chart as it opens within the limits, worked out for the time `at` the chart on
 * screen was made from the view (never for the time it is asked): what an unsaved chart without
 * pens is compared with for the address (keptState). A fixed range is the one of that time, so a
 * page left as the view opened it matches it at any time after.
 */
export function viewBlank(initial: ViewStart, limits: ChartLimits, at: number): ChartState {
    return adaptChart(emptyChart(initial, at), limits, at).state;
}

/** What a chart cut to the limits says (adaptChart), or null when nothing was cut. */
export function adaptNotice(source: PenLimitSource, snapshot: ChartState, adapted: AdaptedChart, limits: ChartLimits): string | null {
    const parts: string[] = [];
    if (adapted.leftOut) parts.push(penLimitNotice(source, snapshot.pens.length, limits.maxPens));
    if (adapted.cutSpan !== null) {
        const what = source === 'link' ? 'This link covers' : source === 'view' ? 'This view asks for'
            : source === 'saved' ? 'This saved chart covers' : 'This chart covers';
        const max = spanWords(longestSpan(limits.maxRange));
        parts.push(`${what} ${spanWords(adapted.cutSpan)} and a chart here shows at most ${max}: it shows the last ${max}.`);
    }
    const notes = notesNotice(source, snapshot.notes.length);
    if (notes) parts.push(notes);
    return parts.length ? parts.join(' ') : null;
}
