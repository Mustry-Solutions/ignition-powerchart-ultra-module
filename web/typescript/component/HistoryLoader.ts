/**
 * Loads a chart's data from the gateway: history of the visible range per tag pen, and live
 * values appended as they come (each comparison's earlier history is CompareLoader's, read beside
 * it; bars per period are BarsLoader's; the live subscription itself, its message numbers and
 * heartbeat, is LiveSubscription's). It decides when to read again, keeps replies in order (a superseded reply
 * is dropped), and keeps live values that the historian has not stored yet. The chart gives it a
 * request function and what it shows (its view); the loader writes the data into the chart's state
 * through `update`. No React and no browser APIs beyond timers, so its races are tested on their own.
 */
import { abandon, arrived, asking, ended, monoNow, PenLoads, queryMsOf } from '../chart/loadTimes';
import { Loaded, needsQuery, planFor } from '../chart/aggregation';
import { Comparison } from '../chart/compare';
import { appendLive, emptyData, hasDataIn, hasPointIn, LIVE_MAX_POINTS, mergePoints, PenData, PenResult, readSeries, settled, sliceData, withLiveTail } from '../chart/series';
import { CompareHistory } from '../chart/penData';
import { backoff, codeOf, errorText, TRANSIENT } from './errors';
import { CompareLoader } from './CompareLoader';
import { LiveSubscription } from './LiveSubscription';
import type { PowerChartProps } from './props';
import { LoadCount } from './LoadCount';

/** A tag pen whose history is read. */
export interface LoaderPen {
    id: string;
    path: string;
    discrete: boolean;
    /** No provisional slices of it are drawn (hidden, such as a calculation's hidden input, a step lane, in a view): none asked. */
    noQuick?: boolean;
    /** Drawn as points or bars on its stored points (not a line): a value held in from before the range shows nothing. */
    marks?: boolean;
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
    liveDelivery?: PowerChartProps['liveDelivery'];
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
    /** Each pen's load: its spinner and the times of its last read (chart/loadTimes.ts), bar pens' too. */
    loads?: PenLoads;
    /**
     * The read whose answer each pen's data on screen is (its `seq`), set in the update that puts that data there,
     * so a render sees a pen's answer and its data together (HistoryLoader.arrivedEnds).
     */
    answered?: Record<string, number>;
}

export interface LoaderHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    view(): LoaderView;
    /** The chart's state as it is now. */
    state(): LoaderState;
    /**
     * Changes the chart's state from its latest value (every update before it applied); null: no
     * change. `fn` has no effects of its own (it may be called more than once); `done` runs once,
     * after the change applied. A responsive batch can advance the visible live edge in this update.
     */
    update(fn: (s: LoaderState) => Partial<LoaderState> | null, done?: () => void, advanceLiveEdge?: boolean): void;
    /** Changes whenever another chart is put on screen; replies for an older one are dropped. */
    generation(): number;
    mounted(): boolean;
    penName(id: string): string;
    toast(text: string): void;
    /** The history could not be read at all. */
    failed(text: string): void;
    /** A read came through after `failed`: what it said goes (when it is still on screen). */
    recovered(): void;
    /** A history read answered (or there are no tag pens): alarms and notes follow it. */
    afterRead(): void;
    /** History is there or on its way: alarms and notes may still want their own read for this end. */
    covered(end: number): void;
}

/**
 * How long after the gateway skipped live values (more came between two batches than it buffers)
 * the history of the range is read again for them: time for the historian to store them.
 */
export const LIVE_SKIPPED_READ_MS = 5_000;

/**
 * The most live points held for one pen while its history is on its way, and for all the chart's
 * pens together (see onLive): past either, a pen's held values are dropped and read again as
 * skipped values are (boundHeld).
 */
export const LIVE_HELD_PEN = 20_000;
export const LIVE_HELD_CHART = 100_000;

/**
 * A pen's result with an error said on what it holds as its own: under provisional slices too, which go
 * with their read, while the error stays with the pen.
 */
function withOwnError(r: PenResult | undefined, error: { code: string; message: string }): PenResult {
    const own = { ...settled(r), error };
    return r?.provisional ? { ...r, provisional: { was: own } } : own;
}

export class HistoryLoader {
    constructor(private host: LoaderHost, private count = new LoadCount()) {
        this.live = new LiveSubscription({
            request: (op, payload) => host.request(op, payload),
            mounted: () => host.mounted(),
            toast: (text) => host.toast(text),
            lost: () => { if (host.state().chart.live) this.schedule(true); },
            resubscribe: () => this.syncLive(true),
            refused: (keys) => this.liveRefused(keys),
            failed: (keys) => this.liveFailed(keys)
        }, count);
        this.compare = new CompareLoader({
            request: (op, payload) => host.request(op, payload),
            view: () => host.view(),
            state: () => host.state(),
            update: (fn) => host.update(fn),
            generation: () => host.generation(),
            mounted: () => host.mounted(),
            penName: (id) => host.penName(id),
            toast: (text) => host.toast(text),
            pensKey: () => this.queryKey,
            due: () => this.schedule(false)
        }, count);
    }

