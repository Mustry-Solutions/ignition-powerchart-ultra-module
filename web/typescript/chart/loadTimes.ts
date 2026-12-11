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
}

export type PenLoads = Record<string, PenLoad>;

/**
 * The pens read `by` asks for: loading, each keeping the times of its last read until the new one
 * comes, but for those in `fresh` (another tag on the same pen id: those times were not its own).
 */
export function asking(loads: PenLoads, ids: readonly string[], by: string, fresh?: ReadonlySet<string>): PenLoads {
    if (!ids.length) return loads;
    const next = { ...loads };
    for (const id of ids) {
        const was = fresh?.has(id) ? undefined : next[id];
        next[id] = { ...was, loading: true, by };
    }
    return next;
}

/** A pen's data came from read `by`: its times now (nothing, when a newer read took the pen over). */
export function arrived(loads: PenLoads, id: string, by: string, totalMs: number, queryMs: number | undefined): PenLoads {
    if (loads[id]?.by !== by) return loads;
    const total = Math.max(0, Math.round(totalMs));
    return { ...loads, [id]: queryMs === undefined ? { loading: false, totalMs: total } : { loading: false, totalMs: total, queryMs } };
}

/**
 * Read `by` ended without these pens' data (an error, no answer, given up): no spinner, and no
 * times that are not theirs. A pen a newer read waits for is left to it.
 */
export function ended(loads: PenLoads, ids: readonly string[], by: string): PenLoads {
    const still = ids.filter((id) => loads[id]?.loading && loads[id]?.by === by);
    if (!still.length) return loads;
    const next = { ...loads };
    for (const id of still) next[id] = { loading: false };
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
