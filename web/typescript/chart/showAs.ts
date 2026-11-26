/** The ways a pen can be shown, and the pen settings for each. Pure. */
import { PenState } from './state';

/** The ways a pen can be shown, in the Pens tab's "Show as" choice. */
export type ShowAs = 'line' | 'step' | 'area' | 'bar' | 'points' | 'lane';

export const SHOW_AS: Array<{ value: ShowAs; label: string }> = [
    { value: 'line', label: 'Line' }, { value: 'step', label: 'Step line (holds each value)' }, { value: 'area', label: 'Area' },
    { value: 'bar', label: 'Bars' }, { value: 'points', label: 'Points' }, { value: 'lane', label: 'State lane (booleans, states, text)' }
];

/** The pen settings that make a pen show as one of the ways. */
export function showAsPatch(v: ShowAs): Partial<PenState> {
    switch (v) {
        case 'lane': return { discrete: true };
        case 'step': return { discrete: false, style: undefined, line: 'step' };
        case 'line': return { discrete: false, style: undefined, line: 'linear' };
        default: return { discrete: false, style: v, line: 'linear' };
    }
}
