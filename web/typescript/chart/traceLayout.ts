/**
 * X-trace labels: one box per pen at its value's height, moved apart just enough that no
 * two boxes overlap, and kept inside the plot. Pure.
 */

export interface LabelIn {
    id: string;
    /** Wanted centre, px from the top of the plot area. */
    y: number;
    height: number;
}

export interface LabelOut {
    id: string;
    /** Top edge after layout. */
    top: number;
    /** Wanted centre, for the leader line. */
    y: number;
}

/**
 * Places labels in order of their wanted position; overlapping runs are spread around
 * their mean, then the whole set is pushed inside [minY, maxY]. If they do not fit, they
 * stack from the top with the given gap (the plot is too small to avoid it).
 */
export function layoutLabels(labels: LabelIn[], minY: number, maxY: number, gap = 2): LabelOut[] {
    const items = labels
        .map((l) => ({ id: l.id, y: l.y, h: l.height, top: l.y - l.height / 2 }))
        .sort((a, b) => a.y - b.y);
    // Clusters: merge while a box overlaps the previous one.
    type Cluster = { items: typeof items; top: number; height: number };
    const clusters: Cluster[] = [];
    for (const it of items) {
        clusters.push({ items: [it], top: it.top, height: it.h });
        // Merge backwards while overlapping.
        while (clusters.length > 1) {
            const b = clusters[clusters.length - 1];
            const a = clusters[clusters.length - 2];
            if (a.top + a.height + gap <= b.top) break;
            const merged = [...a.items, ...b.items];
            const height = merged.reduce((s, x) => s + x.h, 0) + gap * (merged.length - 1);
            const wantedCentre = merged.reduce((s, x) => s + x.y, 0) / merged.length;
            clusters.splice(clusters.length - 2, 2, { items: merged, top: wantedCentre - height / 2, height });
        }
    }
    const out: LabelOut[] = [];
    // Keep inside the plot: shift clusters down from the top, then up from the bottom.
    let cursor = minY;
    for (const c of clusters) {
        c.top = Math.max(c.top, cursor);
        cursor = c.top + c.height + gap;
    }
    let limit = maxY;
    for (let i = clusters.length - 1; i >= 0; i--) {
        const c = clusters[i];
        if (c.top + c.height > limit) c.top = limit - c.height;
        limit = c.top - gap;
    }
    if (clusters.length && clusters[0].top < minY) {
        // Too many to fit: stack from the top.
        let y = minY;
        for (const c of clusters) {
            c.top = y;
            y += c.height + gap;
        }
    }
    for (const c of clusters) {
        let y = c.top;
        for (const it of c.items) {
            out.push({ id: it.id, top: y, y: it.y });
            y += it.h + gap;
        }
    }
    return out;
}

/** Whether two laid-out boxes overlap (for tests and checks). */
export function overlaps(a: { top: number; height: number }, b: { top: number; height: number }): boolean {
    return a.top < b.top + b.height && b.top < a.top + a.height;
}

/** The widest trace box, px; a box that says what a bar is and its period: WIDE_BOX. */
export const BOX = 260;
export const WIDE_BOX = 520;
/** The widest box on two lines, px; one whose second line is a bar's aggregation and period: WIDE_TWO_LINE_BOX. */
export const TWO_LINE_BOX = 320;
export const WIDE_TWO_LINE_BOX = 440;
/** A box on two lines: its height, px. */
export const TRACE_BOX_H2 = 34;

/** A box's width for so many characters of 11 px text, px (its swatch and padding included). */
export function boxWidth(chars: number): number {
    return chars * 6.6 + 34;
}

/**
 * Whether a trace box takes two lines rather than cutting its text short: one that says what a
 * bar is and its period (the value and pen on the first line, the period on the second), or one
 * whose value and name do not fit in a box (the value first, the name on the second line).
 */
export function boxLines(b: { value: string; name: string; word?: string; extra?: number }): 1 | 2 {
    if (b.word) return 2;
    return boxWidth(b.value.length + b.name.length + 1 + (b.extra ?? 0)) > BOX ? 2 : 1;
}