    /** The live subscription: which pens' batches are this chart's, and when values may have been lost. */
    private live: LiveSubscription;
    /** Each comparison's earlier history, read beside the chart's own. */
    private compare: CompareLoader;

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
    /** When the read on its way was made: what it brings holds what was stored up to then. */
    private queryAt = 0;
    /** The end of the range the read on its way was made for (askedRange). */
    private queryChartEnd = 0;
    private prevQueryEnd = -Infinity;
    /** The end of the last history read that completed, for this chart. */
    lastReadEnd = -Infinity;
    /** Whether the current history read was made while live. */
    private queryLive = false;
    private inFlight: Loaded | null = null;
    /** Counts the times live was switched off, so a read from before a pause is not taken as live. */
    private liveBreaks = 0;
    /** Counts the times provisional slices were taken away: one whose update was queued before is not drawn. */
    private drops = 0;
    /**
     * The pens whose answer came, each with the end and `seq` of the read it came in (a read of some pens keeps
     * the others').
     */
    private received = new Map<string, { end: number; seq: number }>();
    /**
     * The pens of the read on its way that are asked no provisional slices: those they would not be drawn
     * for (`LoaderPen.noQuick`), and those that hold their own line of its range already (a refresh of a range
     * read before, at the same resolution), over which none are drawn.
     */
    private noQuick = new Set<string>();
    /**
     * Pens whose history with data was handed to the chart (an update queued) and not taken away
     * since: a live batch for one of these, or for a pen of `received`, is drawn by its update, as
     * the history's update comes before it; any other is held in liveBuffer at once, for its
     * history (see onLive). The loader alone decides this, never an update, so two updates applied
     * together cannot leave a batch between them.
     */
    private drawn = new Set<string>();
    /**
     * Live values that arrived before a pen's history, applied when it comes (see drawn), with how
     * many points they hold (within LIVE_HELD_PEN and LIVE_HELD_CHART, boundHeld).
     */
    private liveBuffer: Record<string, { batches: PenData[]; points: number }> = {};
    private liveBufferKey = '';
    /**
     * The last history read, when it failed: a live chart asking for the same again (only moved
     * on by the clock) waits before it reads (10 s, then up to a minute, as live values do); a
     * read that comes through starts the count again.
     */
    private failure: { span: number; at: number; wait: number } | null = null;
    private failures = 0;
    /**
     * The last whole read, when the gateway refused it (not TRANSIENT): its range and pens. The
     * chart's clock does not ask that again (clockRead); a read that comes through clears it.
     */
    private refused: { start: number; end: number; key: string; shown?: { start: number; end: number } } | null = null;
    /** The host was told the history could not be read (failed), and no read came through since. */
    private failedSaid = false;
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
    /** The raw points the current history read allowed each pen. */
    private queryRawLimit = 0;
    /**
     * Each tag whose last read came aggregated, with that read's span and raw points allowed: a read
     * of it over a range no shorter with no more allowed tells the gateway it likely is again
     * (`wasAggregated`), which spares it the count before the read (`wasAggregatedFor`).
     */
    private aggregatedReads = new Map<string, { span: number; rawLimit: number }>();

    /** The comparisons' clock: a period of their own read only up to now is read again (CompareLoader.tick). */
    tickComparisons(now: number): void {
        this.compare.tick(now);
    }

    /**
     * The comparisons changed without the chart (a view's capsules, known once its condition's
     * data is there, or another part of its axis shown): each is read that is not there yet.
     */
    followComparisons(): void {
        if (!this.queryKey) return;
        this.compare.follow(this.host.view().chart.end);
    }

