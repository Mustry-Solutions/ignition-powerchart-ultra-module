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