/** One x-trace for placement: its line's x and its boxes (top, text lengths for the width). */
export interface TraceIn {
    x: number;
    /**
     * chars: value and name (the longer line of a box on two lines); valueChars: the value alone
     * (a box short of room shows only that); lines: 2 for a box on two lines.
     */
    boxes: Array<{ top: number; chars: number; valueChars?: number; home?: [number, number]; wide?: boolean; lines?: 1 | 2 }>;
    /** A pinned trace is placed before the hover trace, which moves around them. */
    pinned?: boolean;
}

/**
 * Where a trace's boxes go: left of the line or right, how wide at most, moved by dy, and
 * compact (the value without the pen name); bottom is the lowest box edge.
 */
export interface TracePlacement {
    left: boolean;
    maxWidth: number;
    dy: number;
    compact: boolean;
    bottom: number;
    /**
     * A readout below the chart instead (a pinned trace with no room beside its line): its
     * time at `dy`, then its values one under the other, from the left edge.
     */
    below?: boolean;
    /** The hover trace with no free room: its boxes are not drawn (the legend has its values). */
    hidden?: boolean;
}

/** Height of one line of a readout below the chart (a box and its gap). */
export const READOUT_ROW = 22;

export const TRACE_BOX_H = 20;

/** Vertical shifts tried for a trace's boxes, at most two box heights. */
const SHIFTS = [0, 11, -11, 22, -22, 33, -33, 44, -44];

/**
 * Places the boxes of all traces together so no two traces' boxes overlap and each trace's
 * boxes sit between its own line and the next pinned line (never beside another trace's):
 * right of the line, else left; moved up or down by at most two box heights; else as values
 * without the pen names. A pinned trace that still does not fit gets its boxes below the
 * chart (the canvas grows to show them, its line reaches down to them). The hover trace short of
 * room between the pinned lines reaches past them; with no free room anywhere beside its line it
 * shows no boxes (the legend has its values). Obstacles (the time badges) are kept clear. Pinned traces go first.
 */
