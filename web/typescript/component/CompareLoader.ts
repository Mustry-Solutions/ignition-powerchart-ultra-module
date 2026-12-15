/**
 * Loads each comparison's earlier history (the same tag pens, shifted by a day, a week, ...; or one
 * period of a condition, for Chain View and Capsule Time, on its own range and width) beside
 * the chart's own history, which is HistoryLoader's: its reads, what each read covers, and the read
 * again of pens that did not come through. HistoryLoader decides when the chart reads; this class
 * decides, for each comparison, whether what it covers still fits the chart. They share one
 * LoadCount, so a series names its read by its number alone. No React and no browser APIs beyond
 * timers.
 */
import { compareTooCoarse, planFor } from '../chart/aggregation';
import { Comparison, shiftForward } from '../chart/compare';
import { PenData, readSeries } from '../chart/series';
import { backoff, codeOf, errorText, TRANSIENT } from './errors';
import type { LoaderState, LoaderView } from './HistoryLoader';
import { LoadCount } from './LoadCount';

/** The range a comparison's read covers, as the chart shows it, what for and how it was read. */
interface CompareCover {
    /** What it was read for (see keyOf). */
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

/** How often a period read only up to now is read again (tick), as a range ending later than now is (PowerChartUltra's clock). */
const TICK_MS = 30_000;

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
    /** When its last read started (Date.now()): a period read only up to now is read again a while after (tick). */
    readAt?: number;
}

export interface CompareHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    view(): LoaderView;
    state(): Pick<LoaderState, 'compare'>;
    /** As LoaderHost.update, for the comparisons' part of the chart's state. */
    update(fn: (s: Pick<LoaderState, 'compare'>) => Partial<LoaderState> | null): void;
    generation(): number;
    mounted(): boolean;
    penName(id: string): string;
    toast(text: string): void;
    /** The pens of the chart's history read now (HistoryLoader's key): what a comparison is read for. */
    pensKey(): string;
    /** A read again owed is due: the chart decides whether the cover still fits (HistoryLoader.schedule). */
    due(): void;
}

export class CompareLoader {
    constructor(private host: CompareHost, private count: LoadCount) {}

    /** Each comparison's read and cover, by its place on the chart. */
    private slots: Record<number, CompareSlot> = {};

    /** Another chart is on screen: every read and cover goes, and the replies on their way are dropped. */
    reset(): void {
        // (A number of its own, as before the split: a series names its read by its number alone.)
        this.count.next();
        this.forget(0);
    }

    dispose(): void {
        this.forget(0);
    }

    /** What a comparison was read for: the pens, the comparison, its shift and range, and the zone. */
    private keyOf(key: string, cmp: Comparison): string {
        // (Not its width: a zoom reads again only when what it holds is too coarse, compareTooCoarse.)
        return JSON.stringify([key, cmp.key, cmp.shift, cmp.range ?? null, this.host.view().tz]);
    }

    /** Where a comparison lands on the chart and how wide it is drawn: its own range, else the chart's. */
    private placeOf(cmp: Comparison, end: number): { start: number; end: number; width: number } {
        const v = this.host.view();
        return cmp.range ? { start: cmp.range.start, end: cmp.range.end, width: cmp.width ?? v.width } : { start: v.chart.start, end, width: v.width };
    }

    /** Every 30 s at most, a period of its own (a capsule, a reference period) read only up to now, ending later: read again, so it fills in as its time comes, whatever the chart's own range does (the chart's clock, PowerChartUltra). */
    tick(now: number): void {
        this.host.view().comparisons.forEach((cmp, slot) => {
            const s = this.slots[slot];
            if (!cmp.range || !s || s.reading || s.retry || !s.cover || s.cover.end >= cmp.range.end) return;
            if (now - (s.readAt ?? 0) >= TICK_MS) this.read(cmp, slot);
        });
    }

    /** Every comparison's earlier history, each its own read (and stream on the gateway). */
    readAll(): void {
        const list = this.host.view().comparisons;
        list.forEach((cmp, slot) => this.read(cmp, slot));
        this.drop(list.length);
    }

    /**
     * The chart's own history is there (or on its way) up to `end`: each comparison is read again
     * when the visible range leaves what it was read for (Back, Reset, a pan), as a live chart moves
     * past its look-ahead, when a zoom into an aggregated comparison wants finer data, and for its
     * pens owed once their wait is over.
     */
    follow(end: number): void {
        const { chart, comparisons } = this.host.view();
        const key = this.host.pensKey();
        // (Past its cover by at most a minute: a comparison read without look-ahead, at the
        // configured range limit, is not left behind for long.)
        const slack = chart.live ? Math.min((chart.end - chart.start) / 50, 60_000) : 1;
        comparisons.forEach((cmp, slot) => {
            const readKey = this.keyOf(key, cmp);
            const at = this.placeOf(cmp, end);
            // A period's full range is in readKey. Only tick extends a matching read capped at now.
            const fits = (c: CompareCover | null | undefined) => !!c && c.readKey === readKey && at.start >= c.start - 1
                && (cmp.range !== undefined || at.end <= c.end + slack) && !compareTooCoarse(c, at.start, at.end, at.width);
            const s = this.slots[slot];
            // A read on its way for the range: nothing more. Another range: read anew.
            if (s?.reading) {
                if (!fits(s.reading.cover)) this.read(cmp, slot);
            } else if (s && fits(s.cover)) {
                // Pens that did not come through are read again alone, once their wait is over.
                if (s.owed.length && !s.retry) this.read(cmp, slot, s.owed);
            } else {
                this.read(cmp, slot);
            }
        });
        this.drop(comparisons.length);
    }

