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

/** Where a trace's boxes go: left of the line or right, how wide at most, moved down by dy. */
export interface TracePlacement {
    left: boolean;
    maxWidth: number;
    dy: number;
}

export const TRACE_BOX_H = 20;

/**
 * Places the boxes of all traces together so no two traces' boxes overlap: each trace's
 * boxes go right of its line (left near the right edge, when there is room), on the other
 * side when that side is taken, and lower down when both are. A box is never wider than
 * the room on its side. Traces are placed in the given order (pinned ones first).
 */
export function placeTraces(traces: TraceIn[], width: number, plotRight: number, boxW = 240): TracePlacement[] {
    type R = { x0: number; x1: number; y0: number; y1: number };
    const placed: R[] = [];
    const hits = (r: R) => placed.filter((p) => r.x0 < p.x1 && p.x0 < r.x1 && r.y0 < p.y1 && p.y0 < r.y1);
    const widest = (tr: TraceIn) => Math.max(0, ...tr.boxes.map((b) => b.chars * 6.6 + 34));
    // Pinned traces from left to right, then the hover trace.
    const order = traces.map((_, i) => i).sort((a, b) => (traces[a].pinned === false ? 1 : 0) - (traces[b].pinned === false ? 1 : 0)
        || (traces[a].pinned === false ? 0 : traces[a].x - traces[b].x));
    const out: TracePlacement[] = new Array(traces.length);
    for (const i of order) {
        const tr = traces[i];
        const roomRight = width - tr.x - 12;
        const roomLeft = tr.x - 12;
        // A pinned trace with another pinned trace close on its right shows its values on the
        // left (when they fit there), so the two read on either side of the pair.
        const crowded = tr.pinned !== false && traces.some((o) => o !== tr && o.pinned !== false && o.x >= tr.x
            && o.x - tr.x < Math.min(widest(tr), 260) + 16 && (o.x > tr.x || traces.indexOf(o) > i));
        const preferLeft = (crowded && roomLeft >= Math.min(widest(tr), 120))
            || (tr.x + boxW + 12 > plotRight && (roomLeft >= boxW || roomLeft > roomRight));
        const sides = [preferLeft, !preferLeft].filter((l, i) => i === 0 || (l ? roomLeft : roomRight) >= 60);
        const rects = (left: boolean, dy: number): R[] => {
            const max = Math.max(40, Math.min(260, left ? roomLeft : roomRight));
            return tr.boxes.map((b) => {
                const w = Math.min(max, b.chars * 6.6 + 34);
                const x0 = left ? tr.x - 8 - w : tr.x + 8;
                return { x0, x1: x0 + w, y0: b.top + dy, y1: b.top + dy + TRACE_BOX_H };
            });
        };
        let left = sides[0];
        let dy = 0;
        const free = sides.find((l) => rects(l, 0).every((r) => hits(r).length === 0));
        if (free !== undefined) {
            left = free;
        } else {
            // Both sides taken: below the boxes in the way.
            for (let i = 0; i < 100; i++) {
                const blocking = rects(left, dy).flatMap((r) => hits(r).map((p) => p.y1 + 2 - r.y0));
                if (!blocking.length) break;
                dy += Math.max(...blocking);
            }
        }
        placed.push(...rects(left, dy));
        out[i] = { left, maxWidth: Math.max(40, Math.min(260, left ? roomLeft : roomRight)), dy };
    }
    return out;
}

/**
 * Centres of the traces' time badges (given widths), each as close to its line as it can
 * be without overlapping another badge or leaving [0, width]. Returned in input order.
 */
export function placeBadges(items: Array<{ x: number; w: number }>, width: number, gap = 4): number[] {
    const order = items.map((_, i) => i).sort((a, b) => items[a].x - items[b].x);
    const left: number[] = new Array(items.length);
    let prev = 2 - gap;
    for (const i of order) {
        left[i] = Math.max(items[i].x - items[i].w / 2, prev + gap);
        prev = left[i] + items[i].w;
    }
    let limit = width - 2;
    for (let k = order.length - 1; k >= 0; k--) {
        const i = order[k];
        if (left[i] + items[i].w > limit) left[i] = limit - items[i].w;
        limit = left[i] - gap;
    }
    return items.map((it, i) => left[i] + it.w / 2);
}
