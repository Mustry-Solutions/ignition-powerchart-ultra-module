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
import { abandon, arrived, asking, ended, monoNow, PenLoads, queryMsOf, refreshed } from '../chart/loadTimes';
import { barsEnd, barsRefreshFrom, mergeBars } from '../chart/bars';
import { Comparison, shiftForward } from '../chart/compare';
import { CompareBars } from '../chart/penData';
import { emptyData, PenData, PenResult, readSeries } from '../chart/series';
import { finalReadDue } from '../chart/timeModel';
import { backoff, codeOf, errorText, TRANSIENT } from './errors';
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
    liveDelivery?: 'batched' | 'responsive';
    comparisons: Comparison[];
    tz: string;
}

/** The part of the chart's state the bars loader writes. */
export interface BarsState {
    /** Bars per period, with the spec they were read for. */
    barData: Record<string, PenResult & { spec: string }>;
    /** Bar pens' bars of each comparison's earlier period (by its key), moved forward, then per pen. */
    compareBars: Record<string, Record<string, CompareBars>>;
    /** Each pen's load: its spinner and the times of its last read (chart/loadTimes.ts), history pens' too. */
    loads?: PenLoads;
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
    /** A read again of some pens that did not come through (see Owed): no read of the stream's every pen counts on it. */
    only: boolean;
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

/**
 * A stream's pens whose bars did not come through this time (TRANSIENT: the gateway busy, the
 * historian or the gateway not answering in time, for the pen or the whole read): read again
 * alone after the backoff, over the same range, while the chart still shows what they were read
 * for; the bars of the stream's other pens stay as they came. Else the stream is read anew.
 */
interface Owed {
    pens: string[];
    /** What the read that owed them was for (its stream's inputs), and the chart's range then. */
    inputs: string;
    chart: { start: number; end: number; live: boolean };
    /** The same read of these pens alone. */
    again(only: string[]): Promise<void> | null;
    timer: ReturnType<typeof setTimeout> | null;
}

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
    /** Per stream, its pens that did not come through, read again after the backoff. */
    private owedPens: Record<string, Owed> = {};
    /** Per stream, reads in a row with pens that did not come through, for the backoff. */
    private failures: Record<string, number> = {};

    /** Another chart is on screen, or another configuration: answers on their way are dropped, nothing is built on. */
    reset(): void {
        this.reads = {};
        this.done = {};
        this.queued = false;
        this.cover = null;
        this.owed = null;
        this.settled = null;
        for (const k of Object.keys(this.owedPens)) this.forgive(k);
        this.failures = {};
    }