    /** Forgets comparison slots no longer used, and their earlier data once none is. */
    private drop(used: number) {
        this.forget(used);
        if (!used && Object.keys(this.host.state().compare).length) this.host.update(() => ({ compare: {} }));
    }

    /** The slots from `used` on: their replies on the way are dropped, their reads again owed too. */
    private forget(used: number) {
        for (const [slot, s] of Object.entries(this.slots)) {
            if (Number(slot) < used) continue;
            if (s.retry) clearTimeout(s.retry);
            delete this.slots[Number(slot)];
        }
    }

    /**
     * Tag pens' history one comparison earlier. Its own read, so a live chart can extend it. `only`:
     * a read again of these pens alone over what the slot covers (see CompareSlot.owed).
     */
    private async read(cmp: Comparison, slot: number, only?: string[]): Promise<void> {
        const { chart, pens: all, width, maxRange } = this.host.view();
        const gen = this.host.generation();
        const s = (this.slots[slot] ||= { reading: null, cover: null, owed: [], retry: null, failures: 0 });
        s.readAt = Date.now();
        // (This read is the read again owed, if one was.)
        if (s.retry) clearTimeout(s.retry);
        s.retry = null;
        const shift = cmp.shift;
        const again = only && s.cover ? s.cover : null;
        const pens = again ? all.filter((p) => only!.includes(p.id)) : all;
        let cover: CompareCover;
        if (again) {
            cover = again;
        } else if (cmp.range) {
            // A condition's period: its own range, read whole at its own width (raw when that fits).
            const plan = planFor(cmp.width ?? width, all.length);
            cover = { readKey: this.keyOf(this.host.pensKey(), cmp), start: cmp.range.start, end: Math.min(cmp.range.end, Date.now() + cmp.shift),
                aggregated: false, width: cmp.width ?? width, rawLimit: plan.rawLimit, buckets: plan.buckets };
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
            cover = { readKey: this.keyOf(this.host.pensKey(), cmp), start: chart.start, end: end + ahead, aggregated: false, width,
                rawLimit: plan.rawLimit, buckets: plan.buckets };
        }
        const read: CompareRead = { key: cmp.key, seq: -1, shift, cover, only: !!again, buffer: {}, errors: [], transient: new Set() };
        // (An earlier period that has not started yet either, such as the hour before 14:00 to 16:00
        // at noon, has nothing stored: empty, read once it has.)
        if (!pens.length || cover.end <= cover.start) {
            s.reading = null;
            s.cover = cover;
            s.owed = [];
            if (!again && this.host.state().compare[cmp.key]) this.host.update((st) => ({ compare: { ...st.compare, [cmp.key]: { shift, pens: {} } } }));
            return;
        }
        s.reading = read;
        const seq = this.count.next();
        read.seq = seq;
        const mine = () => this.host.mounted() && this.slots[slot] === s && s.reading === read && gen === this.host.generation();
        try {
            await this.host.request('history', {
                stream: `compare${slot}`, loadId: this.count.loadId, seq, start: cover.start - shift, end: cover.end - shift,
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
            const at = next && this.placeOf(next, v2.chart.live ? Date.now() : Math.min(v2.chart.end, Date.now()));
            // (A capsule's read too: a zoom in a view of a condition sizes it anew.)
            if (next && at && next.key === cmp.key && compareTooCoarse(s.cover, at.start, at.end, at.width)) {
                this.read(next, slot);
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
            // (Through the chart's schedule: the comparison read again alone while its cover still fits the chart, else anew.)
            if (this.host.mounted() && this.slots[slot] === s && gen === this.host.generation()) this.host.due();
        }, wait);
    }

    /** One pen's earlier history of a comparison read on its way; false: the series is no comparison's. */
    onSeries(seq: number, key: string, raw: unknown): boolean {
        const cmp = Object.values(this.slots).find((x) => x.reading?.seq === seq)?.reading;
        if (!cmp) return false;
        const r = readSeries(raw);
        if (r.data) cmp.buffer[key] = shiftForward(r.data, cmp.shift);
        else if (r.error && TRANSIENT.includes(r.error.code ?? '')) cmp.transient.add(key);
        else if (r.error && r.error.code !== 'stale') cmp.errors.push(key);
        return true;
    }
}
