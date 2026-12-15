/** The ways a pen can be shown, and the pen settings for each. Pure. */
import type { PenRow } from './penRows';
import { PenState } from './state';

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

/** A lane with known states offers a colour per state in place of a single pen colour. */
export function hasStateColours(row: PenRow): boolean {
    return row.discrete && !!row.states?.length;
}

/** The styles with a line width and dash in both pen editors. */
export function hasLineSettings(row: PenRow): boolean {
    return !row.discrete && ['line', 'step', 'area'].includes(row.showAs ?? 'line');
}