    dispose(): void {
        clearTimeout(this.timer);
        for (const k of Object.keys(this.owedPens)) this.forgive(k);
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
        const { chart, bars, liveDelivery } = this.host.view();
        const comparisons = this.comparisons();
        const key = this.keyOf(bars, comparisons);
        if (!bars.length) {
            // (A read on its way is given up: its bars would show for no bar pen, its pens stop spinning.)
            this.cover = null;
            const dropped = 'bars' in this.reads;
            this.reads = {};
            this.giveUpLoads(dropped);
            this.done = {};
            this.owed = null;
            for (const k of Object.keys(this.owedPens)) this.forgive(k);
            const s = this.host.state();
            if (Object.keys(s.barData).length || Object.keys(s.compareBars).length) this.host.update(() => ({ barData: {}, compareBars: {} }));
            return;
        }
        const now = this.host.now();
        const end = chart.live ? now : Math.min(chart.end, now);
        const c = this.cover;
        // (A live chart's end moves all the time: within 30 seconds of what was read counts as read.)
        if (!force && c && c.key === key && chart.start >= c.start && end <= c.end + (chart.live ? 30_000 : 1)) return;
        // Keep a pending read due while responsive live batches advance the edge.
        if (liveDelivery === 'responsive' && chart.live && this.timer && !force) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.query();
        }, force ? 0 : 200);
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

    /** The comparisons that read bars: a day, week or year back and times given; never a condition's period. */
    private comparisons(): Comparison[] {
        return this.host.view().comparisons.filter((c) => !c.range);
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

    /** A stream's pens no longer owed: a read of all of them started, or the chart changed. */
    private forgive(stream: string): void {
        const o = this.owedPens[stream];
        if (o?.timer) clearTimeout(o.timer);
        delete this.owedPens[stream];
    }

    /**
     * After a read of a stream: its pens that did not come through are read again after the
     * backoff (10 s, then twice as long each time, up to a minute), the others counted as read.
     */
    private owe(stream: string, pens: string[], o: Omit<Owed, 'pens' | 'timer'>): void {
        this.forgive(stream);
        if (!pens.length) {
            this.failures[stream] = 0;
            return;
        }
        const failures = this.failures[stream] ?? 0;
        this.failures[stream] = failures + 1;
        const owed: Owed = { ...o, pens, timer: null };
        owed.timer = setTimeout(() => {
            owed.timer = null;
            if (this.owedPens[stream] === owed) this.retry(stream, owed);
        }, backoff(failures));
        this.owedPens[stream] = owed;
    }

    /**
     * The read again of a stream's pens that did not come through: those pens alone over the same
     * range while the chart shows the same range for the same inputs, else the bars read anew.
     */
    private retry(stream: string, owed: Owed): void {
        if (!this.host.mounted()) return;
        const { chart, bars: pens, tz } = this.host.view();
        const comparisons = this.comparisons();
        const pensKey = JSON.stringify(pens.map((p) => [p.id, p.spec]));
        const slot = stream === 'bars' ? -1 : Number(stream.slice('compare'.length, -'bars'.length));
        const cmp = comparisons[slot];
        const inputs = slot < 0 ? pensKey : cmp ? JSON.stringify([pensKey, cmp.key, cmp.shift, tz]) : null;
        const same = inputs === owed.inputs && chart.start === owed.chart.start && chart.end === owed.chart.end
            && chart.live === owed.chart.live;
        if (same) {
            void owed.again(owed.pens);
            return;
        }
        // (What the stream's bars shown were read for was left as it was: the read anew builds on
        // it only where those pens' bars are kept, and reads their open periods again.)
        this.forgive(stream);
        this.schedule(true);
    }

    /**
     * A read for these inputs of the chart's range a to b, unless an equivalent one is on its way
     * (null). `only`: a read again of some pens, which never stands for a read of them all.
     */
    private begin(stream: string, inputs: string, a: number, b: number, growing: boolean, only: boolean,
        run: (read: BarsRead, mine: () => boolean) => Promise<void>): Promise<void> | null {
        const f = this.reads[stream];
        // (While a read is owed, an equivalent one on its way started before it was: its
        // answer still shows, then the owed read starts, as the debt stays until one does.)
        if (f && !f.only && f.inputs === inputs && a >= f.start - 1 && (growing || b <= f.end + 1)) {
            this.queued = true;
            return null;
        }
        if (!only) {
            if (stream === 'bars') this.owed = null;
            this.forgive(stream);
        }
        const read: BarsRead = { stream, seq: this.count.next(), inputs, start: a, end: b, only };
        this.reads[stream] = read;
        const mine = () => this.host.mounted() && this.reads[stream] === read;
        return run(read, mine).finally(() => {
            if (this.reads[stream] === read) delete this.reads[stream];
        });
    }

    /**
     * The chart's own bars read on its way given up: its pens stop spinning. No update when none
     * did and no read was `dropped` just now: schedule runs from the chart's componentDidUpdate
     * whenever its `chart` is another object, and while an update of another lane waits (a gateway
     * event's), React replays a functional update of the chart on each sync render, a new `chart`
     * every time: any update asked there, one that changes nothing too, renders again, and the
     * chart looped until React stopped it (error #185, in the brush and sync e2e tests). (A read
     * dropped updates whatever the state shows: its spinners may be in an update not yet applied.)
     */
    private giveUpLoads(dropped = false): void {
        const was = this.host.state().loads ?? {};
        if (!dropped && abandon(was, 'b') === was) return;
        this.host.update((s) => ({ loads: abandon(s.loads ?? {}, 'b') }));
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
        const { chart, bars: pens, tz } = this.host.view();
        const comparisons = this.comparisons();
        // (No bar pens since this read was scheduled, with no schedule since: nothing is read, and a
        // read on its way still lands, its bars and its pens' times with it; the next schedule without
        // bar pens gives it up. A calculation's input needed as bars only while its editor is open
        // keeps its bars for when the editor opens again, which reads no bars.)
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
        for (const k of Object.keys(this.owedPens)) if (!streams.has(k)) this.forgive(k);
        const kept = new Set(comparisons.map((c) => c.key));
        if (Object.keys(this.host.state().compareBars).some((k) => !kept.has(k))) {
            this.host.update((s) => ({ compareBars: Object.fromEntries(Object.entries(s.compareBars).filter(([k]) => kept.has(k))) }));
        }
        const reads: Array<Promise<void>> = [];
        const ask = (read: BarsRead, a: number, b: number, asked: BarPen[]) => this.host.request('bars', {
            stream: read.stream, loadId: this.count.loadId, seq: read.seq, start: a, end: b, tz,
            pens: asked.map((p) => ({ key: p.id, path: p.path, every: p.every, unit: p.unit, value: p.value }))
        }) as Promise<Reply>;
        // The pens a read asks (`only`: some again), and those of them that did not come through.
        const askedOf = (only: string[] | null) => (only ? pens.filter((p) => only.includes(p.id)) : pens);
        const owedOf = (asked: BarPen[], res: Reply | null, failed: unknown) => (failed
            ? (TRANSIENT.includes(codeOf(failed)) ? asked.map((p) => p.id) : [])
            : asked.filter((p) => TRANSIENT.includes(readSeries(res?.pens?.[p.id]).error?.code ?? '')).map((p) => p.id));
        const range = { start: chart.start, end: chart.end, live: chart.live };
        // (A stream's range wholly after now, 14:00 to 16:00 at noon, has nothing stored yet: its
        // bars are empty, nothing is read, and a read of it on its way is dropped; the bars' clock
        // reads it every 30 seconds until it has started.)
        const notYet = (stream: string) => {
            const dropped = stream in this.reads;
            delete this.reads[stream];
            delete this.done[stream];
            this.forgive(stream);
            if (stream === 'bars') this.giveUpLoads(dropped);
        };

        // The chart's own bars.
        if (end <= start) {
            notYet('bars');
            this.owed = null;
            this.cover = { start, end: start, key };
            this.host.update(() => ({ barData: Object.fromEntries(pens.map((p) => [p.id, { data: emptyData(), spec: p.spec }])) }));
        }
        const own = this.host.state().barData;
        const from = this.refreshFrom('bars', pensKey, start, pens.map((p) => (own[p.id]?.spec === p.spec ? own[p.id].data : undefined)));
        // (Nothing of the range still open when what is shown was read: that read came after it
        // settled, so no read is owed.)
        if (from !== null && from >= end) this.owed = null;
        const readOwn = (only: string[] | null): Promise<void> | null => this.begin('bars', pensKey, start, end, growing, only !== null,
            async (read, mine) => {
                const asked = askedOf(only);
                let res: Reply | null = null;
                let failed: unknown = null;
                // (Each pen's spinner is this read's until its bars come, or another read takes it
                // over; the read it replaces is given up, so its pens no longer wait for it.)
                const by = `b${read.seq}`;
                const ids = asked.map((p) => p.id);
                this.host.update((s) => ({ loads: asking(abandon(s.loads ?? {}, 'b'), asked, by) }));
                const at = monoNow();
                try {
                    res = await ask(read, from ?? start, end, asked);
                } catch (e) {
                    failed = e;
                }
                const total = monoNow() - at;
                // (A refresh of the periods still open, whatever came of it, keeps the times of the read of
                // the whole: its bars stay on screen.)
                const done = (loads: PenLoads) => (from !== null ? ids.reduce((l, id) => refreshed(l, id, by), loads) : ended(loads, ids, by));
                // (A read given up meanwhile stops its spinners, and says no times: its bars are not shown.)
                if (!mine()) {
                    if (this.host.mounted()) this.host.update((s) => ({ loads: done(s.loads ?? {}) }));
                    return;
                }
                const owed = owedOf(asked, res, failed);
                this.host.update((s) => {
                    let loads = s.loads ?? {};
                    if (!failed && from === null) {
                        for (const id of ids) {
                            const raw = res?.pens?.[id];
                            if (readSeries(raw).data) loads = arrived(loads, id, by, total, queryMsOf(raw));
                        }
                    }
                    return { loads: done(loads) };
                });
                this.host.update((s) => {
                    // (A read again of some pens leaves the others' bars as they are.)
                    const barData: Record<string, PenResult & { spec: string }> = only ? { ...s.barData } : {};
                    for (const p of asked) {
                        const was = s.barData[p.id];
                        // (The finished bars a refresh builds on: kept for a pen read again later.)
                        const kept = from !== null && was?.spec === p.spec ? was.data : undefined;
                        const r: PenResult = failed ? { error: { code: codeOf(failed) || 'error', message: errorText(failed) } }
                            : readSeries(res?.pens?.[p.id]);
                        barData[p.id] = { ...(r.data && kept ? { data: mergeBars(kept, r.data, from!, start) }
                            : kept && owed.includes(p.id) ? { data: kept } : r), spec: p.spec };
                    }
                    return { barData };
                });
                if (failed && !owed.length && !only) {
                    this.cover = null;
                    delete this.done.bars;
                } else if (!owed.length) {
                    this.done.bars = { inputs: pensKey, start, end: readTo, at: now };
                }
                // (A read whose pens did not come through leaves what the bars shown were read for:
                // a refresh builds on the older read, so it reads the pens' open periods again.)
                this.owe('bars', owed, { inputs: pensKey, chart: range, again: readOwn });
            });
        if (end > start && (from === null || from < end)) {
            const r = readOwn(null);
            if (r) reads.push(r);
        }
        // (What is read counts from when its read started: one still on its way, its own range.)
        const ownRead = this.reads.bars;
        if (ownRead) this.cover = { start: ownRead.start, end: ownRead.end, key };
        else if (from !== null && end > start) this.cover = { start, end, key };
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
            if (until <= start) {
                notYet(stream);
                this.host.update((s) => ({ compareBars: { ...s.compareBars,
                    [cmp.key]: Object.fromEntries(pens.map((p) => [p.id, { data: emptyData(), spec: p.spec, shift }])) } }));
                return;
            }
            if (cmpFrom !== null && cmpFrom >= until) return;
            const readCmp = (only: string[] | null): Promise<void> | null => this.begin(stream, inputs, start, until, growing, only !== null,
                async (barsRead, mine) => {
                    const asked = askedOf(only);
                    let res: Reply | null = null;
                    let failed: unknown = null;
                    try {
                        res = await ask(barsRead, (cmpFrom ?? start) - shift, until - shift, asked);
                    } catch (e) {
                        failed = e;
                    }
                    if (!mine()) return;
                    const owed = owedOf(asked, res, failed);
                    if (failed && !owed.length && !only) delete this.done[stream];
                    else if (!owed.length) this.done[stream] = { inputs, start, end: until, at: now + shift };
                    this.host.update((s) => {
                        const read: Record<string, CompareBars> = only ? { ...s.compareBars[cmp.key] } : {};
                        for (const p of asked) {
                            const r = failed ? { error: { code: codeOf(failed) || 'error', message: errorText(failed) } } : readSeries(res?.pens?.[p.id]);
                            const was = s.compareBars[cmp.key]?.[p.id];
                            const kept = cmpFrom !== null && was?.data && was.spec === p.spec && was.shift === shift ? was.data : undefined;
                            let data: PenData | undefined = r.data ? { ...shiftForward(r.data, shift), heldUntil: until } : undefined;
                            if (data && kept) data = mergeBars(kept, data, cmpFrom!, start);
                            else if (!data && kept && owed.includes(p.id)) data = kept;
                            read[p.id] = { ...(data ? { data } : { error: r.error }), spec: p.spec, shift };
                        }
                        return { compareBars: { ...s.compareBars, [cmp.key]: read } };
                    });
                    // (Said once for a read that did not come through, which is tried again.)
                    const first = !this.failures[stream];
                    if (failed && (!owed.length || first)) {
                        this.host.toast(`The comparison (${cmp.label.toLowerCase()}) of the bars could not be loaded: ${errorText(failed)}`
                            + `${owed.length ? ' Trying again.' : ''}`);
                    }
                    this.owe(stream, owed, { inputs, chart: range, again: readCmp });
                });
            const r = readCmp(null);
            if (r) reads.push(r);
        });
        if (!reads.length) return;
        await Promise.all(reads);
        if (this.queued && !Object.keys(this.reads).length && this.host.mounted()) {
            this.queued = false;
            this.schedule(false);
        }
    }
}
