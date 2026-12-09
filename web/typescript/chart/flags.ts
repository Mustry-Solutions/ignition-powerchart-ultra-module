/** Note flags along the top of a plot, grouped where they would sit on one another. Pure. */
import { AxisLayout } from './axes';
import { formatLong } from './format';
import { NOTE_COLOR, themedCss } from './ink';
import { Geometry, xOf } from './layout';
import { Note, PenState } from './state';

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

/** What the flags of the notes on screen are made from. */
export interface NoteFlagInput {
    /** Every note: the chart's own, the view's (bound) and the historians'. */
    notes: Note[];
    /** In a view, where notes lie along its x: each note as it is in real time, for the times its flag says. */
    real?: (id: string) => Note | undefined;
    chart: { start: number; end: number; pens: PenState[] };
    geometry: Geometry;
    layout: AxisLayout;
    tz: string;
    /** A pen's shortest label. */
    label(pen: PenState): string;
    /** The note can be changed here (a historian note, by a user who may). */
    editable(id: string): boolean;
    /** Where a note that cannot be changed here comes from, and so where to change it. */
    source(id: string): string;
}

/** Flags for the notes in the range, at the top of the plot (or lane) of each note's pen; across the chart: the first plot. */
export function noteFlags(input: NoteFlagInput): NoteFlag[] {
    const { chart: c, geometry: g, layout, tz } = input;
    const out: NoteFlag[] = [];
    for (const n of input.notes) {
        const end = n.t2 ?? n.t;
        if (end < c.start || n.t > c.end) continue;
        let rect = g.plots[0] ?? g.lanes[0];
        if (n.penId) {
            const lane = layout.lanes.indexOf(n.penId);
            const axis = layout.axes.find((a) => a.penIds.includes(n.penId!));
            rect = lane >= 0 ? g.lanes[lane] : axis ? g.plots[axis.plot] : rect;
        }
        if (!rect) continue;
        const r = input.real?.(n.id) ?? n;
        const when = r.t2 ? `${formatLong(r.t, tz)} to ${formatLong(r.t2, tz)}` : formatLong(r.t, tz);
        const pen = n.penId ? c.pens.find((x) => x.id === n.penId) : undefined;
        const editable = input.editable(n.id);
        out.push({ id: n.id, x: xOf(g, Math.max(n.t, c.start), c.start, c.end), y: rect.top + 1, color: themedCss(n.color ?? NOTE_COLOR),
            text: `${n.text}\n${when}${pen ? `\nOn ${input.label(pen)}` : ''}${editable ? '\nClick to change or delete' : `\n${input.source(n.id)}`}`, open: editable });
    }
    return out;
}
