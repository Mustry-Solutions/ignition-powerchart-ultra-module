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
 * Where the focus goes back to as a dialog closes: what opened it while it is still there; else, for one
 * opened from a row of a list (`fromRow`), that row's own control (`row`: else the row after it once its
 * chart was deleted, null once both are gone), else the list's filter (`list`); the chart's own place (`fallback`, such as the toolbar) only for one opened
 * elsewhere, or when the list is gone as well.
 */
export function focusBack<E>(opener: E | null, fromRow: boolean, row: E | null, list: E | null, fallback: E | null): E | null {
    if (opener) return opener;
    if (fromRow) return row ?? list ?? fallback;
    return fallback;
}

/**
 * Where the focus goes once a restore pressed from a row's Restore of Recently deleted is done: failed (its
 * row still there, its Restore able to take the focus again, in `now`), back on that Restore, for a retry;
 * restored, the Restore of the row after it (in `before`, the rows as they were when it was pressed) that can
 * still take the focus, else of the nearest row before it, else null: the list's heading.
 */
export function afterRestore(before: readonly string[], restored: string, now: readonly string[]): string | null {
    if (now.includes(restored)) return restored;
    const at = before.indexOf(restored);
    const there = new Set(now);
    for (let i = at + 1; at >= 0 && i < before.length; i++) if (there.has(before[i])) return before[i];
    for (let i = (at >= 0 ? at : before.length) - 1; i >= 0; i--) if (there.has(before[i])) return before[i];
    return null;
}

/** Where the focus is as a restore settles: on nothing (the page), on that row's own Restore, or elsewhere. */
export type RestoreFocusOn = 'nothing' | 'own' | 'elsewhere';

/**
 * What a restore pressed from a row's Restore does with the focus as it settles, and again as the list read after
 * a failed one comes (`afterRestore`'s row, the next one's or the heading): only where its wait took the focus,
 * so the focus on nothing or still on that Restore; never from another control (undefined: left where it is).
 */
export function restoreFocusTarget(on: RestoreFocusOn, before: readonly string[], restored: string,
    now: readonly string[]): string | null | undefined {
    if (on === 'elsewhere') return undefined;
    return afterRestore(before, restored, now);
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
