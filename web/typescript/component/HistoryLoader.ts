/**
 * Loads a chart's data from the gateway: history of the visible range per tag pen, each
 * comparison's earlier history, and live values appended as they come (bars per period are
 * BarsLoader's). It
 * decides when to read again, keeps replies in order (a superseded reply is dropped), and keeps
 * live values that the historian has not stored yet. The chart gives it a request function and
 * what it shows (its view); the loader writes the data into the chart's state through `update`.
 * No React and no browser APIs beyond timers, so its races are tested on their own.
 */
import { compareTooCoarse, Loaded, needsQuery, planFor } from '../chart/aggregation';
import { Comparison, shiftForward } from '../chart/compare';
import { appendLive, emptyData, LIVE_MAX_POINTS, mergePoints, PenData, PenResult, readSeries, sliceData, withLiveTail } from '../chart/series';
import { CompareHistory } from '../chart/penData';
import { codeOf, errorText } from './errors';
import { LoadCount } from './LoadCount';

/** A tag pen whose history is read. */
export interface LoaderPen {
    id: string;
    path: string;
    discrete: boolean;
}

/** What the chart shows now, as the loader reads it. */
export interface LoaderView {
    chart: { start: number; end: number; live: boolean };
    /**
     * Tag pens whose history (and each comparison's) is read: the visible ones and the inputs of
     * visible calculated pens, except those drawn as bars per period (penReads).
     */
    pens: LoaderPen[];
    /** The plot's width in pixels. */
    width: number;
    comparisons: Comparison[];
    /** The configuration's longest range (Infinity: no limit). */
    maxRange: number;
    tz: string;
}

/** The part of the chart's state the loader writes. */
export interface LoaderState {
    chart: { start: number; end: number; live: boolean };
    data: Record<string, PenResult>;
    /** Tag pens' earlier data per comparison (by its key), with the shift it was read for. */
    compare: Record<string, CompareHistory>;
    loading: number;
    loaded: Loaded | null;
}

export interface LoaderHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    view(): LoaderView;
    /** The chart's state as it is now. */
    state(): LoaderState;
    /**
     * Changes the chart's state from its latest value (every update before it applied); null: no
     * change. `fn` has no effects of its own (it may be called more than once); `done` runs once,
     * after the change applied.
     */
    update(fn: (s: LoaderState) => Partial<LoaderState> | null, done?: () => void): void;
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

/**
 * Longest time without a live message (the gateway sends one at least every 5 seconds while
 * anything is subscribed) before live values may have been lost: the connection dropped, the
 * computer slept.
 */
export const LIVE_LATE_MS = 20_000;

/**
 * How long after the gateway skipped live values (more came between two batches than it buffers)
 * the history of the range is read again for them: time for the historian to store them.
 */
export const LIVE_SKIPPED_READ_MS = 5_000;

/**
 * What a pen's series says when its read did not come through this time (the gateway busy, the
 * historian or the gateway not answering in time): the pen is read again, with the backoff of a
 * failed read, and the rest of the read counts as loaded.
 */
const TRANSIENT = ['busy', 'timeout'];

/** The wait before a read that did not come through is made again: 10 s, then twice as long each time, up to a minute. */
const backoff = (failures: number) => Math.min(60_000, 10_000 * 2 ** Math.min(failures, 3));

/** The gateway's answer to a live subscription (perspective/LiveRequests). */
interface LiveAnswer {
    gen?: number;
    /** False: an older load's, not made. */
    applied?: boolean;
    subscribed?: number;
    /** The keys of the pens it did not subscribe. */
    refused?: unknown[];
}

/** The range a comparison's read covers, as the chart shows it, what for and how it was read. */
interface CompareCover {
    /** What it was read for (see compareKeyOf). */
    readKey: string;
    start: number;
    end: number;
    aggregated: boolean;
    width: number;
    /** The read's plan, which a read again of some pens keeps. */
    rawLimit: number;
    buckets: number;
}

