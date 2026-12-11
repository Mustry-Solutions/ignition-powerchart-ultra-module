/**
 * Each pen's load: whether its data is on its way (the legend's spinner) and, once its last read
 * came, how long it took: the whole wait the browser measured, from asking the gateway to the pen's
 * data arriving, and the query, the historian's read of it on the gateway (`queryMs`).
 */

export interface PenLoad {
    /** Its read is on its way. */
    loading: boolean;
    /** The read it waits for (its loader and number): only that read ends the wait, never one it replaced. */
    by?: string;
    /** The whole wait of its last read that came, in ms. */
    totalMs?: number;
    /** Of it, the historian's read on the gateway, in ms, when the gateway said. */
    queryMs?: number;
    /** The tag it was read for: a pen id given to another pen (another tag, a bound pen) does not take these times over. */
    path?: string;
}

export type PenLoads = Record<string, PenLoad>;

/** The monotonic clock a pen's wait is measured on. */
export function monoNow(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * The pens read `by` asks for: loading, each keeping the times of its last read of the same tag
 * until the new one comes (another tag on the same pen id: those times were not its own).
 */
export function asking(loads: PenLoads, pens: ReadonlyArray<{ id: string; path: string }>, by: string): PenLoads {
    if (!pens.length) return loads;
    const next = { ...loads };
    for (const { id, path } of pens) {
        const was = next[id]?.path === path ? next[id] : undefined;
        next[id] = { ...was, loading: true, by, path };
    }
    return next;
}

/**
 * A loader gave up its reads (`prefix`: its reads' names, `h` for history, `b` for the chart's own
 * bars): a newer read asks again, or nothing is read (a range wholly after now, the pen gone). Their
 * pens stop spinning now, not once the request they no longer wait for ends; their times stay.
 */
export function abandon(loads: PenLoads, prefix: string): PenLoads {
    const gone = Object.keys(loads).filter((id) => loads[id].loading && loads[id].by?.startsWith(prefix));
    if (!gone.length) return loads;
    const next = { ...loads };
    for (const id of gone) next[id] = { ...loads[id], loading: false, by: undefined };
    return next;
}

/** A pen's data came from read `by`: its times now (nothing, when a newer read took the pen over). */
export function arrived(loads: PenLoads, id: string, by: string, totalMs: number, queryMs: number | undefined): PenLoads {
    if (loads[id]?.by !== by) return loads;
    const total = Math.max(0, Math.round(totalMs));
    const path = loads[id].path;
    return { ...loads, [id]: { loading: false, totalMs: total, ...(queryMs === undefined ? {} : { queryMs }), ...(path === undefined ? {} : { path }) } };
}

/**
 * Read `by` brought a part of a pen's data only (bars refreshed for the periods still open): no
 * spinner, and the times of the read that brought the whole stay, as a live chart's do.
 */
export function refreshed(loads: PenLoads, id: string, by: string): PenLoads {
    const was = loads[id];
    if (was?.by !== by) return loads;
    const { by: _by, ...kept } = was;
    return { ...loads, [id]: { ...kept, loading: false } };
}

/**
 * Read `by` ended without these pens' data (an error, no answer, given up): no spinner, and no
 * times that are not theirs. A pen a newer read waits for is left to it.
 */
export function ended(loads: PenLoads, ids: readonly string[], by: string): PenLoads {
    const still = ids.filter((id) => loads[id]?.loading && loads[id]?.by === by);
    if (!still.length) return loads;
    const next = { ...loads };
    for (const id of still) next[id] = { loading: false, path: loads[id].path };
    return next;
}

/** The query time the gateway sent with a pen's data, if it did. */
export function queryMsOf(raw: unknown): number | undefined {
    const q = typeof raw === 'object' && raw !== null ? (raw as { queryMs?: unknown }).queryMs : undefined;
    return typeof q === 'number' && Number.isFinite(q) && q >= 0 ? Math.round(q) : undefined;
}

/**
 * Whether a pen's data is on its way: its own read, or for a calculated pen or a condition the read
 * of any pen it is worked out from, through other calculated pens too (`inputsOf`).
 */
export function penLoading(loads: PenLoads, id: string, inputsOf: (id: string) => readonly string[] = () => []): boolean {
    const seen = new Set<string>();
    const visit = (x: string, depth: number): boolean => {
        if (seen.has(x) || depth > 40) return false;
        seen.add(x);
        return !!loads[x]?.loading || inputsOf(x).some((i) => visit(i, depth + 1));
    };
    return visit(id, 0);
}

/** A time in seconds, as precise as it is worth: 0.04 s, 0.42 s, 3.18 s, 12.4 s, 125 s. */
export function seconds(ms: number): string {
    const s = Math.max(0, ms) / 1000;
    if (s < 10) return `${s.toFixed(2)} s`;
    if (s < 100) return `${s.toFixed(1)} s`;
    return `${Math.round(s).toLocaleString('en')} s`;
}

/** A pen's load, when it is this pen's: read for the tag it shows now (a bound or calculated pen has none). */
export function loadOf(loads: PenLoads | undefined, id: string, path: string | undefined): PenLoad | undefined {
    const load = loads?.[id];
    return load && path !== undefined && load.path === path ? load : undefined;
}

/** What the legend says of a pen's last read: "0.42 s · query 0.35 s", or the total alone. */
export function loadText(load: PenLoad | undefined): string | null {
    if (!load || load.totalMs === undefined) return null;
    return load.queryMs === undefined ? seconds(load.totalMs) : `${seconds(load.totalMs)} · query ${seconds(load.queryMs)}`;
}

/** Its tooltip line. */
export function loadTip(load: PenLoad | undefined): string {
    if (!load || load.totalMs === undefined) return '';
    const total = `Total wait ${seconds(load.totalMs)}: from asking the gateway to this pen's data in the browser.`;
    return load.queryMs === undefined ? total : `${total}\nQuery ${seconds(load.queryMs)}: the historian's read on the gateway.`;
}

/** The widest text the legend keeps room for, so a new time never moves its columns. */
export const LOAD_TEXT_ROOM = '00.00 s · query 00.00 s';