    /** Another chart is on screen: series still streaming for the one before are dropped from here on. */
    reset(): void {
        this.resets++;
        this.lastReadEnd = -Infinity;
        this.liveSince = {};
        this.liveArchive = {};
        this.nextSeq();
        this.compare.reset();
        this.inFlight = null;
        this.queryKey = '';
        this.liveBuffer = {};
        this.received = new Map();
        this.drawn = new Set();
        this.live.reset();
        this.failure = null;
        this.failures = 0;
        this.refused = null;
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
        this.compare.dispose();
        if (this.skippedTimer) clearTimeout(this.skippedTimer);
        this.skippedTimer = null;
        this.live.dispose();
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
     * The range the read on its way asks (a zoom into it reads nothing new, so it stays the read's, not the range on screen),
     * on to the end of the range it was made for when it reads up to when it was made (the rest is after now); else, a read
     * about to start (none on its way, or one waiting for the debounce, which replaces it), the range on screen. The brush
     * table's rows of pens that wait for it.
     */
    askedRange(): { start: number; end: number } {
        const { chart } = this.host.view();
        const r = this.inFlight;
        // (A read about to start replaces the one on its way: the range on screen.)
        if (!r || this.queryTimer !== undefined) return { start: chart.start, end: chart.end };
        // Live values extend the read until the chart is paused.
        if (this.queryLive) return { start: r.start, end: Math.max(r.end, r.coveredUntil ?? chart.end) };
        // (On to the end of the range it was made for, not of one zoomed into since.)
        return { start: r.start, end: r.end >= this.queryAt ? Math.max(r.end, this.queryChartEnd) : r.end };
    }

    /**
     * Whether the gateway refused the read of the range and pens on screen (not TRANSIENT) and no read
     * is on its way or about to start: none is made again for them by itself. A read made again (a
     * pan away and back, a forced read) stands until it answers.
     */
    refusedShown(): boolean {
        return this.inFlight === null && this.queryTimer === undefined && this.refusedOnScreen(true);
    }

    /** The brush also waits for a read reused by a zoom. The clock skips only the range actually refused. */
    private refusedOnScreen(includeShown = false): boolean {
        const r = this.refused;
        if (!r) return false;
        const { chart, pens } = this.host.view();
        const same = r.start === chart.start && r.end === chart.end;
        const reused = includeShown && r.shown?.start === chart.start && r.shown.end === chart.end;
        return (same || reused) && r.key === JSON.stringify(pens.map((p) => [p.id, p.path, p.discrete]));
    }

    /**
     * Reads the visible range's history when it is not loaded (or on its way), or with `force`;
     * else the comparisons, alarms and notes may still want their own read.
     */
    schedule(force: boolean): void {
        const { chart, pens, width, liveDelivery } = this.host.view();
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
            // (A range gone back to that was loaded, while a read of another is on its way: its slices are not of it.)
            if (!this.readShown()) this.dropProvisional();
            // History is there (or on its way); the comparisons may still need their own read.
            this.compare.follow(end);
            this.host.covered(end);
            return;
        }
        // Frequent live batches can move the clock before the debounce ever fires.
        if (liveDelivery === 'responsive' && chart.live && this.queryTimer && !force && !keyChanged) return;
        const redraw = this.queryTimer === undefined && (this.inFlight !== null || this.refusedShown());
        clearTimeout(this.queryTimer);
        this.queryTimer = setTimeout(() => {
            this.queryTimer = undefined;
            void this.query(key);
        }, force || keyChanged ? 0 : QUERY_DEBOUNCE_MS);
        // The first timer replaces the previous read's range or refusal in the brush table at once.
        if (redraw) this.host.update(() => ({}));
        // (The read on its way is no longer of what is shown: its slices, drawn over another range, go now,
        // not once the debounce fires, which a pan that goes on keeps putting off.)
        this.dropProvisional();
    }

    /**
     * A read the chart's own clock asks for on a fixed range (one ending later than now, every
     * 30 s; the final read once its end settled): forced, as schedule(true), but not while the last
     * read of the same range and pens did not come through and its wait runs (the read again after
     * the backoff is the loader's own), nor ever for a range and pens the gateway refused (a change
     * of either, or of the configuration, reads again). True when it read.
     */
    clockRead(): boolean {
        if (this.refusedOnScreen()) return false;
        const f = this.failure;
        if (f && (this.retryTimer !== null || Date.now() < f.at + f.wait)) return false;
        this.schedule(true);
        return true;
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
     * History of the visible range, with each comparison's beside it (each on its own range, read
     * whether or not this read succeeds), then alarms and notes for it. `only`: a read again of
     * these pens alone (see retry), the others' history kept as it is; no comparison, alarm or
     * notes read goes with it.
     */
    private async query(key: string, only?: Set<string>): Promise<void> {
        const { chart, pens: all, width } = this.host.view();
        const pens = only ? all.filter((p) => only.has(p.id)) : all;
        const gen = this.host.generation();
        this.queryKey = key;
        const now = Date.now();
        const start = chart.start;
        const end = chart.live ? now : Math.min(chart.end, now);
        // A range wholly after now (14:00 to 16:00 at noon) has nothing stored yet: empty, read once
        // it has started (the chart reads a range ending later than now every 30 seconds).
        const future = !chart.live && end <= start;
        const seq = this.nextSeq();
        // Data on screen stays only for the same pen on the same tag (a removed pen's id can be
        // given to a new pen for another tag).
        const keep = new Set(all.filter((p) => this.dataPath[p.id] === p.path).map((p) => p.id));
        for (const id of Object.keys(this.liveSince)) if (!keep.has(id)) delete this.liveSince[id];
        for (const id of Object.keys(this.liveArchive)) if (!keep.has(id)) delete this.liveArchive[id];
        for (const id of [...this.drawn]) if (!keep.has(id)) this.drawn.delete(id);
        const data: Record<string, PenResult> = {};
        // (Provisional slices of a read given up go with it: what the pen showed under them stays.)
        Object.entries(this.host.state().data).forEach(([k, v]) => {
            const u = settled(v);
            if (keep.has(k) && u) data[k] = u;
        });
        this.dataPath = Object.fromEntries(all.map((p) => [p.id, p.path]));
        // (A read of a range read before at the same resolution, such as the clock's refresh of a range ending after
        // now: the pens that came in it keep their line, not slices over it, until this read's answer.)
        const before = this.host.state().loaded;
        const holds = !!before && before.end > start && !needsQuery(before, start, Math.min(end, before.end), width, false);
        // (Nor a pen whose answer came in the read this one replaces, of that range at that resolution too.)
        const prev = this.inFlight;
        const prevHolds = !!prev && prev.end > start && !needsQuery(prev, start, Math.min(end, prev.end), width, false);
        // (Nor a pen whose slices would not be drawn. A pen with nothing to show in the range gets them, its line empty
        // or a gap: values may have been stored since.)
        this.noQuick = new Set(pens.filter((p) => {
            const own = data[p.id]?.data;
            const shows = !!own && (p.marks ? hasPointIn(own, start, end) : hasDataIn(own, start, end));
            return p.noQuick || ((holds || (prevHolds && this.received.has(p.id))) && shows);
        }).map((p) => p.id));
        // (A read of some pens: the others' history stays as it came, aggregated or not.)
        this.pendingAgg = only ? !!this.host.state().loaded?.aggregated : false;
        this.received = only ? new Map([...this.received].filter(([k]) => !only.has(k))) : new Map();
        this.transient = only ? new Set([...this.transient].filter((k) => !only.has(k))) : new Set();
        // (This read is the read again of pens that did not come through, if one was owed.)
        this.clearRetry();
        // (Each pen's spinner is this read's until its data comes, or another read takes it over; a
        // read before this one is given up, so its pens no longer wait for it.)
        const by = `h${seq}`;
        if (!pens.length || future) {
            this.inFlight = null;
            if (future) for (const p of pens) data[p.id] = { data: emptyData() };
            this.host.update((s) => ({ data, loaded: { start, end: Math.max(start, end), asOf: now, aggregated: false, width },
                loads: abandon(s.loads ?? {}, 'h') }));
            this.host.afterRead();
            this.compare.readAll();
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
        this.queryAt = now;
        this.queryChartEnd = chart.end;
        this.queryRawLimit = plan.rawLimit;
        // (The read asked for skipped live values, or any read after it: the gaps known now are its to bring back.)
        if (this.skippedAsked && !only) {
            this.skippedAsked = false;
            for (const g of Object.values(this.skipped)) if (g.seq === undefined) g.seq = seq;
        }
        this.inFlight = { start, end, aggregated: true, width, live: chart.live };
        this.host.update((s) => ({ data, loading: s.loading + 1, loads: asking(abandon(s.loads ?? {}, 'h'), pens, by) }));
        // (The wait counts from here, the request's dispatch: not the drawing that update may start.)
        this.askedAt = { seq, at: monoNow() };
        this.open = seq;
        try {
            // (On a chart that is not live, a pen read aggregated comes provisional first: see onProvisional.
            // Not in a read after one that did not come through: its quick read would take time from the whole.)
            const reply = this.host.request('history', {
                loadId: this.loadId, seq, start, end, rawLimit: plan.rawLimit, buckets: plan.buckets,
                ...(chart.live || this.failures > 0 || pens.every((p) => this.noQuick.has(p.id)) ? {} : { provisional: true }),
                pens: pens.map((p) => ({ key: p.id, path: p.path, discrete: p.discrete,
                    ...(wasAggregatedFor(this.aggregatedReads, p.path, end - start, plan.rawLimit) ? { wasAggregated: true } : {}),
                    // (Its own line of this range is drawn already, or its slices would not be: the gateway reads it none.)
                    ...(this.noQuick.has(p.id) ? { noQuick: true } : {}) }))
            });
            // (The comparisons are read beside it, each on its own range: one this read leaves
            // without history, a failure or a refusal, still shows.)
            if (!only) this.compare.readAll();
            await reply;
            if (!this.host.mounted() || seq !== this.querySeq || gen !== this.host.generation()) return;
            this.lastReadEnd = end;
            this.refused = null;
            if (this.failedSaid) {
                this.failedSaid = false;
                this.host.recovered();
            }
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
                // (A read of some pens is no whole read: the chart's read time stays, each of them held to its own.)
                return { data: next, loaded: { start, end, asOf: only && s.loaded ? s.loaded.asOf : now, aggregated: this.pendingAgg, width,
                    live: chart.live && !paused, coveredUntil: paused ? this.frozenEnd : undefined,
                    ...(dropped !== undefined ? { droppedBefore: dropped } : {}) } };
            });
            this.skippedRead(seq);
            if (only) return;
            this.host.afterRead();
        } catch (e) {
            if (this.host.mounted() && seq === this.querySeq) {
                // (A pen drawn from provisional slices of this read: what it showed before is back.)
                const unanswered = pens.filter((p) => !this.received.has(p.id)).map((p) => p.id);
                this.host.update((s) => {
                    if (!unanswered.some((id) => s.data[id]?.provisional)) return null;
                    const data = { ...s.data };
                    for (const id of unanswered) {
                        const p = data[id]?.provisional;
                        if (!p) continue;
                        if (p.was) data[id] = p.was;
                        else delete data[id];
                    }
                    return { data };
                });
                const wait = backoff(this.failures);
                this.failure = { span: end - start, at: Date.now(), wait };
                this.failures++;
                // A read that did not come through this time (busy, no answer in time) is made again
                // after the backoff, also on a fixed range that never loaded (a live chart's clock
                // reads it again on its own, after the same wait); a refusal is not. A read of a
                // range already loaded (a refresh: the final read once its end settled, a range
                // ending later than now) stays owed through the wait: read again while the chart
                // still shows that range for the same pens, though what was loaded before covers it.
                // Live alike: a refresh asked for values that may have been lost (skipped by the gateway,
                // a message missed) is read again, forced, for the window then while the chart shows the
                // same span of the same pens live; the skipped values this read was to bring back stay
                // owed to the next read (skippedAsked).
                const passing = TRANSIENT.includes(codeOf(e));
                const shown = this.host.view().chart;
                this.refused = passing ? null : { start: chart.start, end: chart.end, key,
                    shown: this.readShown() ? { start: shown.start, end: shown.end } : undefined };
                if (passing && gen === this.host.generation()) {
                    this.clearRetry();
                    let owed = false;
                    for (const g of Object.values(this.skipped)) {
                        if (g.seq === seq) {
                            g.seq = undefined;
                            owed = true;
                        }
                    }
                    if (owed) this.skippedAsked = true;
                    const failed = { start: chart.start, end: chart.end, span: chart.end - chart.start, live: chart.live, liveBreaks, key };
                    this.retryTimer = setTimeout(() => {
                        this.retryTimer = null;
                        if (!this.host.mounted() || gen !== this.host.generation()) return;
                        const v = this.host.view();
                        const pensSame = JSON.stringify(v.pens.map((p) => [p.id, p.path, p.discrete])) === failed.key;
                        const range = failed.live ? v.chart.live && Math.abs(v.chart.end - v.chart.start - failed.span) <= 1000
                            && this.liveBreaks === failed.liveBreaks
                            : !v.chart.live && v.chart.start === failed.start && v.chart.end === failed.end;
                        // (Skipped values still owed are read with the window while live, whatever its span.)
                        this.schedule((range && pensSame && this.inFlight === null) || (this.skippedAsked && v.chart.live));
                    }, wait);
                }
                this.failedSaid = true;
                this.host.failed(`Could not load the data: ${errorText(e)}${passing ? ' Trying again.' : ''}`);
            }
        } finally {
            if (seq === this.querySeq) this.inFlight = null;
            if (this.open === seq) this.open = null;
            // (The pens this read never brought: their spinners stop, unless a newer read waits for them.)
            if (this.host.mounted()) {
                this.host.update((s) => ({ loading: Math.max(0, s.loading - 1), loads: ended(s.loads ?? {}, pens.map((p) => p.id), by) }));
            }
        }
    }

