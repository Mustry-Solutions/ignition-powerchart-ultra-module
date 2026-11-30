/**
 * Loads a chart's bars per period from the gateway (the gateway sums, averages ... per period):
 * the bars of the visible range, and each comparison's of its earlier range, moved forward. It
 * decides when to read again, keeps one read per stream at a time and drops a superseded answer,
 * and while the newest period still grows reads only the periods still open, adding them to the
 * finished bars it keeps. It also keeps the bars' own clock (`tick`): a 30-second refresh while
 * the latest period the chart shows part of is still open, and a final read once that period's
 * end has settled, so a range ending 12:30 with hourly bars reads its 12:00 bar until 13:00 is
 * settled (the chart's line history follows the range's own end). The chart gives it a request
 * function, a clock and what it shows (its view); the loader writes the bars into the chart's
 * state through `update`. No React and no browser APIs beyond timers, so its races are tested on
 * their own.
 */
import { barsEnd, barsRefreshFrom, mergeBars } from '../chart/bars';
import { Comparison, shiftForward } from '../chart/compare';
import { CompareBars } from '../chart/penData';
import { PenData, PenResult, readSeries } from '../chart/series';
import { finalReadDue } from '../chart/timeModel';
import { errorText } from './errors';
import { LoadCount } from './LoadCount';

/** A tag pen shown as one bar per period: what its bars are read for. */
export interface BarPen {
    id: string;
    path: string;
    /** What its bars are read for: a read for another spec is not shown for it. */
    spec: string;
    every: number;
    /** The period's unit: minute, hour, day, week or month. */
    unit: string;
    value: string;
}

/** What the chart shows now, as the bars loader reads it. */
export interface BarsView {
    chart: { start: number; end: number; live: boolean };
    /** Tag pens drawn as bars per period whose bars are needed (visible, or used by a visible calculation). */
    bars: BarPen[];
    comparisons: Comparison[];
    tz: string;
}

/** The part of the chart's state the bars loader writes. */
export interface BarsState {
    /** Bars per period, with the spec they were read for. */
    barData: Record<string, PenResult & { spec: string }>;
    /** Bar pens' bars of each comparison's earlier period (by its key), moved forward, then per pen. */
    compareBars: Record<string, Record<string, CompareBars>>;
}

export interface BarsHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    /** The time now (ms). */
    now(): number;
    view(): BarsView;
    /** The chart's state as it is now. */
    state(): BarsState;
    /** Changes the chart's state from its latest value (every update before it applied); null: no change. */
    update(fn: (s: BarsState) => Partial<BarsState> | null): void;
    mounted(): boolean;
    toast(text: string): void;
}

/** A bar read on its way: what it was read for and the range of the chart it covers. */
interface BarsRead {
    /** Its stream on the gateway: "bars" (the chart's own), "compare0bars" to "compare3bars". */
    stream: string;
    /** Its number in this load of the component (see LoadCount): a newer one of its stream replaces it. */
    seq: number;
    inputs: string;
    start: number;
    end: number;
}

/**
 * The bars a stream shows: what they were read for, the range of the chart they cover, and when
 * they were read (a comparison's moved forward by its shift, as its bars are).
 */
interface BarsDone {
    inputs: string;
    start: number;
    end: number;
    at: number;
}

type Reply = { pens?: Record<string, unknown> };

export class BarsLoader {
    constructor(private host: BarsHost, private count: LoadCount) {}

    private timer: ReturnType<typeof setTimeout> | undefined;
    /** When bars were last read. */
    at = 0;
    /** The range the chart's own bars cover (with their read on its way), and what for. */
    private cover: { start: number; end: number; key: string } | null = null;
    /** Per stream, the bar read on its way: its answer is shown while it is still there. */
    private reads: Record<string, BarsRead> = {};
    /** Per stream, what the bars shown were read for: a refresh builds on them. */
    private done: Record<string, BarsDone> = {};
    /** A bar read was asked for while an equivalent one was on its way: once that is in, the range is checked again. */
    private queued = false;
    /**
     * A read of the chart's own bars must start at or after this time (null: none is owed): the
     * final read of a fixed range after its end has settled. One on its way that started earlier
     * does not count for it; the debt stays until such a read starts, also when the read on its
     * way is waited for first.
     */
    private owed: number | null = null;
    /** The range whose bars were read once more after their last period settled (made once, also when it fails). */
    private settled: { start: number; end: number } | null = null;

    /** Another chart is on screen, or another configuration: answers on their way are dropped, nothing is built on. */
    reset(): void {
        this.reads = {};
        this.done = {};
        this.queued = false;
        this.cover = null;
        this.owed = null;
        this.settled = null;
    }

    dispose(): void {
        clearTimeout(this.timer);
    }

