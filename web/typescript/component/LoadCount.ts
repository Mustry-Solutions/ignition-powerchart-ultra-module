/**
 * The numbers of one load of the component's reads: `loadId` names this load, `next` counts its
 * requests from 1. Perspective keeps a page (and the component's gateway end, which drops a
 * request older than the newest of its stream) when the tab reloads: a new load id tells it the
 * numbers start again, whatever the browser's clock says. History, comparisons and bars share one
 * count, so their numbers never repeat.
 */
export class LoadCount {
    readonly loadId = newLoadId();
    private n = 0;

    next(): number {
        return ++this.n;
    }
}

/** A random name for one load of the component. */
function newLoadId(): string {
    const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (c?.randomUUID) return c.randomUUID();
    return `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}