    /** The read on its way, until its request has answered or failed: provisional slices come only while it is (see onProvisional). */
    private open: number | null = null;

    /** When the read on its way was asked, on the monotonic clock: a pen's whole wait counts from it. */
    private askedAt: { seq: number; at: number } | null = null;

    /** History requests are numbered per load of the component (see LoadCount), as bar reads are. */
    private get loadId(): string {
        return this.count.loadId;
    }

    private nextSeq(): number {
        this.querySeq = this.count.next();
        return this.querySeq;
    }

    /** Provisional slices drawn are taken away, what each pen showed under them back (see readShown). */
    private dropProvisional(): void {
        // (Slices whose update is still queued are dropped as it applies, see onProvisional.)
        this.drops++;
        // (Asked on every schedule, from the component's updates too: an update only when there are slices to take.)
        if (!Object.values(this.host.state().data).some((r) => r?.provisional)) return;
        this.host.update((s) => {
            if (!Object.values(s.data).some((r) => r?.provisional)) return null;
            const data: Record<string, PenResult> = {};
            for (const [k, v] of Object.entries(s.data)) {
                const u = settled(v);
                if (u) data[k] = u;
            }
            return { data };
        });
    }

    /**
     * While the read on its way is of the range shown (readShown), the end of the read the pen's answer came
     * in (that one, or for a pen a read of some others left out, the read before), else undefined: its data is
     * a reading of the range while the others still load (readings.ReadingContext.arrived).
     */
    arrived(key: string): number | undefined {
        return this.arrivedEnds()?.get(key);
    }

