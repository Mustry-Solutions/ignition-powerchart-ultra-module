/**
 * Loads a chart's data from the gateway: history of the visible range per tag pen, each
 * comparison's earlier history, bars per period, and live values appended as they come. It
 * decides when to read again, keeps replies in order (a superseded reply is dropped), and keeps
 * live values that the historian has not stored yet. The chart gives it a request function and
 * what it shows (its view); the loader writes the data into the chart's state through `update`.
 * No React and no browser APIs beyond timers, so its races are tested on their own.
 */
import { compareTooCoarse, Loaded, needsQuery, planFor } from '../chart/aggregation';
import { Comparison, shiftForward } from '../chart/compare';
import { appendLive, emptyData, LIVE_MAX_POINTS, mergePoints, PenData, PenResult, readSeries, sliceData, withLiveTail } from '../chart/series';

/** A tag pen whose history is read. */
export interface LoaderPen {
    id: string;
    path: string;
    discrete: boolean;
}

/** A tag pen shown as one bar per period: what its bars are read for. */
export interface BarPen {
    id: string;
    path: string;
    /** What its bars are read for: a read for another spec is not shown for it. */
    spec: string;
    every: number;
    unit: string;
    value: string;
}

/** What the chart shows now, as the loader reads it. */
export interface LoaderView {
    chart: { start: number; end: number; live: boolean };
    /**
     * Tag pens whose history (and each comparison's) is read: the visible ones and the inputs of
     * visible calculated pens, except those drawn as bars per period (penReads).
     */
    pens: LoaderPen[];
    /** Tag pens drawn as bars per period whose bars are needed (visible, or used by a visible calculation). */
    bars: BarPen[];
    /** The plot's width in pixels. */
    width: number;
    comparisons: Comparison[];
    /** The configuration's longest range (Infinity: no limit). */
    maxRange: number;
    tz: string;
}

/** The part of the chart's state the loader writes. */
/** A bar pen's bars of a comparison's earlier period, moved forward by the shift they were read for. */
export type CompareBars = PenResult & { spec: string; shift: number };

export interface LoaderState {
    chart: { start: number; end: number; live: boolean };
    data: Record<string, PenResult>;
    /** Bars per period, with the spec they were read for. */
    barData: Record<string, PenResult & { spec: string }>;
    /** Tag pens' earlier data per comparison (by its key), then per pen. */
    compare: Record<string, Record<string, PenData>>;
    /** Bar pens' bars of each comparison's earlier period (by its key), moved forward, then per pen. */
    compareBars: Record<string, Record<string, CompareBars>>;
    loading: number;
    loaded: Loaded | null;
}

export interface LoaderHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    view(): LoaderView;
    /** The chart's state as it is now. */
    state(): LoaderState;
    /** Changes the chart's state from its latest value (every update before it applied); null: no change. */
    update(fn: (s: LoaderState) => Partial<LoaderState> | null): void;
    /** Changes whenever another chart is put on screen; replies for an older one are dropped. */
    generation(): number;
    mounted(): boolean;
    penName(id: string): string;
    toast(text: string): void;
    /** The history could not be read at all. */
    failed(text: string): void;
    /** A history read answered (or there are no tag pens): alarms and notes follow it. */
    afterRead(): void;
    /** History is there or on its way: alarms and notes may still want their own read for this end. */
    covered(end: number): void;
}

/** A gateway refusal's code, or 'error' (the loader does not depend on the delegate's error class). */
function codeOf(e: unknown): string {
    const c = (e as { code?: unknown } | null)?.code;
    return typeof c === 'string' ? c : 'error';
}

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

/**
 * Longest time without a live message (the gateway sends one at least every 5 seconds while
 * anything is subscribed) before live values may have been lost: the connection dropped, the
 * computer slept.
 */
export const LIVE_LATE_MS = 20_000;

/** One comparison's read of the earlier history. */
interface CompareRead {
    /** The comparison's key. */
    key: string;
    /** What it was read for (see compareKeyOf). */
    readKey: string;
    seq: number;
    shift: number;
    cover: { start: number; end: number; aggregated: boolean; width: number };
    buffer: Record<string, PenData>;
    errors: string[];
}