/** One comparison's read of the earlier history. */
interface CompareRead {
    /** The comparison's key. */
    key: string;
    seq: number;
    shift: number;
    cover: CompareCover;
    /** A read again of some pens: the others' earlier data stays as it came. */
    only: boolean;
    buffer: Record<string, PenData>;
    /** Pens refused (not a passing failure): not read again. */
    errors: string[];
    /** Pens that did not come through this time (see TRANSIENT). */
    transient: Set<string>;
}

/**
 * A comparison's place on the chart: its read on its way kept apart from what the last read that
 * answered covers, so a read that fails covers nothing it did not bring.
 */
interface CompareSlot {
    reading: CompareRead | null;
    cover: CompareCover | null;
    /** Pens of that cover that did not come through: read again alone after the backoff. */
    owed: string[];
    retry: ReturnType<typeof setTimeout> | null;
    /** Reads in a row with pens that did not come through, for the backoff. */
    failures: number;
}

export class HistoryLoader {
    constructor(private host: LoaderHost, private count = new LoadCount()) {}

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
    /**
     * Pens whose history with data was handed to the chart (an update queued) and not taken away
     * since: a live batch for one of these, or for a pen of `received`, is drawn by its update, as
     * the history's update comes before it; any other is held in liveBuffer at once, for its
     * history (see onLive). The loader alone decides this, never an update, so two updates applied
     * together cannot leave a batch between them.
     */
    private drawn = new Set<string>();
    /** The newest comparison request number given out. */
    private compareSeq = -1;
    /** Each comparison's read and cover, by its place on the chart. */
    private compareSlots: Record<number, CompareSlot> = {};
    /** Live values that arrived before a pen's history, applied when it comes (see drawn). */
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
    /**
     * The last history read, when it failed: a live chart asking for the same again (only moved
     * on by the clock) waits before it reads (10 s, then up to a minute, as live values do); a
     * read that comes through starts the count again.
     */
    private failure: { span: number; at: number; wait: number } | null = null;
    private failures = 0;
    /** Pens of the current read whose series did not come through this time (TRANSIENT, or none came). */
    private transient = new Set<string>();
    /** The read again of pens that did not come through (see TRANSIENT), after the backoff. */
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    /** A loaded range set in this update, before the state update lands. */
    private loadedNow: Loaded | null = null;
    /** Where the chart stood when live was last switched off. */
    private frozenEnd = -Infinity;
    /** Counts chart changes (reset), part of the live subscription's key. */
    private resets = 0;
    /**
     * Per pen, the live values the gateway skipped (a `truncated` batch): after its last value
     * (`from`) and before the first value of a later batch (`to`, null until one came); `seq`, the
     * history read that is to bring them back (see skippedRead).
     */
    private skipped: Record<string, { from: number; to: number | null; seq?: number }> = {};
    /** The one read for skipped values on its way (coalesced: one for any number of truncated batches). */
    private skippedTimer: ReturnType<typeof setTimeout> | null = null;
    private skippedAsked = false;
    /** The start of the current history read. */
    private queryStart = 0;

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
        this.dropCompareSlots(0);
        this.liveBuffer = {};
        this.received = new Set();
        this.drawn = new Set();
        this.liveSubs = {};
        this.failure = null;
        this.failures = 0;
        this.clearRetry();
        this.skipped = {};
        this.skippedAsked = false;
        if (this.skippedTimer) clearTimeout(this.skippedTimer);
        this.skippedTimer = null;
    }

    /** The component goes away: timers stop, and the live subscription ends. */
    dispose(): void {
        clearTimeout(this.queryTimer);
        this.clearRetry();
        this.dropCompareSlots(0);
        if (this.skippedTimer) clearTimeout(this.skippedTimer);
        this.skippedTimer = null;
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

    // ----- history -----

    private clearRetry(): void {
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = null;
    }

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
        // A live chart whose read of the same failed a moment ago waits (see failure); a forced read,
        // other pens or another span read at once.
        const f = this.failure;
        if (!force && !keyChanged && chart.live && f && Math.abs(chart.end - chart.start - f.span) <= 1000 && now < f.at + f.wait) return;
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
                const readKey = this.compareKeyOf(key, cmp);
                const fits = (c: CompareCover | null | undefined) => !!c && c.readKey === readKey && chart.start >= c.start - 1
                    && end <= c.end + slack && !compareTooCoarse(c, chart.start, end, width);
                const s = this.compareSlots[slot];
                // A read on its way for the range: nothing more. Another range: read anew.
                if (s?.reading) {
                    if (!fits(s.reading.cover)) this.queryCompareOne(cmp, slot);
                } else if (s && fits(s.cover)) {
                    // Pens that did not come through are read again alone, once their wait is over.
                    if (s.owed.length && !s.retry) this.queryCompareOne(cmp, slot, s.owed);
                } else {
                    this.queryCompareOne(cmp, slot);
                }
            });
            this.dropCompareSlots(comparisons.length);
            this.host.covered(end);
            return;
        }
        clearTimeout(this.queryTimer);
        this.queryTimer = setTimeout(() => this.query(key), force || keyChanged ? 0 : 200);
    }

    /**
     * The read again owed for pens that did not come through (`ids`) of a read: of those pens
     * alone while that read still applies (the same chart, pens, range, width and plan, and no
     * other read on its way: the other pens' history and their live values stay as they are),
     * else the whole range again.
     */
    private retry(ids: string[], read: { gen: number; key: string; start: number; end: number; span: number; live: boolean;
        liveBreaks: number; width: number; rawLimit: number; buckets: number }): void {
        if (!this.host.mounted() || read.gen !== this.host.generation()) return;
        const { chart, pens, width } = this.host.view();
        const key = JSON.stringify(pens.map((p) => [p.id, p.path, p.discrete]));
        const now = Date.now();
        const plan = planFor(width, pens.length);
        // (Live: the same span, moved on by the clock, its other pens kept up to now by their live values.)
        const range = chart.live ? Math.abs(chart.end - chart.start - read.span) <= 1000 && read.liveBreaks === this.liveBreaks
            : chart.start === read.start && Math.min(chart.end, now) === read.end;
        const applies = key === read.key && key === this.queryKey && chart.live === read.live && range && this.inFlight === null
            && !this.skippedAsked && width === read.width && plan.rawLimit === read.rawLimit && plan.buckets === read.buckets
            && this.host.state().loaded !== null;
        const owed = new Set(ids.filter((id) => pens.some((p) => p.id === id)));
        if (applies && owed.size) this.query(key, owed);
        else this.schedule(true);
    }

    /**
     * History of the visible range, then the comparison and alarms for it. `only`: a read again of
     * these pens alone (see retry), the others' history kept as it is; no comparison, alarm or
     * notes read follows it.
     */
    private async query(key: string, only?: Set<string>): Promise<void> {
        const { chart, pens: all, width } = this.host.view();
        const pens = only ? all.filter((p) => only.has(p.id)) : all;
        const gen = this.host.generation();
        this.queryKey = key;
        const now = Date.now();
        const start = chart.start;
        const end = chart.live ? now : Math.min(chart.end, now);
        const seq = this.nextSeq();
        // Data on screen stays only for the same pen on the same tag (a removed pen's id can be
        // given to a new pen for another tag).
        const keep = new Set(all.filter((p) => this.dataPath[p.id] === p.path).map((p) => p.id));
        for (const id of Object.keys(this.liveSince)) if (!keep.has(id)) delete this.liveSince[id];
        for (const id of Object.keys(this.liveArchive)) if (!keep.has(id)) delete this.liveArchive[id];
        for (const id of [...this.drawn]) if (!keep.has(id)) this.drawn.delete(id);
        const data: Record<string, PenResult> = {};
        Object.entries(this.host.state().data).forEach(([k, v]) => { if (keep.has(k)) data[k] = v; });
        this.dataPath = Object.fromEntries(all.map((p) => [p.id, p.path]));
        // (A read of some pens: the others' history stays as it came, aggregated or not.)
        this.pendingAgg = only ? !!this.host.state().loaded?.aggregated : false;
        this.received = only ? new Set([...this.received].filter((k) => !only.has(k))) : new Set();
        this.transient = only ? new Set([...this.transient].filter((k) => !only.has(k))) : new Set();
        // (This read is the read again of pens that did not come through, if one was owed.)
        this.clearRetry();
        if (!pens.length) {
            this.inFlight = null;
            this.host.update(() => ({ data, loaded: { start, end, asOf: now, aggregated: false, width } }));
            this.host.afterRead();
            this.queryCompare();
            return;
        }
        // (The plan of the whole read: a read again of some pens reads them as that read did.)
        const plan = planFor(width, all.length);
        const liveBreaks = this.liveBreaks;
        // Live values arrive after a read's end: the previous read's end separates them.
        // (the historian's own read boundary, not the range shown, which a pause extends).
        this.prevQueryEnd = this.lastReadEnd;
        this.queryLive = chart.live;
        this.queryStart = start;
        this.queryEnd = end;
        // (The read asked for skipped live values, or any read after it: the gaps known now are its to bring back.)
        if (this.skippedAsked && !only) {
            this.skippedAsked = false;
            for (const g of Object.values(this.skipped)) if (g.seq === undefined) g.seq = seq;
        }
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
            // Pens that did not come through this time (busy, no answer in time) are not loaded:
            // read again after the backoff of a failed read, live or not; the others are.
            const again = pens.filter((p) => this.transient.has(p.id) || !this.received.has(p.id));
            if (again.length) {
                const wait = backoff(this.failures);
                this.failure = { span: end - start, at: Date.now(), wait };
                this.failures++;
                const read = { gen, key, start, end, span: chart.end - chart.start, live: chart.live, liveBreaks, width, rawLimit: plan.rawLimit, buckets: plan.buckets };
                this.retryTimer = setTimeout(() => {
                    this.retryTimer = null;
                    this.retry(again.map((p) => p.id), read);
                }, wait);
            } else {
                this.failure = null;
                this.failures = 0;
            }
            this.host.update((s) => {
                const next = { ...s.data };
                missing.forEach((p) => { next[p.id] = { error: { code: 'timeout', message: 'No answer from the gateway.' } }; });
                // Live switched off while it ran: what is shown reaches the frozen end.
                const paused = liveBreaks !== this.liveBreaks;
                // (A read of some pens: the points the others dropped while live stay dropped.)
                const dropped = only && s.loaded?.droppedBefore !== undefined && s.loaded.droppedBefore > start ? s.loaded.droppedBefore : undefined;
                return { data: next, loaded: { start, end, asOf: now, aggregated: this.pendingAgg, width,
                    live: chart.live && !paused, coveredUntil: paused ? this.frozenEnd : undefined,
                    ...(dropped !== undefined ? { droppedBefore: dropped } : {}) } };
            });
            this.skippedRead(seq);
            if (only) return;
            this.queryCompare();
            this.host.afterRead();
        } catch (e) {
            if (this.host.mounted() && seq === this.querySeq) {
                this.failure = { span: end - start, at: Date.now(), wait: backoff(this.failures) };
                this.failures++;
                this.host.failed(`Could not load the data: ${errorText(e)}`);
            }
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
        this.dropCompareSlots(list.length);
    }

    /** Forgets comparison slots no longer used: their replies on the way are dropped, their reads again owed too. */
    private dropCompareSlots(used: number) {
        for (const [slot, s] of Object.entries(this.compareSlots)) {
            if (Number(slot) < used) continue;
            if (s.retry) clearTimeout(s.retry);
            delete this.compareSlots[Number(slot)];
        }
        if (!used && Object.keys(this.host.state().compare).length) this.host.update(() => ({ compare: {} }));
    }

    /**
     * Tag pens' history one comparison earlier. Its own read, so a live chart can extend it. `only`:
     * a read again of these pens alone over what the slot covers (see CompareSlot.owed).
     */
    private async queryCompareOne(cmp: Comparison, slot: number, only?: string[]): Promise<void> {
        const { chart, pens: all, width, maxRange } = this.host.view();
        const gen = this.host.generation();
        const s = (this.compareSlots[slot] ||= { reading: null, cover: null, owed: [], retry: null, failures: 0 });
        // (This read is the read again owed, if one was.)
        if (s.retry) clearTimeout(s.retry);
        s.retry = null;
        const shift = cmp.shift;
        const again = only && s.cover ? s.cover : null;
        const pens = again ? all.filter((p) => only!.includes(p.id)) : all;
        let cover: CompareCover;
        if (again) {
            cover = again;
        } else {
            const now = Date.now();
            // (A range that ends later than now, such as Today: the earlier period is read to its own
            // end, which has happened already, so the rest of yesterday's shift is there to compare.)
            const end = chart.live ? now : Math.min(chart.end, now + shift - 1000);
            // A live chart reads a little ahead, so the comparison need not be read every tick;
            // never past the longest range the configuration allows, and never past now in
            // the earlier period (history that does not exist yet would count as read).
            const ahead = chart.live ? Math.max(0, Math.min((chart.end - chart.start) / 10,
                maxRange - (end - chart.start) - 60_000, shift - (end - now) - 1000)) : 0;
            // (Each comparison reads the pens at the resolution one read of them would have.)
            const plan = planFor(width, all.length);
            cover = { readKey: this.compareKeyOf(this.queryKey, cmp), start: chart.start, end: end + ahead, aggregated: false, width,
                rawLimit: plan.rawLimit, buckets: plan.buckets };
        }
        const read: CompareRead = { key: cmp.key, seq: -1, shift, cover, only: !!again, buffer: {}, errors: [], transient: new Set() };
        if (!pens.length) {
            s.reading = null;
            s.cover = cover;
            s.owed = [];
            if (!again && this.host.state().compare[cmp.key]) this.host.update((st) => ({ compare: { ...st.compare, [cmp.key]: { shift, pens: {} } } }));
            return;
        }
        s.reading = read;
        const seq = this.nextCompareSeq();
        read.seq = seq;
        const mine = () => this.host.mounted() && this.compareSlots[slot] === s && s.reading === read && gen === this.host.generation();
        try {
            await this.host.request('history', {
                stream: `compare${slot}`, loadId: this.loadId, seq, start: cover.start - shift, end: cover.end - shift,
                rawLimit: cover.rawLimit, buckets: cover.buckets, pens: pens.map((p) => ({ key: p.id, path: p.path, discrete: p.discrete }))
            });
            if (!mine()) return;
            s.reading = null;
            // Drawn and read only as far as it was read: no last value held past it.
            // (The rows stay as read, for readings and calculations; the line is cut there.)
            const buffer: Record<string, PenData> = {};
            for (const [k, d] of Object.entries(read.buffer)) buffer[k] = { ...d, heldUntil: Math.min(d.heldUntil ?? Infinity, cover.end) };
            // Aggregated (or cut short): a zoom in reads it again at the finer resolution.
            const aggregated = Object.values(buffer).some((d) => d.mode === 'agg' || d.reduced || d.overrun);
            // Pens that did not come through this time (busy, no answer in time, nothing sent) are
            // not covered: read again after the backoff; a pen refused is said once.
            const owed = pens.filter((p) => read.transient.has(p.id) || (!(p.id in buffer) && !read.errors.includes(p.id)));
            const refused = pens.filter((p) => read.errors.includes(p.id) && !owed.includes(p));
            this.answered(s, slot, gen, { ...cover, aggregated: cover.aggregated || aggregated }, owed.map((p) => p.id));
            this.host.update((st) => {
                const was = st.compare[cmp.key];
                const kept = again && was && was.shift === shift ? { ...was.pens, ...buffer } : buffer;
                return { compare: { ...st.compare, [cmp.key]: { shift, pens: kept } } };
            });
            const names = (list: typeof pens) => list.map((p) => this.host.penName(p.id)).join(', ');
            if (refused.length) {
                this.host.toast(`No comparison (${cmp.label.toLowerCase()}) for ${names(refused)}: its earlier data could not be read.`);
            }
            if (owed.length && s.failures === 1) {
                this.host.toast(`No comparison (${cmp.label.toLowerCase()}) for ${names(owed)} yet: its earlier data could not be read `
                    + 'this time. Trying again.');
            }
            // A zoom while it was read, now that it turned out aggregated, wants finer data.
            const v2 = this.host.view();
            const next = v2.comparisons[slot];
            if (next && compareTooCoarse(s.cover, v2.chart.start, v2.chart.live ? Date.now() : Math.min(v2.chart.end, Date.now()), v2.width)) {
                this.queryCompareOne(next, slot);
            }
        } catch (e) {
            // The chart itself still shows; the comparison says why it is missing.
            if (!mine()) return;
            s.reading = null;
            // (A passing failure is read again after the backoff; a refusal is not.)
            const passing = TRANSIENT.includes(codeOf(e));
            this.answered(s, slot, gen, cover, passing ? pens.map((p) => p.id) : []);
            if (!again) this.host.update((st) => ({ compare: { ...st.compare, [cmp.key]: { shift, pens: {} } } }));
            if (!passing || s.failures === 1) {
                this.host.toast(`The comparison (${cmp.label.toLowerCase()}) could not be loaded: ${errorText(e)}${passing ? ' Trying again.' : ''}`);
            }
        }
    }

    /**
     * A comparison's read answered: what it covers, and its pens that did not come through, read
     * again after the backoff of a failed history read (10 s, then up to a minute).
     */
    private answered(s: CompareSlot, slot: number, gen: number, cover: CompareCover, owed: string[]): void {
        s.cover = cover;
        s.owed = owed;
        if (!owed.length) {
            s.failures = 0;
            return;
        }
        const wait = backoff(s.failures);
        s.failures++;
        s.retry = setTimeout(() => {
            s.retry = null;
            // (Through schedule: the comparison read again alone while its cover still fits the chart, else anew.)
            if (this.host.mounted() && this.compareSlots[slot] === s && gen === this.host.generation()) this.schedule(false);
        }, wait);
    }

    /** History requests are numbered per load of the component (see LoadCount), as bar reads are. */
    private get loadId(): string {
        return this.count.loadId;
    }

    private nextSeq(): number {
        this.querySeq = this.count.next();
        return this.querySeq;
    }

    private nextCompareSeq(): number {
        // (One count for both: a series names its read by its number alone.)
        this.compareSeq = this.count.next();
        return this.compareSeq;
    }

    /**
     * One pen's history of a read, streamed by the gateway as it is read. `loadId`: the load of
     * the component it was read for, when the gateway says (one of an earlier load is dropped:
     * its numbers count from 1 too).
     */
    onSeries(seq: number, key: string, raw: unknown, loadId?: string): void {
        if (!this.host.mounted() || (loadId !== undefined && loadId !== this.loadId)) return;
        const cmp = Object.values(this.compareSlots).find((x) => x.reading?.seq === seq)?.reading;
        if (cmp) {
            const r = readSeries(raw);
            if (r.data) cmp.buffer[key] = shiftForward(r.data, cmp.shift);
            else if (r.error && TRANSIENT.includes(r.error.code ?? '')) cmp.transient.add(key);
            else if (r.error && r.error.code !== 'stale') cmp.errors.push(key);
            return;
        }
        if (seq !== this.querySeq) return;
        const r = readSeries(raw);
        if (r.error?.code === 'stale') return;
        this.received.add(key);
        if (r.error && TRANSIENT.includes(r.error.code ?? '')) this.transient.add(key);
        else this.transient.delete(key);
        if (r.data) this.drawn.add(key);
        // A reduced discrete lane is re-read when zoomed in, like aggregated data.
        if (r.data?.mode === 'agg' || r.data?.reduced) this.pendingAgg = true;
        const buffered = this.liveBuffer[key];
        delete this.liveBuffer[key];
        const readEnd = this.queryEnd;
        const readStart = this.queryStart;
        const liveFrom = this.prevQueryEnd;
        const gap = this.skipped[key];
        // (Decided here, not in the update: the gap is brought back or not by this read's history.)
        if (gap && r.data && this.holdsGap(r.data, gap, readStart, readEnd)) delete this.skipped[key];
        // (What the update finds of the live values the historian does not hold yet, kept aside
        // once it applied: the update itself changes nothing here.)
        let archive: { data: PenData | undefined } | null = null;
        this.host.update((s) => {
            archive = null;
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
                    archive = { data: n ? (n > 20_000 ? sliceData(unstored, unstored.t[n - 20_000], Infinity, false) : unstored)
                        : undefined };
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
                // Live values the gateway skipped are back once this read holds their whole time.
                if (d.overrun && gap && this.holdsGap(r.data, gap, readStart, readEnd)) {
                    d = { ...d };
                    delete d.overrun;
                }
                result = { data: d };
            } else if (!r.data && buffered && (s.chart.live || this.queryLive)) {
                // History refused, live values allowed: show those with the error.
                let d = emptyData();
                for (const b of buffered) d = appendLive(d, b, keepFrom);
                result = { ...r, data: d };
            }
            return { data: { ...s.data, [key]: result } };
        }, () => {
            if (archive) this.liveArchive[key] = archive.data;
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

    /**
     * The values the gateway skipped in a batch (`truncated`: more came than it buffers between two
     * batches) are read again with the history of the range, once, LIVE_SKIPPED_READ_MS later (as
     * many truncated batches as come meanwhile, one read). Their time runs from the batch's last
     * value to the first value of a later one.
     */
    private noteSkipped(incoming: Record<string, PenData>): void {
        let cut = false;
        for (const [key, d] of Object.entries(incoming)) {
            const g = this.skipped[key];
            if (g && g.to === null && d.t.length) g.to = d.t[0];
            if (!d.truncated || !d.t.length) continue;
            cut = true;
            this.skipped[key] = { from: Math.min(g?.from ?? Infinity, d.t[d.t.length - 1]), to: null };
        }
        if (!cut || this.skippedTimer) return;
        this.skippedTimer = setTimeout(() => {
            this.skippedTimer = null;
            if (!this.host.mounted() || !this.host.state().chart.live) return;
            this.skippedAsked = true;
            this.schedule(true);
        }, LIVE_SKIPPED_READ_MS);
    }

    /**
     * Whether a history read verifiably holds the whole time of skipped live values: a raw read, whole
     * (not reduced or cut short), with a stored value at or before their start and one at or after
     * their end, both within the read. A read of slices, or one whose values do not reach across
     * that time, proves nothing (what the historian says it stored up to does not either: with a
     * deadband a later sample says nothing of the changes before it), so the mark stays.
     */
    private holdsGap(h: PenData, gap: { from: number; to: number | null }, readStart: number, readEnd: number): boolean {
        if (gap.to === null || readStart > gap.from || h.mode !== 'raw' || h.reduced || h.truncated) return false;
        return h.t.some((t) => t <= gap.from) && h.t.some((t) => t >= gap.to! && t <= readEnd);
    }

    /**
     * A history read answered: skipped live values it was to bring back and did not verifiably
     * (see holdsGap) are said once; the pen keeps its mark in the Pens tab.
     */
    private skippedRead(seq: number): void {
        const lost = Object.entries(this.skipped).filter(([, g]) => g.seq !== undefined && g.seq <= seq).map(([k]) => k);
        if (!lost.length) return;
        lost.forEach((k) => delete this.skipped[k]);
        this.host.toast(`Live values of ${lost.map((k) => this.host.penName(k)).join(', ')} came faster than the chart can take: `
            + 'some were skipped, and the history read again does not show that all of them were stored.');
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
        this.noteSkipped(incoming);
        // A long live window folds new values into slices of about a pixel once a pen holds
        // more than it can draw raw, so the points on screen stay bounded.
        const pens = view.pens;
        const fold = { sliceMs: Math.max(1, (chart.end - chart.start) / Math.max(1, view.width)),
            rawBudget: planFor(view.width, Math.max(1, pens.length)).rawLimit };
        const discrete = new Set(pens.filter((p) => p.discrete).map((p) => p.id));
        // When live values started for a pen: its first batch since its history was asked for.
        // (Not for a pen whose history was refused: its live values are drawn alone, see below.)
        const shown = this.host.state().data;
        for (const [key, d] of Object.entries(incoming)) {
            const refused = !shown[key]?.data && !!shown[key]?.error && this.received.has(key);
            if (!refused && this.liveSince[key] === undefined && d.t.length) this.liveSince[key] = d.t[0];
        }
        // Values of pens whose history is not here yet are kept for when it comes, now: the
        // history's update takes them (the last few hundred batches: a pen whose history never
        // comes does not grow forever).
        for (const key of Object.keys(incoming)) {
            if (this.received.has(key) || this.drawn.has(key)) continue;
            const held = (this.liveBuffer[key] ||= []);
            held.push(incoming[key]);
            if (held.length > 500) held.splice(0, held.length - 500);
            delete incoming[key];
        }
        // (What the update finds, acted on once it applied: the update itself changes nothing here.)
        let working = false;
        this.host.update((s) => {
            working = false;
            const data = { ...s.data };
            // (The newest time a pen dropped points from at its retention bound, see appendLive.)
            let bounded = -Infinity;
            for (const [key, d] of Object.entries(incoming)) {
                const cur = data[key]?.data;
                if (!cur) {
                    // History was refused (its historian is not allowed here, say) but the tag's
                    // live values are: draw those, the error stays shown. (A pen without either
                    // was held above.)
                    if (data[key]?.error) data[key] = { ...data[key], data: appendLive(emptyData(), d, keepFrom) };
                    continue;
                }
                // A history error (refused, say) stays shown while live values draw; a failed
                // subscription's notice goes once values come again.
                if (data[key]?.error?.code === 'liveFailed') {
                    data[key] = { ...data[key], error: undefined };
                    working = true;
                }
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
        }, () => {
            if (working) this.liveRetries = 0;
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
        this.host.request<LiveAnswer>('live', { loadId: this.loadId, gen, pens: pens.map((p) => ({ key: p.id, path: p.path })), interval })
            .then((a) => {
                // (The pens the gateway would not subscribe, of this generation as it was applied.)
                if (gen === this.liveGen && a?.applied !== false && Array.isArray(a?.refused)) this.liveRefused(a.refused, gen);
            }, (e) => {
                if (gen !== this.liveGen) return;
                // A refusal (too many pens, no configuration) says why and is not retried;
                // a lost connection or a gateway error is.
                const code = codeOf(e) || 'error';
                if (['error', 'offline', 'timeout', 'busy'].includes(code)) this.liveFailed(pens.map((p) => p.id));
                else this.host.toast(`Live values are off: ${errorText(e)}`);
            });
    }

    /**
     * Pens whose tags the gateway would not subscribe (outside the configuration's roots, or not
     * readable by the session): each says so, as its history read does, unless it says why already
     * (its history refused); no live values come for it.
     */
    private liveRefused(keys: unknown[], gen: number) {
        const mine = keys.filter((k): k is string => typeof k === 'string' && !!this.liveSubs[k] && gen >= this.liveSubs[k].since);
        if (!mine.length || !this.host.mounted()) return;
        this.host.update((s) => {
            const data = { ...s.data };
            let changed = false;
            for (const key of mine) {
                const was = data[key]?.error;
                if (was && was.code !== 'liveFailed') continue;
                data[key] = { ...data[key], error: { code: 'forbidden', message: 'Live values are off: this tag is not allowed here.' } };
                changed = true;
            }
            return changed ? { data } : null;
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