    /** arrived for every pen at once, asked once for many readings (the range shown is read once). */
    arrivedEnds(): ReadonlyMap<string, number> | undefined {
        if (!this.readShown()) return undefined;
        // (Only a pen whose data on screen is that answer, as the state the chart draws says: never the read's
        // end over the data of the read before, whose update may not have applied yet.)
        const answered = this.host.state().answered ?? {};
        const ends = new Map<string, number>();
        for (const [key, r] of this.received) if (answered[key] === r.seq) ends.set(key, r.end);
        return ends;
    }

    /**
     * What the read on its way covers so far, for the pens whose answer came in it (`arrived`): its range up to
     * the latest of their ends; undefined while none came or it is not of the range on screen. (The brush table's
     * rows of those pens, as their readings are.) Never past those ends, as a whole read is held on to now, to its
     * live values or to where a pause froze it (no `asOf`, `live` or `coveredUntil`, brushStats.heldSpan): the cover
     * is one for every pen, and what came after those ends (stored since, live values, a pen's or another's) is
     * not known of each of them until the read is whole.
     */
    arrivedCover(): (Loaded & { readAt: number }) | undefined {
        const ends = this.arrivedEnds();
        if (!ends?.size || !this.inFlight) return undefined;
        const { asOf, live, coveredUntil, ...read } = this.inFlight;
        void asOf;
        void live;
        void coveredUntil;
        // (With when it was made: a brush wholly after it holds nothing stored yet, brushStats.heldPart.)
        return { ...read, end: Math.max(...ends.values()), readAt: this.queryAt };
    }