export function placeTraces(traces: TraceIn[], width: number, plotRight: number, minY = -Infinity, maxY = Infinity,
    obstacles: Array<{ x0: number; x1: number; y0: number; y1: number; pinned?: boolean }> = []): TracePlacement[] {
    type R = { x0: number; x1: number; y0: number; y1: number };
    // Obstacles of the hover trace (its badge) count only for the hover trace: moving the
    // pointer never moves a pinned trace's values.
    const placed: R[] = obstacles.filter((o) => o.pinned !== false);
    let hoverObstacles = false;
    const hits = (r: R) => placed.filter((p) => r.x0 < p.x1 && p.x0 < r.x1 && r.y0 < p.y1 && p.y0 < r.y1);
    const free = (rs: R[]) => rs.every((r) => hits(r).length === 0);
    const isPinned = (tr: TraceIn) => tr.pinned !== false;
    const order = traces.map((_, i) => i).sort((a, b) => (isPinned(traces[a]) ? 0 : 1) - (isPinned(traces[b]) ? 0 : 1)
        || (isPinned(traces[a]) ? traces[a].x - traces[b].x : 0));
    const out: TracePlacement[] = new Array(traces.length);
    for (const i of order) {
        const tr = traces[i];
        if (!isPinned(tr) && !hoverObstacles) {
            placed.push(...obstacles.filter((o) => o.pinned === false));
            hoverObstacles = true;
        }
        // The pinned lines on either side bound this trace's room.
        const others = traces.filter((o, j) => j !== i && isPinned(o)).map((o) => o.x);
        const leftBound = Math.max(2, ...others.filter((x) => x <= tr.x).map((x) => x + 4));
        const rightBound = Math.min(width - 2, ...others.filter((x) => x > tr.x).map((x) => x - 4));
        // (across: up to the chart's edges, past the pinned lines, for the hover trace short of room.)
        const room = (left: boolean, across = false) => (left ? tr.x - 8 - (across ? 2 : leftBound) : (across ? width - 2 : rightBound) - tr.x - 8);
        // (A box that says what a bar is and its period may be wider; short of room, it shows the value only.)
        const cap = (b: TraceIn['boxes'][number]) => (b.lines === 2 ? (b.wide ? WIDE_TWO_LINE_BOX : TWO_LINE_BOX) : b.wide ? WIDE_BOX : BOX);
        const full = (b: TraceIn['boxes'][number]) => Math.min(cap(b), boxWidth(b.chars));
        // (A box on two lines is taller; shown as the value only, it keeps that room.)
        const h = (b: TraceIn['boxes'][number]) => (b.lines === 2 ? TRACE_BOX_H2 : TRACE_BOX_H);
        const short = (b: TraceIn['boxes'][number]) => Math.min(cap(b), (b.valueChars ?? b.chars) * 6 + 22);
        const rects = (left: boolean, compact: boolean, dy: number, space: number): R[] | null => {
            const ws = tr.boxes.map((b) => (compact ? short(b) : full(b)));
            if (ws.some((w) => w > space)) return null;
            return tr.boxes.map((b, k) => {
                const x0 = left ? tr.x - 8 - ws[k] : tr.x + 8;
                return { x0, x1: x0 + ws[k], y0: b.top + dy, y1: b.top + dy + h(b) };
            });
        };
        const tops = tr.boxes.map((b) => b.top);
        const lo = Math.min(minY, ...tops);
        const hi = Math.max(maxY, ...tr.boxes.map((b) => b.top + h(b)));
        const inside = (rs: R[]) => rs.every((r) => r.y0 >= lo && r.y1 <= hi);
        // Value-only boxes only where each sits beside its own plot or lane.
        const atHome = (dy: number) => tr.boxes.every((b) => {
            const c = b.top + dy + h(b) / 2;
            return !b.home || (c >= b.home[0] - 2 && c <= b.home[1] + 2);
        });
        // Right of the line, unless the left has more room near the right edge, or another
        // pinned line is close on the right (each trace then uses the room on its left, so
        // a row of close traces shares the room between them).
        const need = Math.max(0, ...tr.boxes.map(full));
        const crowded = isPinned(tr) && room(false) < need;
        const preferLeft = (tr.x + 252 > plotRight || crowded) && room(true) > Math.min(room(false), 60);
        const sides = [preferLeft, !preferLeft];
        let pick: { left: boolean; compact: boolean; dy: number; rs: R[]; maxWidth: number } | undefined;
        // (Value-only boxes stay at their own level: moved further they could read as the
        // neighbouring plot's or lane's.)
        // The hover trace with no room between the pinned lines reaches past them, its boxes still
        // clear of every pinned trace's values and time: the values at the pointer show wherever
        // there is free room beside its line.
        for (const across of isPinned(tr) ? [false] : [false, true]) {
            for (const compact of [false, true]) {
                for (const dy of compact ? SHIFTS.slice(0, 3) : SHIFTS) {
                    for (const left of sides) {
                        if (pick) continue;
                        const rs = rects(left, compact, dy, room(left, across));
                        if (rs && inside(rs) && free(rs) && (!compact || atHome(dy))) pick = { left, compact, dy, rs, maxWidth: room(left, across) };
                    }
                }
            }
        }
        if (!pick && isPinned(tr)) {
            // Still in the chart if there is room anywhere beside the line, higher or lower: with
            // the pen names, so each value still says whose it is. (Below the chart it was out of view.)
            const minTop = Math.min(...tops);
            const shifts: number[] = [];
            const maxBottom = Math.max(...tr.boxes.map((b) => b.top + h(b)));
            for (let d = lo - minTop; d <= hi - maxBottom; d += 8) shifts.push(d);
            shifts.sort((a, b) => Math.abs(a) - Math.abs(b));
            for (const dy of shifts) {
                for (const left of sides) {
                    if (pick) break;
                    const rs = rects(left, false, dy, room(left));
                    if (rs && inside(rs) && free(rs)) pick = { left, compact: false, dy, rs, maxWidth: room(left) };
                }
                if (pick) break;
            }
        }
        if (!pick && isPinned(tr)) {
            // A readout below the chart and the others: the time, then the values.
            const rows = tr.boxes.length + 1;
            const w = Math.min(width - 16, 300);
            const block = (y: number): R => ({ x0: 8, x1: 8 + w, y0: y, y1: y + rows * READOUT_ROW });
            // (Not over the chart: a readout there hid the very lines it reads. The chart shows a
            // button that scrolls down to it.)
            let y = hi + 4;
            for (let k = 0; k < 200; k++) {
                const blocking = hits(block(y));
                if (!blocking.length) break;
                y = Math.max(...blocking.map((p) => p.y1)) + 4;
            }
            const b = block(y);
            placed.push(b);
            out[i] = { left: false, compact: false, dy: y, maxWidth: w, bottom: b.y1, below: true };
            continue;
        }
        if (!pick) {
            // The hover trace never covers a pinned trace's values: with no free room beside its
            // line anywhere it shows none (the legend has them, with its time).
            out[i] = { left: preferLeft, compact: false, dy: 0, maxWidth: 40, bottom: -Infinity, hidden: true };
            continue;
        }
        placed.push(...pick.rs);
        out[i] = { left: pick.left, compact: pick.compact, dy: pick.dy,
            maxWidth: Math.max(40, Math.min(Math.max(BOX, ...tr.boxes.map(cap)), pick.maxWidth)),
            bottom: Math.max(-Infinity, ...pick.rs.map((r) => r.y1)) };
    }
    return out;
}

