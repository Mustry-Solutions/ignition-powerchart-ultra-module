/**
 * One time model for every chart: a range with an optional live flag. Presets set the
 * span, absolute fields set the edges, span lock keeps the span while moving, "Go to
 * now" jumps to the present and follows it. There is no separate realtime mode. Pure.
 */
import { ChartState, DAY, HOUR } from './state';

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

/** "15m", "8h", "7d", "2w", "1mo", "1y" or plain milliseconds; NaN when not a span. */
export function parseSpan(text: string | number): number {
    if (typeof text === 'number') {
        return text > 0 ? text : NaN;
    }
    const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr|d|w|mo|y)?\s*$/i.exec(text);
    if (!m) {
        return NaN;
    }
    const n = parseFloat(m[1]);
    const unit = (m[2] ?? '').toLowerCase();
    const ms = unit ? n * UNITS[unit] : n;
    return ms > 0 ? Math.round(ms) : NaN;
}

/** A span as people say it: "15 min", "8 h", "7 days". */
export function formatSpan(ms: number): string {
    const parts: Array<[number, string, string]> = [
        [365 * DAY, 'year', 'years'], [30 * DAY, 'month', 'months'], [7 * DAY, 'week', 'weeks'],
        [DAY, 'day', 'days'], [HOUR, 'h', 'h'], [60_000, 'min', 'min'], [1000, 's', 's']
    ];
    for (const [size, one, many] of parts) {
        if (ms >= size && Math.abs(ms / size - Math.round(ms / size)) < 1e-9) {
            const n = Math.round(ms / size);
            return `${n} ${n === 1 ? one : many}`;
        }
    }
    if (ms >= DAY) {
        return `${(ms / DAY).toFixed(1)} days`;
    }
    if (ms >= HOUR) {
        return `${(ms / HOUR).toFixed(1)} h`;
    }
    if (ms >= 60_000) {
        return `${(ms / 60_000).toFixed(1)} min`;
    }
    return `${Math.round(ms / 1000)} s`;
}

export interface Preset {
    label: string;
    span: number;
}

export const PRESETS: Preset[] = [
    { label: '15m', span: 15 * 60_000 },
    { label: '1h', span: HOUR },
    { label: '8h', span: 8 * HOUR },
    { label: '1d', span: DAY },
    { label: '7d', span: 7 * DAY },
    { label: '30d', span: 30 * DAY },
    { label: '1y', span: 365 * DAY }
];

/** The presets a configuration allows. */
export function presetsWithin(maxRange: number): Preset[] {
    return PRESETS.filter((p) => p.span <= maxRange);
}

export function clampSpan(spanMs: number, maxRange: number): number {
    return Math.max(MIN_SPAN, Math.min(maxRange, spanMs));
}

type Range = Pick<ChartState, 'start' | 'end' | 'live'>;

function withRange<T extends Range>(state: T, start: number, end: number, live: boolean): T {
    return { ...state, start: Math.round(start), end: Math.round(end), live };
}

/** A preset span: a live chart ends now, a fixed one keeps its end. */
export function applySpan<T extends Range>(state: T, spanMs: number, now: number, maxRange: number): T {
    const s = clampSpan(spanMs, maxRange);
    const end = state.live ? now : Math.min(state.end, now);
    return withRange(state, end - s, end, state.live);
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
    let end = state.end + deltaMs;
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
    let start = pivot - next * a;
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
 * Typed start: with span lock the end follows, else the span changes. A start at or
 * after the end moves the whole range, keeping its span.
 */
export function setStart<T extends Range & { spanLock: boolean }>(state: T, start: number, now: number,
    maxRange: number): T {
    if (state.spanLock || start >= state.end) {
        const s = state.end - state.start;
        return { ...setRange({ ...state, spanLock: false }, start, start + s, now, maxRange), spanLock: state.spanLock };
    }
    return setRange(state, start, Math.max(start + MIN_SPAN, state.end), now, maxRange);
}

/**
 * Typed end: with span lock the start follows, else the span changes. An end at or
 * before the start moves the whole range, keeping its span.
 */
export function setEnd<T extends Range & { spanLock: boolean }>(state: T, end: number, now: number,
    maxRange: number): T {
    if (state.spanLock || end <= state.start) {
        const s = state.end - state.start;
        return { ...setRange({ ...state, spanLock: false }, end - s, end, now, maxRange), spanLock: state.spanLock };
    }
    return setRange(state, Math.min(state.start, end - MIN_SPAN), end, now, maxRange);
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

/** Zoom and pan history: Back returns to the previous range, Reset to the first. */
export interface RangeHistory {
    stack: Range[];
    home: Range | null;
}

export const MAX_HISTORY = 50;

export function emptyHistory(home: Range | null = null): RangeHistory {
    return { stack: [], home };
}

export function pushHistory(h: RangeHistory, current: Range): RangeHistory {
    const top = h.stack[h.stack.length - 1];
    if (top && top.start === current.start && top.end === current.end && top.live === current.live) {
        return h;
    }
    const stack = [...h.stack, { start: current.start, end: current.end, live: current.live }];
    return { ...h, stack: stack.slice(-MAX_HISTORY) };
}

/** The previous range and the history without it; null when there is nothing to go back to. */
export function popHistory(h: RangeHistory): { range: Range; history: RangeHistory } | null {
    if (h.stack.length === 0) {
        return null;
    }
    return { range: h.stack[h.stack.length - 1], history: { ...h, stack: h.stack.slice(0, -1) } };
}

/**
 * Restores a range from history; a live range comes back live at now. Within the chart's
 * maximum range: a longer one keeps its end and loses the start (the history of a sync group
 * keeps the group's range, which may be longer than this chart allows).
 */
export function restore<T extends Range>(state: T, r: Range, now: number, maxRange = Infinity): T {
    const start = Math.max(r.start, r.end - Math.max(MIN_SPAN, maxRange));
    if (r.live) {
        return goToNow(withRange(state, start, r.end, true), now);
    }
    return withRange(state, start, r.end, false);
}

/**
 * Whether a range changed by more than Live creeping forward does: its span, or its start by over
 * 5% of it (a zoom, a pan, a jump).
 */
export function rangeMoved(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
    const span = b.end - b.start;
    return Math.abs((a.end - a.start) - span) > 1 || Math.abs(a.start - b.start) > span * 0.05;
}