    /**
     * Whether the read on its way is of the range on screen, at its resolution: none other asked meanwhile (a pan, a zoom,
     * whose read waits for its debounce, or a range gone back to that was loaded): only then is what it
     * brings, its provisional slices too, of what the chart shows.
     */
    private readShown(): boolean {
        const r = this.inFlight;
        if (!r || this.open === null || this.queryTimer !== undefined) return false;
        // (At its resolution too: a wider read's coarser slices are not of a narrower range gone back to.)
        const { chart, width } = this.host.view();
        return !needsQuery(r, chart.start, Math.min(chart.end, this.queryAt), width, chart.live);
    }

    /**
     * One pen's history of a read, streamed by the gateway as it is read. `loadId`: the load of
     * the component it was read for, when the gateway says (one of an earlier load is dropped:
     * its numbers count from 1 too).
     */
    onSeries(seq: number, key: string, raw: unknown, loadId?: string): void {
        if (!this.host.mounted() || (loadId !== undefined && loadId !== this.loadId)) return;
        if ((raw as { provisional?: unknown } | null)?.provisional === true) {
            // (Slices that come once their read has answered or failed would stay: dropped. Only the chart's own
            // read has them: a comparison's, were one to come, is no answer of its read.)
            if (seq === this.querySeq && seq === this.open && this.readShown()) this.onProvisional(seq, key, raw);
            return;
        }
        if (this.compare.onSeries(seq, key, raw)) return;
        if (seq !== this.querySeq) return;
        const r = readSeries(raw);
        if (r.error?.code === 'stale') return;
        // (Its spinner stops; with data, its times: the whole wait since it was asked, and the historian's read.)
        const by = `h${seq}`;
        const total = this.askedAt?.seq === seq ? monoNow() - this.askedAt.at : undefined;
        this.host.update((s) => ({ loads: r.data && total !== undefined ? arrived(s.loads ?? {}, key, by, total, queryMsOf(raw))
            : ended(s.loads ?? {}, [key], by) }));
        this.received.set(key, { end: this.queryEnd, seq });
        if (r.error && TRANSIENT.includes(r.error.code ?? '')) this.transient.add(key);
        else this.transient.delete(key);
        if (r.data) this.drawn.add(key);
        // A reduced discrete lane is re-read when zoomed in, like aggregated data.
        if (r.data?.mode === 'agg' || r.data?.reduced) this.pendingAgg = true;
        const path = this.dataPath[key];
        if (r.data && path !== undefined) {
            noteAggregated(this.aggregatedReads, path, r.data.mode === 'agg', this.queryEnd - this.queryStart, this.queryRawLimit);
        }
        const buffered = this.liveBuffer[key]?.batches;
        delete this.liveBuffer[key];
        const readEnd = this.queryEnd;
        const readStart = this.queryStart;
        const readAt = this.queryAt;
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
                const cur = settled(s.data[key])?.data;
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
                // Live values the gateway skipped are back once this read holds their whole time;
                // until then the pen says some were skipped (also live values held for this read and
                // dropped for their budget, boundHeld).
                if (gap && this.holdsGap(r.data, gap, readStart, readEnd)) {
                    if (d.overrun) {
                        d = { ...d };
                        delete d.overrun;
                    }
                } else if (gap && !d.overrun) {
                    d = { ...d, overrun: true };
                }
                result = { data: d };
            } else if (!r.data && buffered && (s.chart.live || this.queryLive)) {
                // History refused, live values allowed: show those with the error.
                let d = emptyData();
                for (const b of buffered) d = appendLive(d, b, keepFrom);
                result = { ...r, data: d };
            }
            // (Its line reaches when it was read, not the read before's time the chart keeps until every pen came.)
            if (result.data && !this.queryLive && !s.chart.live) result = { ...result, data: { ...result.data, readAt } };
            // (Kept only for the pens the data still holds: a pen taken off leaves none behind.)
            const data = { ...s.data, [key]: result };
            const answered: Record<string, number> = {};
            for (const k of Object.keys(s.answered ?? {})) if (k in data) answered[k] = s.answered![k];
            answered[key] = seq;
            return { data, answered };
        }, () => {
            if (archive) this.liveArchive[key] = archive.data;
        });
    }

    /**
     * A pen's provisional slices, which the gateway sends before its own answer for a line read
     * aggregated (mean, minimum and maximum, without the quality that answer tells): drawn at once in
     * place of what the pen showed, while it is still loading, its spinner on and nothing else of the
     * read taken from them; its answer replaces them, with the live values it keeps from what the
     * pen showed before (`PenResult.provisional`, never from the slices). Only on a chart that is not live.
     */
    private onProvisional(seq: number, key: string, raw: unknown): void {
        const r = readSeries(raw);
        if (!r.data || this.received.has(key) || this.noQuick.has(key) || this.queryLive || this.liveBuffer[key]) return;
        // (Up to the time the read was made, its end on a range ending later: not when they came.)
        const data: PenData = { ...r.data, provisional: true, readAt: this.queryAt };
        // (Only while the pen still waits for this read, as the state says: the pen's answer, which comes
        // after, replaces them in its own update.)
        const by = `h${seq}`;
        const drops = this.drops;
        this.host.update((s) => (s.chart.live || this.drops !== drops || s.loads?.[key]?.by !== by || !s.loads[key].loading ? null
            : { data: { ...s.data, [key]: { data, provisional: { was: settled(s.data[key]) } } } }));
    }

    // ----- live -----

    /**
     * The values the gateway skipped in a batch (`truncated`: more came than it buffers between two
     * batches) are read again with the history of the range, once, LIVE_SKIPPED_READ_MS later (as
     * many truncated batches as come meanwhile, one read). Their time runs from the batch's last
     * value to the first value of a later one.
     */
    private noteSkipped(incoming: Record<string, PenData>): void {
        for (const [key, d] of Object.entries(incoming)) {
            const g = this.skipped[key];
            if (g && g.to === null && d.t.length) g.to = d.t[0];
            if (d.truncated && d.t.length) this.markSkipped(key, d.t[d.t.length - 1]);
        }
    }

    /**
     * Live values of a pen were skipped after `from` (its last value kept, or its first value
     * dropped): their time runs to the first value of a later batch, and the one read for them is
     * asked (see noteSkipped).
     */
    private markSkipped(key: string, from: number): void {
        const g = this.skipped[key];
        this.skipped[key] = { from: Math.min(g?.from ?? Infinity, from), to: null };
        if (this.skippedTimer) return;
        this.skippedTimer = setTimeout(() => {
            this.skippedTimer = null;
            if (!this.host.mounted() || !this.host.state().chart.live) return;
            this.skippedAsked = true;
            this.schedule(true);
        }, LIVE_SKIPPED_READ_MS);
    }

    /**
     * Live values held for pens whose history is on its way stay within LIVE_HELD_PEN per pen and
     * LIVE_HELD_CHART for the chart: past them a pen's held values are dropped (past the chart's,
     * the pen holding the most first), and their time is read again as values the gateway skipped
     * are (markSkipped: one history read again later; said, and the pen marked, when that read does
     * not show them stored). No values are dropped quietly.
     */
    private boundHeld(): void {
        const drop = (key: string) => {
            const held = this.liveBuffer[key];
            delete this.liveBuffer[key];
            this.markSkipped(key, held.batches[0].t[0]);
            return held.points;
        };
        let total = 0;
        for (const [key, held] of Object.entries(this.liveBuffer)) total += held.points > LIVE_HELD_PEN ? (drop(key), 0) : held.points;
        while (total > LIVE_HELD_CHART) {
            const [key] = Object.entries(this.liveBuffer).reduce((a, b) => (b[1].points > a[1].points ? b : a));
            total -= drop(key);
        }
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

    /**
     * A batch of live values from the gateway; `n`: its number (see heard); `loadId`: the load of
     * the component it was subscribed by (a batch of an earlier load is dropped).
     */
    onLive(series: Record<string, unknown>, gen: number, refusedKeys: string[], failedKeys: string[] = [], n?: number,
        loadId?: string): void {
        if (!this.host.mounted() || (loadId !== undefined && loadId !== this.loadId)) return;
        this.live.heard(n);
        if (!this.host.state().chart.live) return;
        // Each pen's values when the batch is for the tag it is subscribed to now (see LiveSubscription.owns).
        const mine = (key: string) => this.live.owns(key, gen);
        const refused = refusedKeys.filter(mine);
        const failed = failedKeys.filter(mine);
        // Tags whose subscription failed (a tag provider down, say): say so, and subscribe
        // again a little later.
        if (failed.length) this.live.failed(failed);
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
        // history's update takes them (within a budget of points per pen and per chart, boundHeld:
        // a pen whose history is slow to come does not grow without bound).
        for (const key of Object.keys(incoming)) {
            if (this.received.has(key) || this.drawn.has(key)) continue;
            const d = incoming[key];
            delete incoming[key];
            if (!d.t.length) continue;
            const held = (this.liveBuffer[key] ||= { batches: [], points: 0 });
            held.batches.push(d);
            held.points += d.t.length;
        }
        this.boundHeld();
        // (What the update finds, acted on once it applied: the update itself changes nothing here.)
        let working = false;
        this.host.update((s) => {
            working = false;
            const data = { ...s.data };
            // (The newest time a pen dropped points from at its retention bound, see appendLive.)
            let bounded = -Infinity;
            for (const [key, d] of Object.entries(incoming)) {
                // (Provisional slices still drawn, of a read before live: the values go on what was
                // there before them, as that read's answer would have them.)
                const p = data[key]?.provisional;
                if (p) {
                    if (p.was) data[key] = p.was;
                    else delete data[key];
                }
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
                data[key] = withOwnError(data[key], { code: 'forbidden', message: 'Live values stopped: this tag is no longer allowed here.' });
            }
            // A pen that started folding live values is no longer raw: zooming in reads again.
            // (Against what the pen showed under provisional slices: those were never its own.)
            const folded = Object.keys(incoming).some((k) => data[k]?.data?.mode === 'agg' && settled(s.data[k])?.data?.mode !== 'agg');
            let loaded = s.loaded;
            if (loaded && folded && !loaded.aggregated) loaded = { ...loaded, aggregated: true };
            // Points before keepFrom are dropped: what is loaded starts there now, so panning
            // back into them reads history again.
            // (Also the points a pen dropped at its retention bound: that time is read again.)
            const dropped = Math.max(keepFrom, bounded);
            if (loaded && dropped > (loaded.droppedBefore ?? loaded.start)) loaded = { ...loaded, droppedBefore: dropped };
            return { data, loaded };
        }, () => {
            if (working) this.live.working();
        }, view.liveDelivery === 'responsive' && Object.values(incoming).some((d) => d.t.length > 0));
    }

    /**
     * Subscribes the live values the chart needs now (none when it is not live), see
     * LiveSubscription.sync. `again`: sent again as a new generation (a failed subscription is retried).
     */
    syncLive(again = false): void {
        const { chart, pens: needed, width, liveDelivery } = this.host.view();
        const pens = chart.live ? needed : [];
        // Zero asks the gateway to send on tag changes. Positive values keep timed batches.
        const interval = liveDelivery === 'responsive' ? 0
            : Math.round(Math.max(250, Math.min(2000, (chart.end - chart.start) / Math.max(200, width))));
        if (!this.live.sync(pens, interval, again)) return;
        // Values held for a pending read stay when only live is switched off (that read still
        // uses them); a different chart or pen set drops them.
        const bufferKey = JSON.stringify([this.resets, needed.map((p) => [p.id, p.path])]);
        if (bufferKey !== this.liveBufferKey) {
            this.liveBuffer = {};
            this.liveBufferKey = bufferKey;
        }
    }

    /**
     * Pens whose tags the gateway would not subscribe (outside the configuration's roots, or not
     * readable by the session): each says so, as its history read does, unless it says why already
     * (its history refused); no live values come for it.
     */
    private liveRefused(keys: string[]) {
        this.host.update((s) => {
            const data = { ...s.data };
            let changed = false;
            for (const key of keys) {
                const was = settled(data[key])?.error;
                if (was && was.code !== 'liveFailed') continue;
                data[key] = withOwnError(data[key], { code: 'forbidden', message: 'Live values are off: this tag is not allowed here.' });
                changed = true;
            }
            return changed ? { data } : null;
        });
    }

    /** Live values for these pens could not be subscribed: shown on the pens (LiveSubscription tries again). */
    private liveFailed(keys: string[]) {
        this.host.update((s) => {
            const data = { ...s.data };
            for (const key of keys) {
                if (!settled(data[key])?.error) {
                    data[key] = withOwnError(data[key], { code: 'liveFailed', message: 'Live values could not be subscribed: trying again.' });
                }
            }
            return { data };
        });
    }
}

/** How long a read waits for the chart to settle (a wheel zoom, a drag) before it is made. */
export const QUERY_DEBOUNCE_MS = 100;

/** Tags kept in `aggregatedReads` at most. */
const AGGREGATED_KEPT = 500;

/** Notes a tag's read as aggregated or not, with its span and raw points allowed. */
export function noteAggregated(reads: Map<string, { span: number; rawLimit: number }>, path: string, aggregated: boolean,
    span: number, rawLimit: number): void {
    reads.delete(path);
    if (!aggregated) return;
    reads.set(path, { span, rawLimit });
    if (reads.size > AGGREGATED_KEPT) reads.delete(reads.keys().next().value as string);
}

/** Whether a read of a tag over `span` allowing `rawLimit` raw points likely comes aggregated, as its last did. */
export function wasAggregatedFor(reads: Map<string, { span: number; rawLimit: number }>, path: string, span: number,
    rawLimit: number): boolean {
    const r = reads.get(path);
    return !!r && span >= r.span && rawLimit <= r.rawLimit;
}