/** A random name for one load of the component (see HistoryLoader.nextSeq). */
function newLoadId(): string {
    const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (c?.randomUUID) return c.randomUUID();
    return `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

/** A bar read on its way: what it was read for and the range it covers. */
interface BarsRead {
    /** Its stream on the gateway: "bars" (the chart's own), "compare0bars" to "compare3bars". */
    stream: string;
    /** Its number in this load of the component (see nextSeq): a newer one of its stream replaces it. */
    seq: number;
    inputs: string;
    start: number;
    end: number;
}

export class HistoryLoader {
    constructor(private host: LoaderHost) {}

    private querySeq = 0;
    private queryTimer: ReturnType<typeof setTimeout> | undefined;
    private queryKey = '';
    private pendingAgg = false;
    /** The tag each pen's data on screen belongs to. */
    private dataPath: Record<string, string> = {};
    /** Per pen, the time of the first value that came in live (for this chart and tag). */
    private liveSince: Record<string, number> = {};
    /** Per pen, live values the historian did not hold at the last read (at most 20,000). */
    private liveArchive: Record<string, PenData | undefined> = {};
    /** The end of the range the current history read covers. */
    private queryEnd = 0;
    private prevQueryEnd = -Infinity;
    /** The end of the last history read that completed, for this chart. */
    lastReadEnd = -Infinity;
    /** Whether the current history read was made while live. */
    private queryLive = false;
    private inFlight: Loaded | null = null;
    /** Counts the times live was switched off, so a read from before a pause is not taken as live. */
    private liveBreaks = 0;
    private received = new Set<string>();
    /** The newest comparison request number given out. */
    private compareSeq = -1;
    /** The comparison read per slot (the comparison's place on the chart). */
    private compareReads: Record<number, CompareRead> = {};
    /** Live values that arrived before a pen's history, applied when it comes. */
    private liveBuffer: Record<string, PenData[]> = {};
    private liveGen = 0;
    /** The pens and the interval last subscribed (see syncLive). */
    private livePens = '';
    private liveInterval = 0;
    /**
     * Per pen, the tag its live values are for and the generation that subscribed it: a batch of
     * that generation or later is for this pen, also when the set changed since (a pen added
     * beside it), so no value of a pen that stays subscribed is lost to a change of the set.
     */
    private liveSubs: Record<string, { path: string; since: number }> = {};
    private liveBufferKey = '';
    /** The number of the last live message (see heard), null before the first one. */
    private liveN: number | null = null;
    /** When the last live message came, or the subscription was made. */
    private liveAt = 0;
    /** Live messages are expected: pens are subscribed. */
    private liveExpect = false;
    /** No live message came for longer than LIVE_LATE_MS: the next one reads the history again. */
    private liveLate = false;
    private liveWatch: ReturnType<typeof setInterval> | undefined;
    private resubscribedAt = 0;
    private liveRetries = 0;
    private liveRetry: ReturnType<typeof setTimeout> | null = null;
    /** A loaded range set in this update, before the state update lands. */
    private loadedNow: Loaded | null = null;
    /** Where the chart stood when live was last switched off. */
    private frozenEnd = -Infinity;
    /** Counts chart changes (reset), part of the live subscription's key. */
    private resets = 0;

    private barsTimer: ReturnType<typeof setTimeout> | undefined;
    /** When bars were last read, and the range they cover. */
    barsAt = 0;
    private barsCover: { start: number; end: number; key: string } | null = null;
    /** Per stream (see BarsRead), the bar read on its way: its answer is shown while it is still there. */
    private barsReads: Record<string, BarsRead> = {};
    /** A bar read was asked for while an equivalent one was on its way: once that is in, the range is checked again. */
    private barsQueued = false;

    /** Another chart is on screen: series still streaming for the one before are dropped from here on. */
    reset(): void {
        this.resets++;
        this.lastReadEnd = -Infinity;
        this.liveSince = {};
        this.liveArchive = {};
        this.nextSeq();
        this.nextCompareSeq();
        this.inFlight = null;
        this.queryKey = '';
        this.compareReads = {};
        this.liveBuffer = {};
        this.liveSubs = {};
        this.barsReads = {};
        this.barsQueued = false;
        this.barsCover = null;
    }

    /** The component goes away: timers stop, and the live subscription ends. */
    dispose(): void {
        clearTimeout(this.queryTimer);
        clearTimeout(this.barsTimer);
        if (this.liveRetry) clearTimeout(this.liveRetry);
        this.liveRetry = null;
        this.watchLive(false);
        if (this.livePens) {
            this.host.request('live', { loadId: this.loadId, gen: this.nextLiveGen(), pens: [] }).catch(() => undefined);
        }
    }

    /**
     * Live was switched off: what is on screen stays as it is (it reached the frozen end through
     * live values, which a history read could not yet have), and going live again reads the gap.
     */
    paused(chartEnd: number): void {
        this.liveBreaks++;
        const l = this.host.state().loaded;
        this.frozenEnd = Math.min(chartEnd, Date.now());
        if (l) {
            const frozen = { ...l, live: false, coveredUntil: Math.max(l.coveredUntil ?? l.end, this.frozenEnd) };
            // Seen by the next schedule at once, before the state update lands.
            this.loadedNow = frozen;
            this.host.update(() => ({ loaded: frozen }));
        }
        if (this.inFlight) this.inFlight = { ...this.inFlight, live: false, coveredUntil: this.frozenEnd };
    }

    // ----- bars per period -----

    /**
     * Bars per period are read on their own (the gateway sums, averages ... per period), when
     * a pen's setting changes, when the range leaves what was read, and every 30 seconds while
     * the newest period still grows (live, or a range ending later than now).
     */
    scheduleBars(force: boolean): void {
        const { chart, bars, comparisons } = this.host.view();
        const key = this.barsKey(bars, comparisons);
        if (!bars.length) {
            this.barsCover = null;
            const s = this.host.state();
            if (Object.keys(s.barData).length || Object.keys(s.compareBars).length) this.host.update(() => ({ barData: {}, compareBars: {} }));
            return;
        }
        const end = chart.live ? Date.now() : Math.min(chart.end, Date.now());
        const c = this.barsCover;
        // (A live chart's end moves all the time: within 30 seconds of what was read counts as read.)
        if (!force && c && c.key === key && chart.start >= c.start && end <= c.end + (chart.live ? 30_000 : 1)) return;
        clearTimeout(this.barsTimer);
        this.barsTimer = setTimeout(() => this.queryBars(), force ? 0 : 200);
    }

    /** What bars are read for: the bar pens' settings and the comparisons (each reads its own bars). */
    private barsKey(bars: BarPen[], comparisons: Comparison[]): string {
        return JSON.stringify([bars.map((p) => [p.id, p.spec]), comparisons.map((c) => [c.key, c.shift])]);
    }

    /**
     * The bars of the visible range, and each comparison's of its earlier range. Each is one read
     * at a time: while one for the same pens and setting covering the range is on its way (a
     * slow historian, the 30-second refresh coming again), no other starts, and its answer is
     * shown when it comes; once it is in, the range is checked again. A read whose pens,
     * setting, comparison or range changed is given up for a new one.
     */
    private async queryBars(): Promise<void> {
        const { chart, bars: pens, tz, comparisons } = this.host.view();
        if (!pens.length) return;
        const start = chart.start;
        const now = Date.now();
        const end = chart.live ? now : Math.min(chart.end, now);
        // (A range whose newest period still grows: any read of it on its way is as new as can be.)
        const growing = chart.live || chart.end > now;
        const key = this.barsKey(pens, comparisons);
        this.barsAt = now;
        const pensKey = JSON.stringify(pens.map((p) => [p.id, p.spec]));
        // (Reads by their stream on the gateway: the chart's own, and one per comparison slot. A
        // newer read of a stream replaces the one before there, so it does here too.)
        const streams = new Set(['bars', ...comparisons.map((_, slot) => `compare${slot}bars`)]);
        for (const k of Object.keys(this.barsReads)) if (!streams.has(k)) delete this.barsReads[k];
        const kept = new Set(comparisons.map((c) => c.key));
        if (Object.keys(this.host.state().compareBars).some((k) => !kept.has(k))) {
            this.host.update((s) => ({ compareBars: Object.fromEntries(Object.entries(s.compareBars).filter(([k]) => kept.has(k))) }));
        }
        const payload = pens.map((p) => ({ key: p.id, path: p.path, every: p.every, unit: p.unit, value: p.value }));
        const reads: Array<Promise<void>> = [];
        // A read for these inputs, unless an equivalent one is on its way.
        const begin = (slot: string, inputs: string, a: number, b: number, run: (read: BarsRead, mine: () => boolean) => Promise<void>): boolean => {
            const f = this.barsReads[slot];
            if (f && f.inputs === inputs && a >= f.start - 1 && (growing || b <= f.end + 1)) {
                this.barsQueued = true;
                return false;
            }
            const read: BarsRead = { stream: slot, seq: this.nextBarsSeq(), inputs, start: a, end: b };
            this.barsReads[slot] = read;
            const mine = () => this.host.mounted() && this.barsReads[slot] === read;
            reads.push(run(read, mine).finally(() => {
                if (this.barsReads[slot] === read) delete this.barsReads[slot];
            }));
            return true;
        };
        begin('bars', pensKey, start, end, async (read, mine) => {
            try {
                const res = await this.host.request('bars', { stream: read.stream, loadId: this.loadId, seq: read.seq, start, end, tz, pens: payload }) as
                    { pens?: Record<string, unknown> };
                if (!mine()) return;
                const barData: Record<string, PenResult & { spec: string }> = {};
                for (const p of pens) barData[p.id] = { ...readSeries(res?.pens?.[p.id]), spec: p.spec };
                this.host.update(() => ({ barData }));
            } catch (e) {
                if (!mine()) return;
                this.barsCover = null;
                const barData: Record<string, PenResult & { spec: string }> = {};
                for (const p of pens) barData[p.id] = { error: { code: 'error', message: errorText(e) }, spec: p.spec };
                this.host.update(() => ({ barData }));
            }
        });
        // (What is read counts from when its read started: one still on its way, its own range.)
        const ownRead = this.barsReads.bars;
        if (ownRead) this.barsCover = { start: ownRead.start, end: ownRead.end, key };
        // Each comparison's bars: the same periods and value of the earlier range, moved forward
        // (read to the earlier range's own end, as a comparison's history is), kept with the
        // shift they were read for.
        comparisons.forEach((cmp, slot) => {
            const until = chart.live ? now : Math.min(chart.end, now + cmp.shift - 1000);
            const shift = cmp.shift;
            begin(`compare${slot}bars`, JSON.stringify([pensKey, cmp.key, shift, tz]), start, until, async (barsRead, mine) => {
                let res: { pens?: Record<string, unknown> } | null = null;
                let failed: unknown = null;
                try {
                    res = await this.host.request('bars', { stream: barsRead.stream, loadId: this.loadId, seq: barsRead.seq,
                        start: start - shift, end: until - shift, tz, pens: payload }) as { pens?: Record<string, unknown> };
                } catch (e) {
                    failed = e;
                }
                if (!mine()) return;
                const read: Record<string, CompareBars> = {};
                for (const p of pens) {
                    const r = failed ? { error: { code: 'error', message: errorText(failed) } } : readSeries(res?.pens?.[p.id]);
                    read[p.id] = { ...(r.data ? { data: { ...shiftForward(r.data, shift), heldUntil: until } } : { error: r.error }), spec: p.spec, shift };
                }
                if (failed) this.host.toast(`The comparison (${cmp.label.toLowerCase()}) of the bars could not be loaded: ${errorText(failed)}`);
                this.host.update((s) => ({ compareBars: { ...s.compareBars, [cmp.key]: read } }));
            });
        });
        if (!reads.length) return;
        await Promise.all(reads);
        if (this.barsQueued && !Object.keys(this.barsReads).length && this.host.mounted()) {
            this.barsQueued = false;
            this.scheduleBars(false);
        }
    }

    // ----- history -----

    /** Whether a read is on its way. */
    reading(): boolean {
        return this.inFlight !== null;
    }

    /**
     * Reads the visible range's history when it is not loaded (or on its way), or with `force`;
     * else the comparisons, alarms and notes may still want their own read.
     */
    schedule(force: boolean): void {
        const { chart, pens, width, comparisons } = this.host.view();
        const key = JSON.stringify(pens.map((p) => [p.id, p.path, p.discrete]));
        const keyChanged = key !== this.queryKey;
        // A read on its way that covers the range counts as loaded (as aggregated, not knowing yet).
        const loadedNow = this.loadedNow ?? this.host.state().loaded;
        this.loadedNow = null;
        // A range ending in the future is read up to now, and counts as read until now has
        // moved on by a fiftieth of its span (half a minute to five minutes), not on every change.
        const now = Date.now();
        let end = chart.live ? now : Math.min(chart.end, now);
        // (Also while its first read is on its way.)
        const readTo = Math.max(loadedNow?.end ?? -Infinity, this.inFlight?.end ?? -Infinity);
        if (!chart.live && chart.end > now && readTo < now
            && now - readTo < Math.max(30_000, Math.min((chart.end - chart.start) / 50, 300_000))) {
            end = readTo;
        }
        const covered = !needsQuery(loadedNow, chart.start, end, width, chart.live)
            || (this.inFlight !== null && !needsQuery(this.inFlight, chart.start, end, width, chart.live));
        if (!force && !keyChanged && covered) {
            // History is there (or on its way); the comparison may still need its own read.
            // It is read again when the visible range leaves what it was read for (Back,
            // Reset, a pan), and as a live chart moves past its look-ahead.
            // (Past its cover by at most a minute: a comparison read without look-ahead, at
            // the configured range limit, is not left behind for long.)
            const slack = chart.live ? Math.min((chart.end - chart.start) / 50, 60_000) : 1;
            // (And when a zoom into an aggregated comparison wants finer data, as the chart's
            // own history does.) Each comparison by the same rules.
            comparisons.forEach((cmp, slot) => {
                const r = this.compareReads[slot];
                const cover = r?.cover ?? null;
                if (!r || this.compareKeyOf(key, cmp) !== r.readKey || !cover || chart.start < cover.start - 1
                    || end > cover.end + slack || compareTooCoarse(cover, chart.start, end, width)) this.queryCompareOne(cmp, slot);
            });
            this.dropCompareReads(comparisons.length);
            this.host.covered(end);
            return;
        }
        clearTimeout(this.queryTimer);
        this.queryTimer = setTimeout(() => this.query(key), force || keyChanged ? 0 : 200);
    }

    /** History of the visible range, then the comparison and alarms for it. */
    private async query(key: string): Promise<void> {
        const { chart, pens, width } = this.host.view();
        const gen = this.host.generation();
        this.queryKey = key;
        const now = Date.now();
        const start = chart.start;
        const end = chart.live ? now : Math.min(chart.end, now);
        const seq = this.nextSeq();
        // Data on screen stays only for the same pen on the same tag (a removed pen's id can be
        // given to a new pen for another tag).
        const keep = new Set(pens.filter((p) => this.dataPath[p.id] === p.path).map((p) => p.id));
        for (const id of Object.keys(this.liveSince)) if (!keep.has(id)) delete this.liveSince[id];
        for (const id of Object.keys(this.liveArchive)) if (!keep.has(id)) delete this.liveArchive[id];
        const data: Record<string, PenResult> = {};
        Object.entries(this.host.state().data).forEach(([k, v]) => { if (keep.has(k)) data[k] = v; });
        this.dataPath = Object.fromEntries(pens.map((p) => [p.id, p.path]));
        this.pendingAgg = false;
        this.received = new Set();
        if (!pens.length) {
            this.inFlight = null;
            this.host.update(() => ({ data, loaded: { start, end, asOf: now, aggregated: false, width } }));
            this.host.afterRead();
            this.queryCompare();
            return;
        }
        const plan = planFor(width, pens.length);
        const liveBreaks = this.liveBreaks;
        // Live values arrive after a read's end: the previous read's end separates them.
        // (the historian's own read boundary, not the range shown, which a pause extends).
        this.prevQueryEnd = this.lastReadEnd;
        this.queryLive = chart.live;
        this.queryEnd = end;
        this.inFlight = { start, end, aggregated: true, width, live: chart.live };
        this.host.update((s) => ({ data, loading: s.loading + 1 }));
        try {
            await this.host.request('history', {
                loadId: this.loadId, seq, start, end, rawLimit: plan.rawLimit, buckets: plan.buckets,
                pens: pens.map((p) => ({ key: p.id, path: p.path, discrete: p.discrete }))
            });
            if (!this.host.mounted() || seq !== this.querySeq || gen !== this.host.generation()) return;
            this.lastReadEnd = end;
            // A pen the gateway sent nothing for is an error, not an empty curve.
            const missing = pens.filter((p) => !this.received.has(p.id));
            this.host.update((s) => {
                const next = { ...s.data };
                missing.forEach((p) => { next[p.id] = { error: { code: 'timeout', message: 'No answer from the gateway.' } }; });
                // Live switched off while it ran: what is shown reaches the frozen end.
                const paused = liveBreaks !== this.liveBreaks;
                return { data: next, loaded: { start, end, asOf: now, aggregated: this.pendingAgg, width,
                    live: chart.live && !paused, coveredUntil: paused ? this.frozenEnd : undefined } };
            });
            this.queryCompare();
            this.host.afterRead();
        } catch (e) {
            if (this.host.mounted() && seq === this.querySeq) this.host.failed(`Could not load the data: ${errorText(e)}`);
        } finally {
            if (seq === this.querySeq) this.inFlight = null;
            if (this.host.mounted()) this.host.update((s) => ({ loading: Math.max(0, s.loading - 1) }));
        }
    }

    // ----- comparisons -----

    /** What a comparison was read for: the pens, the comparison, its shift and the zone. */
    private compareKeyOf(key: string, cmp: Comparison): string {
        return JSON.stringify([key, cmp.key, cmp.shift, this.host.view().tz]);
    }

    /** Every comparison's earlier history, each its own read (and stream on the gateway). */
    private queryCompare(): void {
        const list = this.host.view().comparisons;
        list.forEach((cmp, slot) => this.queryCompareOne(cmp, slot));
        this.dropCompareReads(list.length);
    }

    /** Forgets reads of comparison slots no longer used: their replies on the way are dropped. */
    private dropCompareReads(used: number) {
        for (const slot of Object.keys(this.compareReads).map(Number)) {
            if (slot >= used) delete this.compareReads[slot];
        }
        if (!used && Object.keys(this.host.state().compare).length) this.host.update(() => ({ compare: {} }));
    }

    /** Tag pens' history one comparison earlier. Its own read, so a live chart can extend it. */
    private async queryCompareOne(cmp: Comparison, slot: number): Promise<void> {
        const { chart, pens, width, maxRange } = this.host.view();
        const gen = this.host.generation();
        const now = Date.now();
        const shift = cmp.shift;
        // (A range that ends later than now, such as Today: the earlier period is read to its own
        // end, which has happened already, so the rest of yesterday's shift is there to compare.)
        const end = chart.live ? now : Math.min(chart.end, now + shift - 1000);
        // A live chart reads a little ahead, so the comparison need not be read every tick;
        // never past the longest range the configuration allows, and never past now in
        // the earlier period (history that does not exist yet would count as read).
        const ahead = chart.live ? Math.max(0, Math.min((chart.end - chart.start) / 10,
            maxRange - (end - chart.start) - 60_000, shift - (end - now) - 1000)) : 0;
        const [a, b] = [chart.start - shift, end + ahead - shift];
        const read: CompareRead = { key: cmp.key, readKey: this.compareKeyOf(this.queryKey, cmp), seq: -1, shift,
            cover: { start: chart.start, end: end + ahead, aggregated: false, width }, buffer: {}, errors: [] };
        this.compareReads[slot] = read;
        if (!pens.length) {
            if (this.host.state().compare[cmp.key]) this.host.update((st) => ({ compare: { ...st.compare, [cmp.key]: {} } }));
            return;
        }
        // (Each comparison reads the pens at the resolution one read of them would have.)
        const plan = planFor(width, pens.length);
        const seq = this.nextCompareSeq();
        read.seq = seq;
        const mine = () => this.host.mounted() && this.compareReads[slot] === read && gen === this.host.generation();
        try {
            await this.host.request('history', {
                stream: `compare${slot}`, loadId: this.loadId, seq, start: a, end: b, rawLimit: plan.rawLimit, buckets: plan.buckets,
                pens: pens.map((p) => ({ key: p.id, path: p.path, discrete: p.discrete }))
            });
            if (!mine()) return;
            // Aggregated (or cut short): a zoom in reads it again at the finer resolution.
            const cover = read.cover;
            cover.aggregated = Object.values(read.buffer).some((d) => d.mode === 'agg' || d.reduced || d.overrun);
            // Drawn and read only as far as it was read: no last value held past it.
            // (The rows stay as read, for readings and calculations; the line is cut there.)
            for (const [k, d] of Object.entries(read.buffer)) {
                read.buffer[k] = { ...d, heldUntil: Math.min(d.heldUntil ?? Infinity, cover.end) };
            }
            const buffer = read.buffer;
            const missing = pens.filter((p) => read.errors.includes(p.id) || !(p.id in buffer));
            this.host.update((st) => ({ compare: { ...st.compare, [cmp.key]: buffer } }));
            if (missing.length) {
                this.host.toast(`No comparison (${cmp.label.toLowerCase()}) for ${missing.map((p) => this.host.penName(p.id)).join(', ')}: `
                    + 'its earlier data could not be read.');
            }
            // A zoom while it was read, now that it turned out aggregated, wants finer data.
            const v2 = this.host.view();
            const again = v2.comparisons[slot];
            if (again && compareTooCoarse(cover, v2.chart.start, v2.chart.live ? Date.now() : Math.min(v2.chart.end, Date.now()), v2.width)) {
                this.queryCompareOne(again, slot);
            }
        } catch (e) {
            // The chart itself still shows; the comparison says why it is missing.
            if (mine()) {
                this.host.update((st) => ({ compare: { ...st.compare, [cmp.key]: {} } }));
                this.host.toast(`The comparison (${cmp.label.toLowerCase()}) could not be loaded: ${errorText(e)}`);
            }
        }
    }

    /**
     * History requests are numbered per load of the component: `loadId` names this load, `seq`
     * counts its requests from 1. Perspective keeps a page (and the component's gateway end,
     * which drops a request older than the newest of its stream) when the tab reloads: a new
     * load id tells it the numbers start again, whatever the browser's clock says.
     */
    private readonly loadId = newLoadId();
    private requests = 0;

    private nextSeq(): number {
        this.querySeq = ++this.requests;
        return this.querySeq;
    }

    /** Bar reads are numbered in the same count: each of their streams on the gateway keeps its newest. */
    private nextBarsSeq(): number {
        return ++this.requests;
    }

    private nextCompareSeq(): number {
        // (One count for both: a series names its read by its number alone.)
        this.compareSeq = ++this.requests;
        return this.compareSeq;
    }

    /**
     * One pen's history of a read, streamed by the gateway as it is read. `loadId`: the load of
     * the component it was read for, when the gateway says (one of an earlier load is dropped:
     * its numbers count from 1 too).
     */
    onSeries(seq: number, key: string, raw: unknown, loadId?: string): void {
        if (!this.host.mounted() || (loadId !== undefined && loadId !== this.loadId)) return;
        const cmp = Object.values(this.compareReads).find((x) => x.seq === seq);
        if (cmp) {
            const r = readSeries(raw);
            if (r.data) cmp.buffer[key] = shiftForward(r.data, cmp.shift);
            else if (r.error && r.error.code !== 'stale') cmp.errors.push(key);
            return;
        }
        if (seq !== this.querySeq) return;
        const r = readSeries(raw);
        if (r.error?.code === 'stale') return;
        this.received.add(key);
        // A reduced discrete lane is re-read when zoomed in, like aggregated data.
        if (r.data?.mode === 'agg' || r.data?.reduced) this.pendingAgg = true;
        const buffered = this.liveBuffer[key];
        delete this.liveBuffer[key];
        const readEnd = this.queryEnd;
        const liveFrom = this.prevQueryEnd;
        this.host.update((s) => {
            let result = r;
            const keepFrom = s.chart.start - (s.chart.end - s.chart.start) * 0.05;
            // A read made while live keeps the live tail even if live was switched off since;
            // and any read that says what the historian holds keeps the live values beyond it
            // (a paused chart zoomed in before the historian caught up).
            if (r.data && (s.chart.live || this.queryLive || r.data.storedUntil !== undefined)) {
                // Live values already on screen beyond what this read covered stay: only values
                // that came in live, and (on a fixed range) only up to its end.
                const since = this.liveSince[key];
                const liveRead = s.chart.live || this.queryLive;
                // Live values the historian has not stored yet are also kept aside, so a read of
                // another range (a zoom while paused) does not lose the only copy of them.
                const cur = s.data[key]?.data;
                const kept = this.liveArchive[key];
                const source = kept ? (cur ? mergePoints(cur, kept) : kept) : cur;
                let d = since === undefined ? r.data
                    : withLiveTail(r.data, source, readEnd, liveFrom, { from: since, to: liveRead ? Infinity : readEnd });
                if (since !== undefined && source) {
                    const unstored = sliceData(source, Math.max(since, (r.data.storedUntil ?? -Infinity) + 1), Infinity, false);
                    const n = unstored.t.length;
                    this.liveArchive[key] = n ? (n > 20_000 ? sliceData(unstored, unstored.t[n - 20_000], Infinity, false) : unstored)
                        : undefined;
                }
                // Values that came in while the read ran follow the same rule: after an
                // aggregated read, those before its end are inside its slices already.
                // The same rule as values already on screen (a bad one and what follows it
                // stay; good ones inside an aggregated read's slices do not).
                if (buffered?.length) {
                    let buf = emptyData();
                    for (const b of buffered) buf = appendLive(buf, b, -Infinity);
                    // (All of them came in live, for this read: no earlier read is a cutoff.)
                    d = appendLive(withLiveTail(d, buf, readEnd, -Infinity), emptyData(), keepFrom);
                }
                result = { data: d };
            } else if (!r.data && buffered && (s.chart.live || this.queryLive)) {
                // History refused, live values allowed: show those with the error.
                let d = emptyData();
                for (const b of buffered) d = appendLive(d, b, keepFrom);
                result = { ...r, data: d };
            }
            return { data: { ...s.data, [key]: result } };
        });
    }

    // ----- live -----

    /**
     * A live message came (numbered `n` by the gateway). A number skipped (a message lost on the
     * way, or the gateway's end of the chart started anew), or a message after a long silence (a
     * connection lost, the computer asleep), means values may be missing that no later message
     * brings: the history of the range is read again, live values on screen after it stay.
     */
    private heard(n: number | undefined): void {
        const now = Date.now();
        const skipped = n !== undefined && this.liveN !== null && n !== this.liveN + 1;
        const late = this.liveLate || now - this.liveAt > LIVE_LATE_MS;
        if (n !== undefined) this.liveN = n;
        this.liveAt = now;
        this.liveLate = false;
        if ((skipped || late) && this.liveExpect && this.host.state().chart.live) this.schedule(true);
    }

    /** While pens are subscribed, checks every few seconds that live messages still come. */
    private watchLive(on: boolean): void {
        if (!on) {
            clearInterval(this.liveWatch);
            this.liveWatch = undefined;
            return;
        }
        if (this.liveWatch !== undefined) return;
        this.liveWatch = setInterval(() => {
            const now = Date.now();
            if (!this.host.mounted() || !this.liveExpect || now - this.liveAt <= LIVE_LATE_MS) return;
            this.liveLate = true;
            // (The gateway's end may have lost the subscription: made again, at most every
            // LIVE_LATE_MS; the first message after it reads the history again.)
            if (now - this.resubscribedAt > LIVE_LATE_MS) {
                this.resubscribedAt = now;
                this.syncLive(true);
            }
        }, 5000);
    }

    /**
     * A batch of live values from the gateway; `n`: its number (see heard); `loadId`: the load of
     * the component it was subscribed by (a batch of an earlier load is dropped).
     */
    onLive(series: Record<string, unknown>, gen: number, refusedKeys: string[], failedKeys: string[] = [], n?: number,
        loadId?: string): void {
        if (!this.host.mounted() || (loadId !== undefined && loadId !== this.loadId)) return;
        this.heard(n);
        if (!this.host.state().chart.live) return;
        // Each pen's values when the batch is for the tag it is subscribed to now (see liveSubs).
        const mine = (key: string) => {
            const sub = this.liveSubs[key];
            return !!sub && gen >= sub.since;
        };
        const refused = refusedKeys.filter(mine);
        const failed = failedKeys.filter(mine);
        // Tags whose subscription failed (a tag provider down, say): say so, and subscribe
        // again a little later.
        if (failed.length) this.liveFailed(failed);
        const view = this.host.view();
        const chart = view.chart;
        const keepFrom = chart.start - (chart.end - chart.start) * 0.05;
        const incoming: Record<string, PenData> = {};
        for (const [key, raw] of Object.entries(series)) {
            if (!mine(key)) continue;
            const r = readSeries(raw);
            if (r.data) incoming[key] = r.data;
        }
        // A long live window folds new values into slices of about a pixel once a pen holds
        // more than it can draw raw, so the points on screen stay bounded.
        const pens = view.pens;
        const fold = { sliceMs: Math.max(1, (chart.end - chart.start) / Math.max(1, view.width)),
            rawBudget: planFor(view.width, Math.max(1, pens.length)).rawLimit };
        const discrete = new Set(pens.filter((p) => p.discrete).map((p) => p.id));
        this.host.update((s) => {
            const data = { ...s.data };
            // (The newest time a pen dropped points from at its retention bound, see appendLive.)
            let bounded = -Infinity;
            for (const [key, d] of Object.entries(incoming)) {
                const cur = data[key]?.data;
                if (!cur) {
                    if (data[key]?.error && this.received.has(key)) {
                        // History was refused (its historian is not allowed here, say) but
                        // the tag's live values are: draw those, the error stays shown.
                        data[key] = { ...data[key], data: appendLive(emptyData(), d, keepFrom) };
                        continue;
                    }
                    // History not here yet: keep the values for when it comes (the last few
                    // hundred batches: a pen whose history never comes does not grow forever).
                    if (this.liveSince[key] === undefined && d.t.length) this.liveSince[key] = d.t[0];
                    const held = (this.liveBuffer[key] ||= []);
                    held.push(d);
                    if (held.length > 500) held.splice(0, held.length - 500);
                    continue;
                }
                // A history error (refused, say) stays shown while live values draw; a failed
                // subscription's notice goes once values come again.
                if (data[key]?.error?.code === 'liveFailed') {
                    data[key] = { ...data[key], error: undefined };
                    this.liveRetries = 0;
                }
                if (this.liveSince[key] === undefined && d.t.length) this.liveSince[key] = d.t[0];
                const next = appendLive(cur, d, keepFrom, discrete.has(key) ? undefined : fold);
                if (next.t.length >= LIVE_MAX_POINTS && next.t[0] > keepFrom) bounded = Math.max(bounded, next.t[0]);
                data[key] = { ...data[key], data: next };
            }
            for (const key of refused) {
                data[key] = { ...data[key], error: { code: 'forbidden', message: 'Live values stopped: this tag is no longer allowed here.' } };
            }
            // A pen that started folding live values is no longer raw: zooming in reads again.
            const folded = Object.keys(incoming).some((k) => data[k]?.data?.mode === 'agg' && s.data[k]?.data?.mode !== 'agg');
            let loaded = s.loaded;
            if (loaded && folded && !loaded.aggregated) loaded = { ...loaded, aggregated: true };
            // Points before keepFrom are dropped: what is loaded starts there now, so panning
            // back into them reads history again.
            // (Also the points a pen dropped at its retention bound: that time is read again.)
            const dropped = Math.max(keepFrom, bounded);
            if (loaded && dropped > (loaded.droppedBefore ?? loaded.start)) loaded = { ...loaded, droppedBefore: dropped };
            return { data, loaded };
        });
    }

    /**
     * Subscribes the live values the chart needs now (none when it is not live). A new set of pens
     * is a new generation; a new interval alone (a zoom) is sent with the same one, as nothing
     * subscribed changes. `again`: sent again as a new generation (a failed subscription is retried).
     */
    syncLive(again = false): void {
        const { chart, pens: needed, width } = this.host.view();
        const pens = chart.live ? needed : [];
        const interval = Math.round(Math.max(250, Math.min(2000, (chart.end - chart.start) / Math.max(200, width))));
        const pensKey = JSON.stringify([this.resets, pens.map((p) => [p.id, p.path])]);
        const newSet = again || pensKey !== this.livePens;
        if (!newSet && interval === this.liveInterval) return;
        this.livePens = pensKey;
        this.liveInterval = interval;
        // Values held for a pending read stay when only live is switched off (that read still
        // uses them); a different chart or pen set drops them.
        const bufferKey = JSON.stringify([this.resets, needed.map((p) => [p.id, p.path])]);
        if (bufferKey !== this.liveBufferKey) {
            this.liveBuffer = {};
            this.liveBufferKey = bufferKey;
        }
        if (newSet) {
            this.liveGen = this.nextLiveGen();
            const subs: Record<string, { path: string; since: number }> = {};
            for (const p of pens) {
                const was = this.liveSubs[p.id];
                subs[p.id] = was && was.path === p.path ? was : { path: p.path, since: this.liveGen };
            }
            this.liveSubs = subs;
        }
        // Messages are expected from now on while pens are subscribed (the first within a heartbeat).
        if (pens.length && !this.liveExpect) {
            this.liveAt = Date.now();
            this.liveLate = false;
        }
        this.liveExpect = pens.length > 0;
        this.watchLive(this.liveExpect);
        const gen = this.liveGen;
        this.host.request('live', { loadId: this.loadId, gen, pens: pens.map((p) => ({ key: p.id, path: p.path })), interval })
            .catch((e) => {
                if (gen !== this.liveGen) return;
                // A refusal (too many pens, no configuration) says why and is not retried;
                // a lost connection or a gateway error is.
                const code = codeOf(e);
                if (['error', 'offline', 'timeout', 'busy'].includes(code)) this.liveFailed(pens.map((p) => p.id));
                else this.host.toast(`Live values are off: ${errorText(e)}`);
            });
    }

    /** Live values for these pens could not be subscribed: shown on the pens, tried again (10 s, then up to a minute). */
    private liveFailed(keys: string[]) {
        if (!this.host.mounted()) return;
        this.host.update((s) => {
            const data = { ...s.data };
            for (const key of keys) {
                if (!data[key]?.error) {
                    data[key] = { ...data[key], error: { code: 'liveFailed', message: 'Live values could not be subscribed: trying again.' } };
                }
            }
            return { data };
        });
        if (this.liveRetry) return;
        const wait = Math.min(60_000, 10_000 * 2 ** Math.min(this.liveRetries, 3));
        this.liveRetries++;
        this.liveRetry = setTimeout(() => {
            this.liveRetry = null;
            if (!this.host.mounted()) return;
            this.syncLive(true);
        }, wait);
    }

    /** Live subscriptions are counted per load as well (see loadId): never by the clock. */
    private nextLiveGen(): number {
        return this.liveGen + 1;
    }
}
