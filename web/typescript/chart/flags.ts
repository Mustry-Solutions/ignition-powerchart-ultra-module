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
export function clusterFlags(flags: NoteFlag[]): NoteFlag[][] {
    const sorted = flags.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    const out: NoteFlag[][] = [];
    for (const f of sorted) {
        const last = out[out.length - 1];
        if (last && last[0].y === f.y && f.x - last[0].x < 24) last.push(f);
        else out.push([f]);
    }
    return out;
}
