/** Note flags along the top of a plot, grouped where they would sit on one another. Pure. */

export interface NoteFlag {
    id: string;
    x: number;
    y: number;
    color: string;
    text: string;
    /** Opens the note (it can be changed); else only its text shows. */
    open: boolean;
}

/**
 * Flags close together (within 24 px of a group's first flag, on one plot) make one flag with
 * a count. Measured from the first, so a long run of notes makes many groups, never one.
 */
export function clusterFlags(flags: NoteFlag[], gap = FLAG_GAP): NoteFlag[][] {
    const sorted = flags.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    const out: NoteFlag[][] = [];
    for (const f of sorted) {
        const last = out[out.length - 1];
        if (last && last[0].y === f.y && f.x - last[0].x < 24) last.push(f);
        else out.push([f]);
    }
    // A group is drawn in the middle of its notes: one that would then touch the group before
    // it (closer than a flag is wide) joins it, so no two flags overlap.
    const merged: NoteFlag[][] = [];
    for (const c of out) {
        const prev = merged[merged.length - 1];
        if (prev && prev[0].y === c[0].y && flagX(c) - flagX(prev) < gap) prev.push(...c);
        else merged.push(c);
    }
    return merged;
}

/** The smallest distance between two flags' centres (a flag with a count is 24 px wide). */
export const FLAG_GAP = 26;

/** Where a group's flag is drawn: the middle of its notes. */
export function flagX(c: NoteFlag[]): number {
    return (c[0].x + c[c.length - 1].x) / 2;
}