    /**
     * Bars are read when a pen's setting changes, when the range leaves what was read, and every
     * 30 seconds while the newest period still grows (live, or a range ending later than now).
     * `final`: the final read of a fixed range once its end has settled (finalReadDue), owed
     * until a read of the chart's own bars starts from now on.
     */
    schedule(force: boolean, final = false): void {
        if (final && this.owed === null) this.owed = this.host.now();
        // (A read still owed is forced: what was read before it does not cover it.)
        force = force || this.owed !== null;
        const { chart, bars, comparisons } = this.host.view();
        const key = this.keyOf(bars, comparisons);
        if (!bars.length) {
            this.cover = null;
            this.done = {};
            this.owed = null;
            const s = this.host.state();
            if (Object.keys(s.barData).length || Object.keys(s.compareBars).length) this.host.update(() => ({ barData: {}, compareBars: {} }));
            return;
        }
        const now = this.host.now();
        const end = chart.live ? now : Math.min(chart.end, now);
        const c = this.cover;
        // (A live chart's end moves all the time: within 30 seconds of what was read counts as read.)
        if (!force && c && c.key === key && chart.start >= c.start && end <= c.end + (chart.live ? 30_000 : 1)) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.query(), force ? 0 : 200);
    }

    /**
     * The chart's clock (every few seconds). While the latest bar period the chart shows part of is
     * still open (live, or a period ending later than now, also past a fixed range's end), the bars
     * are read again every 30 seconds; once that period's end has settled, once more
     * (finalReadDue), as the read before may have come just before it.
     */
    tick(): void {
        const now = this.host.now();
        const { chart, bars, tz } = this.host.view();
        const until = barsEnd(chart.end, bars, tz);
        if (chart.live || until > now) {
            if (now - this.at >= 30_000) this.schedule(true);
            return;
        }
        const range = { start: chart.start, end: until, live: false };
        if (finalReadDue(range, this.at || null, now, this.settled)) {
            this.settled = { start: range.start, end: range.end };
            this.schedule(true, true);
        }
    }

    /** What bars are read for: the bar pens' settings and the comparisons (each reads its own bars). */
    private keyOf(bars: BarPen[], comparisons: Comparison[]): string {
        return JSON.stringify([bars.map((p) => [p.id, p.spec]), comparisons.map((c) => [c.key, c.shift])]);
    }

    /**
     * Where a read of a stream may start, building on the bars it shows: the first period still
     * open when they were read (chart/bars.ts), when they were read for the same inputs from no
     * later than `a`, and every pen has its bars. Null: the whole range is read.
     */
    private refreshFrom(stream: string, inputs: string, a: number, kept: Array<PenData | undefined>): number | null {
        const d = this.done[stream];
        if (!d || d.inputs !== inputs || a < d.start - 1) return null;
        let from = Infinity;
        for (const k of kept) {
            const f = barsRefreshFrom(k, d.end, d.at);
            if (f === null) return null;
            from = Math.min(from, f);
        }
        return from > a ? from : null;
    }

    /**
     * The bars of the visible range, and each comparison's of its earlier range. Each is one read
     * at a time: while one for the same pens and setting covering the range is on its way (a
     * slow historian, the 30-second refresh coming again), no other starts, and its answer is
     * shown when it comes; once it is in, the range is checked again. A read whose pens,
     * setting, comparison or range changed is given up for a new one. Finished periods are not
     * read again: a refresh reads from the oldest period still open and adds that to the bars kept.
     */
    private async query(): Promise<void> {
        const { chart, bars: pens, tz, comparisons } = this.host.view();
        if (!pens.length) return;
        const start = chart.start;
        const now = this.host.now();
        const end = chart.live ? now : Math.min(chart.end, now);
        // (The gateway reads the latest period whole, past a fixed range's end up to now: while it
        // is open, the range's newest bar still grows, and any read of it on its way is as new as
        // can be. What a read covers runs to that period's end or now.)
        const lastEnd = barsEnd(end, pens, tz);
        const growing = chart.live || lastEnd > now;
        const readTo = Math.min(lastEnd, now);
        const key = this.keyOf(pens, comparisons);
        this.at = now;
        const pensKey = JSON.stringify(pens.map((p) => [p.id, p.spec]));
        // (Reads by their stream on the gateway: the chart's own, and one per comparison slot. A
        // newer read of a stream replaces the one before there, so it does here too.)
        const streams = new Set(['bars', ...comparisons.map((_, slot) => `compare${slot}bars`)]);
        for (const k of Object.keys(this.reads)) if (!streams.has(k)) delete this.reads[k];
        for (const k of Object.keys(this.done)) if (!streams.has(k)) delete this.done[k];
        const kept = new Set(comparisons.map((c) => c.key));
        if (Object.keys(this.host.state().compareBars).some((k) => !kept.has(k))) {
            this.host.update((s) => ({ compareBars: Object.fromEntries(Object.entries(s.compareBars).filter(([k]) => kept.has(k))) }));
        }
        const payload = pens.map((p) => ({ key: p.id, path: p.path, every: p.every, unit: p.unit, value: p.value }));
        const reads: Array<Promise<void>> = [];
        // A read for these inputs of the chart's range a to b, unless an equivalent one is on its way.
        const begin = (stream: string, inputs: string, a: number, b: number, run: (read: BarsRead, mine: () => boolean) => Promise<void>) => {
            const f = this.reads[stream];
            // (While a read is owed, an equivalent one on its way started before it was: its
            // answer still shows, then the owed read starts, as the debt stays until one does.)
            if (f && f.inputs === inputs && a >= f.start - 1 && (growing || b <= f.end + 1)) {
                this.queued = true;
                return;
            }
            if (stream === 'bars') this.owed = null;
            const read: BarsRead = { stream, seq: this.count.next(), inputs, start: a, end: b };
            this.reads[stream] = read;
            const mine = () => this.host.mounted() && this.reads[stream] === read;
            reads.push(run(read, mine).finally(() => {
                if (this.reads[stream] === read) delete this.reads[stream];
            }));
        };
        const ask = (read: BarsRead, a: number, b: number) => this.host.request('bars',
            { stream: read.stream, loadId: this.count.loadId, seq: read.seq, start: a, end: b, tz, pens: payload }) as Promise<Reply>;

        // The chart's own bars.
        const own = this.host.state().barData;
        const from = this.refreshFrom('bars', pensKey, start, pens.map((p) => (own[p.id]?.spec === p.spec ? own[p.id].data : undefined)));
        // (Nothing of the range still open when what is shown was read: that read came after it
        // settled, so no read is owed.)
        if (from !== null && from >= end) this.owed = null;
        if (from === null || from < end) {
            begin('bars', pensKey, start, end, async (read, mine) => {
                try {
                    const res = await ask(read, from ?? start, end);
                    if (!mine()) return;
                    this.host.update((s) => {
                        const barData: Record<string, PenResult & { spec: string }> = {};
                        for (const p of pens) {
                            const r = readSeries(res?.pens?.[p.id]);
                            const was = s.barData[p.id];
                            barData[p.id] = { ...(from !== null && r.data && was?.spec === p.spec && was.data
                                ? { data: mergeBars(was.data, r.data, from, start) } : r), spec: p.spec };
                        }
                        return { barData };
                    });
                    this.done.bars = { inputs: pensKey, start, end: readTo, at: now };
                } catch (e) {
                    if (!mine()) return;
                    this.cover = null;
                    delete this.done.bars;
                    const barData: Record<string, PenResult & { spec: string }> = {};
                    for (const p of pens) barData[p.id] = { error: { code: 'error', message: errorText(e) }, spec: p.spec };
                    this.host.update(() => ({ barData }));
                }
            });
        }
        // (What is read counts from when its read started: one still on its way, its own range.)
        const ownRead = this.reads.bars;
        if (ownRead) this.cover = { start: ownRead.start, end: ownRead.end, key };
        else if (from !== null) this.cover = { start, end, key };
        // Each comparison's bars: the same periods and value of the earlier range, moved forward
        // (read to the earlier range's own end, as a comparison's history is), kept with the
        // shift they were read for.
        comparisons.forEach((cmp, slot) => {
            const until = chart.live ? now : Math.min(chart.end, now + cmp.shift - 1000);
            const shift = cmp.shift;
            const stream = `compare${slot}bars`;
            const inputs = JSON.stringify([pensKey, cmp.key, shift, tz]);
            const shown = this.host.state().compareBars[cmp.key] ?? {};
            const cmpFrom = this.refreshFrom(stream, inputs, start, pens.map((p) => {
                const b = shown[p.id];
                return b && b.spec === p.spec && b.shift === shift ? b.data : undefined;
            }));
            if (cmpFrom !== null && cmpFrom >= until) return;
            begin(stream, inputs, start, until, async (barsRead, mine) => {
                let res: Reply | null = null;
                let failed: unknown = null;
                try {
                    res = await ask(barsRead, (cmpFrom ?? start) - shift, until - shift);
                } catch (e) {
                    failed = e;
                }
                if (!mine()) return;
                if (failed) delete this.done[stream];
                else this.done[stream] = { inputs, start, end: until, at: now + shift };
                this.host.update((s) => {
                    const read: Record<string, CompareBars> = {};
                    for (const p of pens) {
                        const r = failed ? { error: { code: 'error', message: errorText(failed) } } : readSeries(res?.pens?.[p.id]);
                        const was = s.compareBars[cmp.key]?.[p.id];
                        let data: PenData | undefined = r.data ? { ...shiftForward(r.data, shift), heldUntil: until } : undefined;
                        if (data && cmpFrom !== null && was?.data && was.spec === p.spec && was.shift === shift) {
                            data = mergeBars(was.data, data, cmpFrom, start);
                        }
                        read[p.id] = { ...(data ? { data } : { error: r.error }), spec: p.spec, shift };
                    }
                    return { compareBars: { ...s.compareBars, [cmp.key]: read } };
                });
                if (failed) this.host.toast(`The comparison (${cmp.label.toLowerCase()}) of the bars could not be loaded: ${errorText(failed)}`);
            });
        });
        if (!reads.length) return;
        await Promise.all(reads);
        if (this.queued && !Object.keys(this.reads).length && this.host.mounted()) {
            this.queued = false;
            this.schedule(false);
        }
    }
}
