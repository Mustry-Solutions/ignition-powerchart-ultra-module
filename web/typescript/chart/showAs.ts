/** The ways a pen can be shown, the pen settings for each, and the line a new tag pen starts with. */
import { TagNodeInfo } from './penFacts';
import { LineMode, PenState } from './state';

/** The ways a pen can be shown, in the Pens tab's "Show as" choice. */
export type ShowAs = 'line' | 'step' | 'area' | 'bar' | 'points' | 'lane';

export const SHOW_AS: Array<{ value: ShowAs; label: string }> = [
    { value: 'line', label: 'Line' }, { value: 'step', label: 'Step line (holds each value)' }, { value: 'area', label: 'Area' },
    { value: 'bar', label: 'Bars' }, { value: 'points', label: 'Points' }, { value: 'lane', label: 'State lane (booleans, states, text)' }
];

/**
 * The pen settings that make a pen show as one of the ways. On a bound pen a line, stepped or not,
 * is the style 'line', so it overrides a binding that asks for another style (an unset style
 * inherits the binding's); on other pens a line is the unset style, as normalizeState keeps it.
 */
export function showAsPatch(v: ShowAs, kind: PenState['kind']): Partial<PenState> {
    const line = kind === 'bound' ? 'line' as const : undefined;
    switch (v) {
        case 'lane': return { discrete: true };
        case 'step': return { discrete: false, style: line, line: 'step' };
        case 'line': return { discrete: false, style: line, line: 'linear' };
        default: return { discrete: false, style: v, line: 'linear' };
    }
}

/**
 * The line a new pen of a tag starts with: a step line when its values are states (a lane draws it)
 * or its history holds each value until the next (deadband style Discrete, or Auto on an integer,
 * as the gateway reads it: TagInfo.historyDiscrete); else a straight line. Not known yet: straight.
 */
export function defaultLine(info: Pick<TagNodeInfo, 'discrete' | 'historyDiscrete'> | undefined): LineMode {
    return info?.discrete || info?.historyDiscrete ? 'step' : 'linear';
}

/**
 * The tag pens whose line nobody chose yet: each one added (or given by the view's own chart) before
 * its tag info was known, until it is. A pen is kept by its object, so any change to it (Show as, its
 * colour) or a chart opened in its place (saved, linked, a new copy of its state) leaves the line as
 * it is: a line a chart or a person set is never replaced.
 */
export class LineDefaults {
    private open = new WeakSet<PenState>();
    /**
     * How many pens were marked and not settled: none, and settle reads nothing (it runs on every
     * change of the chart, a live tick too). A marked pen taken off the chart before its info came
     * stays counted; it only costs settle a pass over the pens.
     */
    private waiting = 0;

    /** This tag pen's line is its default until its tag info is known. */
    mark(pen: PenState): void {
        if (pen.kind !== 'tag' || !pen.path || this.open.has(pen)) return;
        this.open.add(pen);
        this.waiting++;
    }

    /**
     * The pens with the line their tag info gives each marked one whose info is known now (an info
     * that could not be read leaves the line as it is); null when no line changes.
     */
    settle(pens: PenState[], tagInfo: Record<string, TagNodeInfo | { error: string }>): PenState[] | null {
        if (!this.waiting) return null;
        let out: PenState[] | null = null;
        pens.forEach((p, i) => {
            if (!this.open.has(p)) return;
            const info = tagInfo[(p.path ?? '').toLowerCase()];
            if (!info) return;
            this.open.delete(p);
            this.waiting--;
            if ('error' in info) return;
            const line = defaultLine(info);
            if (line === p.line) return;
            out = out ?? [...pens];
            out[i] = { ...p, line };
        });
        return out;
    }
}
