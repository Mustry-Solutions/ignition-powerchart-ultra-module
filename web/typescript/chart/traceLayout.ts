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

/** One x-trace for placement: its line's x and its boxes (top, and text length for the width). */
export interface TraceIn {
    x: number;
    boxes: Array<{ top: number; chars: number }>;
    /** A pinned trace is placed before the hover trace, which moves around them. */
    pinned?: boolean;
}

/**
 * Where a trace's boxes go: left of the line or right, dx further away from it, moved down
 * by dy (up when negative), how wide at most; bottom is the lowest box edge.
 */
export interface TracePlacement {
    left: boolean;
    maxWidth: number;
    dx: number;
    dy: number;
    bottom: number;
}

export const TRACE_BOX_H = 20;

/**
 * Places the boxes of all traces together so no two traces' boxes overlap: each trace's
 * boxes go right of its line (left near the right edge, or when another pinned trace is
 * close on its right), on the other side when that side is taken, then a little up or down
 * within [minY, maxY], then further out sideways. A pinned trace that still does not fit
 * goes below the others (the canvas grows to show it); the hover trace then just overlaps.
 * A box is never wider than the room on its side. Pinned traces go first, from the left.
 */
export function placeTraces(traces: TraceIn[], width: number, plotRight: number, minY = -Infinity, maxY = Infinity,
    boxW = 240, obstacles: Array<{ x0: number; x1: number; y0: number; y1: number }> = []): TracePlacement[] {
    type R = { x0: number; x1: number; y0: number; y1: number };
    // (Obstacles: the time badges, which boxes moved below the plot must not cover.)
    const placed: R[] = [...obstacles];
    const hits = (r: R) => placed.filter((p) => r.x0 < p.x1 && p.x0 < r.x1 && r.y0 < p.y1 && p.y0 < r.y1);
    const free = (rs: R[]) => rs.every((r) => hits(r).length === 0);
    const widest = (tr: TraceIn) => Math.max(0, ...tr.boxes.map((b) => b.chars * 6.6 + 34));
    const order = traces.map((_, i) => i).sort((a, b) => (traces[a].pinned === false ? 1 : 0) - (traces[b].pinned === false ? 1 : 0)
        || (traces[a].pinned === false ? 0 : traces[a].x - traces[b].x));
    const out: TracePlacement[] = new Array(traces.length);
    for (const i of order) {
        const tr = traces[i];
        const roomRight = width - tr.x - 12;
        const roomLeft = tr.x - 12;
        const room = (left: boolean) => (left ? roomLeft : roomRight);
        const crowded = tr.pinned !== false && traces.some((o) => o !== tr && o.pinned !== false && o.x >= tr.x
            && o.x - tr.x < Math.min(widest(tr), 260) + 16 && (o.x > tr.x || traces.indexOf(o) > i));
        const preferLeft = (crowded && roomLeft >= Math.min(widest(tr), 120))
            || (tr.x + boxW + 12 > plotRight && (roomLeft >= boxW || roomLeft > roomRight));
        const sides = [preferLeft, !preferLeft].filter((l, k) => k === 0 || room(l) >= 60);
        const rects = (left: boolean, dx: number, dy: number): R[] => {
            const max = Math.max(40, Math.min(260, room(left) - dx));
            return tr.boxes.map((b) => {
                const w = Math.min(max, b.chars * 6.6 + 34);
                const x0 = left ? tr.x - 8 - dx - w : tr.x + 8 + dx;
                return { x0, x1: x0 + w, y0: b.top + dy, y1: b.top + dy + TRACE_BOX_H };
            });
        };
        const base = rects(sides[0], 0, 0);
        const lo = Math.min(minY, ...base.map((r) => r.y0));
        const hi = Math.max(maxY, ...base.map((r) => r.y1));
        const inside = (rs: R[]) => rs.every((r) => r.y0 >= lo && r.y1 <= hi);
        let pick: { left: boolean; dx: number; dy: number } | undefined;
        // 1. Either side as they are.
        for (const l of sides) if (!pick && free(rects(l, 0, 0))) pick = { left: l, dx: 0, dy: 0 };
        // 2. A little up or down, inside the plot.
        for (let k = 1; !pick && k * 11 <= hi - lo; k++) {
            for (const dy of [k * 11, -k * 11]) {
                for (const l of sides) {
                    if (!pick && inside(rects(l, 0, dy)) && free(rects(l, 0, dy))) pick = { left: l, dx: 0, dy };
                }
            }
        }
        // 3. Further out sideways, past the boxes in the way.
        for (const l of sides) {
            let dx = 0;
            for (let k = 0; !pick && k < 20 && room(l) - dx >= 60; k++) {
                const rs = rects(l, dx, 0);
                const block = rs.flatMap(hits);
                if (!block.length) {
                    pick = { left: l, dx, dy: 0 };
                    break;
                }
                dx = (l ? tr.x - 8 - Math.min(...block.map((p) => p.x0)) : Math.max(...block.map((p) => p.x1)) - tr.x - 8) + 4;
            }
        }
        // 4. Below the others (pinned), or over them (hover, which moves on).
        if (!pick) {
            let dy = 0;
            if (tr.pinned !== false) {
                for (let k = 0; k < 100; k++) {
                    const blocking = rects(sides[0], 0, dy).flatMap((r) => hits(r).map((p) => p.y1 + 2 - r.y0));
                    if (!blocking.length) break;
                    dy += Math.max(...blocking);
                }
            }
            pick = { left: sides[0], dx: 0, dy };
        }
        const rs = rects(pick.left, pick.dx, pick.dy);
        placed.push(...rs);
        out[i] = { ...pick, maxWidth: Math.max(40, Math.min(260, room(pick.left) - pick.dx)),
            bottom: Math.max(-Infinity, ...rs.map((r) => r.y1)) };
    }
    return out;
}

/**
 * The traces' time badges (given widths): each centred on its line where it can be, moved
 * along its row by at most half its width, else on the next row down, always inside
 * [0, width]. Returned in input order.
 */
export function placeBadges(items: Array<{ x: number; w: number }>, width: number, gap = 4): Array<{ x: number; row: number }> {
    const order = items.map((_, i) => i).sort((a, b) => items[a].x - items[b].x);
    const rows: number[] = [];
    const out: Array<{ x: number; row: number }> = new Array(items.length);
    for (const i of order) {
        const { x, w } = items[i];
        const ideal = Math.max(2, Math.min(width - 2 - w, x - w / 2));
        let row = 0;
        let left = ideal;
        for (;; row++) {
            const end = rows[row] ?? -Infinity;
            left = Math.max(ideal, end + gap);
            if (left - ideal <= w / 2 && left + w <= width - 2) break;
            if (rows[row] === undefined) { left = ideal; break; }
        }
        rows[row] = left + w;
        out[i] = { x: left + w / 2, row };
    }
    return out;
}
