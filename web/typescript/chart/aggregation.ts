/**
 * How much data to ask for, sized to the chart width: raw as stored while a pen has few
 * enough points to draw, else one slice per pixel with its minimum and maximum. Pure.
 */

export interface QueryPlan {
    /** Most raw points per pen before the gateway aggregates instead. */
    rawLimit: number;
    /** Slices of an aggregated pen. */
    buckets: number;
}

export const MIN_BUCKETS = 100;
export const MAX_BUCKETS = 4000;
export const MIN_RAW = 2000;
export const MAX_RAW = 30_000;

/** Width of the plot in CSS pixels and number of pens on screen. */
export function planFor(plotWidth: number, pens: number): QueryPlan {
    const w = Math.max(100, Math.round(Number.isFinite(plotWidth) ? plotWidth : 800));
    const buckets = Math.max(MIN_BUCKETS, Math.min(MAX_BUCKETS, w));
    // Raw points: about 8 per pixel for one pen, fewer per pen as pens add up, so the
    // whole chart stays a few hundred thousand points at most.
    const perPen = Math.round((w * 8) / Math.max(1, Math.sqrt(Math.max(1, pens))));
    return { buckets, rawLimit: Math.max(MIN_RAW, Math.min(MAX_RAW, perPen)) };
}

export interface Loaded {
    start: number;
    end: number;
    /** When it was read: a range ending later than that was read up to then, which is all there was. */
    asOf?: number;
    /** True when at least one pen came back aggregated. */
    aggregated: boolean;
    width: number;
    /**
     * Read while live, and followed by live values ever since: only then does the
     * time after `end` count as loaded.
     */
    live?: boolean;
    /**
     * Live updates dropped the points before this time: the range from start to here is no
     * longer on screen (its resolution, start to end, still is what was read).
     */
    droppedBefore?: number;
    /**
     * Shown up to here although read only to end: live values reached it before a pause.
     * Used for coverage only, so the read's resolution (start to end) stays as it was.
     */
    coveredUntil?: number;
}

/**
 * Whether the visible range needs a new query: it leaves what is loaded, or it zoomed in
 * on aggregated data far enough that slices get wider than about two pixels (wider already
 * where the gateway rounds them up to a historian's rollups), or the chart got much wider.
 * A small pan inside the loaded data does not query.
 */
export function needsQuery(loaded: Loaded | null, start: number, end: number, width: number,
    live = false): boolean {
    if (!loaded) {
        return true;
    }
    // A live chart that has followed live values since its read has its end covered by
    // them: only moving its start back, or zooming into aggregated data, needs the
    // historian. Going (back) to live from a past or paused range reads again.
    const from = Math.max(loaded.start, loaded.droppedBefore ?? -Infinity);
    const to = Math.max(loaded.end, loaded.coveredUntil ?? -Infinity);
    if (start < from - 1 || (!(live && loaded.live) && end > to + 1)) {
        return true;
    }
    if (loaded.aggregated) {
        const loadedSpan = loaded.end - loaded.start;
        const visibleSpan = end - start;
        if (visibleSpan > 0 && loadedSpan / visibleSpan > 1.8) {
            return true;
        }
        if (width > loaded.width * 1.5) {
            return true;
        }
    }
    return false;
}

/**
 * Whether a comparison read for `cover` is too coarse for the visible range: it came
 * aggregated and the range narrowed, or the chart widened, as needsQuery judges the chart's
 * own history (coverage is judged separately).
 */
export function compareTooCoarse(cover: { start: number; end: number; aggregated: boolean; width: number } | null,
    start: number, end: number, width: number): boolean {
    if (!cover || !cover.aggregated) return false;
    return needsQuery({ start: Math.min(cover.start, start), end: Math.max(cover.end, end), aggregated: true, width: cover.width },
        start, end, width, true);
}

/**
 * Whether the history read of [start, end] has answered: what is loaded covers the range (a
 * range ending after the read covers up to when it was read, which is all there was; a live
 * chart followed by live values since covers its moving end).
 */
export function rangeAnswered(loaded: Loaded | null, start: number, end: number, live = false): boolean {
    if (!loaded) return false;
    const from = Math.max(loaded.start, loaded.droppedBefore ?? -Infinity);
    const to = Math.max(loaded.end, loaded.coveredUntil ?? -Infinity);
    if (start < from - 1) return false;
    // (A live chart's end is now: read up to when it was read only when that was a live read.)
    if (live) return loaded.live === true || end <= to + 1;
    return Math.min(end, loaded.asOf ?? end) <= to + 1;
}

/**
 * Whether a chart says "No data in this range": only once the read for the range on screen has
 * answered with nothing. Not while it starts, while a pen waits for its first answer (data or an
 * error), while a read runs, or before one has been made for this range (the frames between a
 * range or page change and its read).
 */
export function noDataShown(o: {
    ready: boolean; pens: number; visible: number; anyData: boolean; unread: boolean; loading: boolean;
    loaded: Loaded | null; start: number; end: number; live: boolean;
}): boolean {
    return o.ready && o.pens > 0 && o.visible > 0 && !o.anyData && !o.unread && !o.loading
        && rangeAnswered(o.loaded, o.start, o.end, o.live);
}
