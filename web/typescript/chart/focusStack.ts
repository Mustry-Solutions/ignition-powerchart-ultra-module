/**
 * The modal parts open in a window (editor sheets, dialogs, confirmations), the newest last,
 * each in its scope (the chart it belongs to). Only the newest part of a scope keeps the focus
 * in it, and only from its own scope: two charts on a page may each have an editor open, and a
 * confirmation may open over an editor, without them pulling the focus from each other. Pure.
 */
export class FocusStack<T, S> {
    private open: Array<{ item: T; scope: S }> = [];

    push(item: T, scope: S): void {
        this.remove(item);
        this.open.push({ item, scope });
    }

    remove(item: T): void {
        this.open = this.open.filter((x) => x.item !== item);
    }

    /** The newest open part of a scope. */
    top(scope: S): T | undefined {
        for (let i = this.open.length - 1; i >= 0; i--) {
            if (this.open[i].scope === scope) return this.open[i].item;
        }
        return undefined;
    }

    /**
     * Whether focus that landed somewhere is brought back into this part: it is the newest of
     * its scope, and the focus went elsewhere in that scope (not into the part, nor out of the
     * scope, such as into another chart).
     */
    pulls(item: T, where: { inScope: boolean; inItem: boolean }): boolean {
        const entry = this.open.find((x) => x.item === item);
        return !!entry && this.top(entry.scope) === item && where.inScope && !where.inItem;
    }
}

/**
 * What opened a modal part: the control just pressed (the focus may not have reached it: a
 * browser that does not focus a clicked button, or another part that held the focus), else
 * the focused one, else what the part it replaces was opened from.
 */
export function pickOpener<E>(pressed: E | null, active: E | null, handOff: E | null): E | null {
    return pressed ?? active ?? handOff;
}

/**
 * The item of an open menu of `count` items a key moves the focus to from item `index` (-1: none
 * focused): the arrows to the next or the one before, round, Home and End to the first and the last; null for
 * any other key, or a menu without items.
 */
export function menuStep(index: number, count: number, key: string): number | null {
    if (count <= 0) return null;
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
    const down = key === 'ArrowDown';
    if (index < 0) return down ? 0 : count - 1;
    return (index + (down ? 1 : count - 1)) % count;
}
