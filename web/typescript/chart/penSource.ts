import { PenState, tagPath } from './state';

export interface BindingChoice {
    id: string;
    name: string;
}

export type SourceChange = { path: string } | { ref: string; swap?: PenState };

/** A draft before it goes to the gateway (tagInfo) or to a binding already supplied by the view. */
export function sourceChange(pen: PenState, pens: PenState[], bindings: BindingChoice[], draft: string):
    SourceChange | { error: string } | null {
    if (pen.kind === 'tag') {
        const path = tagPath(draft);
        if (path === pen.path) return null;
        if (path.length > 1000) return { error: 'A tag path can have at most 1,000 characters.' };
        const match = /^\[([^\[\]]+)\](.+)$/.exec(path);
        if (!match || !match[1].trim() || match[2].split('/').some((part) => !part.trim())) {
            return { error: 'Enter the full tag path, for example [default]Line1/Flow.' };
        }
        if (pens.some((p) => p.id !== pen.id && p.kind === 'tag' && p.path?.toLowerCase() === path.toLowerCase())) {
            return { error: 'This tag is already on the chart. Choose another tag.' };
        }
        return { path };
    }
    if (pen.kind !== 'bound' || draft === pen.ref) return null;
    if (!bindings.some((b) => b.id === draft)) return { error: 'Choose a source supplied by the view.' };
    const swap = pens.find((p) => p.kind === 'bound' && p.ref === draft);
    if (swap && !bindings.some((b) => b.id === pen.ref)) {
        return { error: 'This source is already in use and the current binding is missing. Choose an unused source.' };
    }
    return { ref: draft, swap };
}

/** Change only the source. Expressions, limits, and notes continue to refer to the same pen ids. */
export function withSource(pens: PenState[], pen: PenState, change: SourceChange): PenState[] {
    return pens.map((p) => {
        if ('path' in change) return p.id === pen.id ? { ...p, path: change.path } : p;
        if (p.id === pen.id) return { ...p, ref: change.ref };
        return p.id === change.swap?.id ? { ...p, ref: pen.ref } : p;
    });
}