/**
 * The traces' time badges (given widths): pinned ones first, from the left, each centred on
 * its line where it can be and moved along its row by at most half its width, else on the
 * next row; the hover badge last, so moving the pointer never moves a pinned badge. (The
 * canvas puts rows 0 and 1 below the time axis and further rows above it, so every badge
 * stays in view.) Always inside [0, width]. Returned in input order.
 */
export function placeBadges(items: Array<{ x: number; w: number; pinned?: boolean }>, width: number,
    gap = 4): Array<{ x: number; row: number }> {
    const order = items.map((_, i) => i).sort((a, b) => (items[a].pinned === false ? 1 : 0) - (items[b].pinned === false ? 1 : 0)
        || (items[a].pinned === false ? 0 : items[a].x - items[b].x));
    const rows: Array<Array<[number, number]>> = [];
    const out: Array<{ x: number; row: number }> = new Array(items.length);
    for (const i of order) {
        const { x, w } = items[i];
        const ideal = Math.max(2, Math.min(width - 2 - w, x - w / 2));
        let row = 0;
        let left = ideal;
        for (;; row++) {
            const taken = rows[row] ?? [];
            // The nearest free spot to the ideal one, within half a width.
            const tries = [ideal, ...taken.map(([, b]) => b + gap), ...taken.map(([a]) => a - gap - w)]
                .filter((l) => l >= 2 && l + w <= width - 2 && Math.abs(l - ideal) <= w / 2)
                .sort((p, q) => Math.abs(p - ideal) - Math.abs(q - ideal));
            const ok = tries.find((l) => taken.every(([a, b]) => l + w + gap <= a || l >= b + gap));
            if (ok !== undefined) { left = ok; break; }
            if (!taken.length) { left = ideal; break; }
        }
        (rows[row] = rows[row] ?? []).push([left, left + w]);
        out[i] = { x: left + w / 2, row };
    }
    return out;
}

/**
 * Of a list that scrolls, with rows of these heights: how many are above and below what is in
 * view (a row at least half in view counts as in view). What the cues "2 more readings ↑" and
 * "3 more readings ↓" say.
 */
export function rowsOutOfView(heights: number[], scrollTop: number, viewHeight: number): { above: number; below: number } {
    let top = 0;
    let above = 0;
    let below = 0;
    for (const h of heights) {
        const mid = top + h / 2;
        if (mid < scrollTop) above++;
        else if (mid > scrollTop + viewHeight) below++;
        top += h;
    }
    return { above, below };
}
