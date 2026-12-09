/**
 * A chart's link to the other charts of its page: its sync group (the time, zoom history, x-traces,
 * range brushes and the pointer's time, see chart/sync.ts) and a Time Range component it follows through its
 * range prop, whose value it writes back when its time changes otherwise. It keeps what it last
 * shared and took, so a change is told once and never echoed back, and the range a chart shows
 * cut to its own maximum range (the clip) beside the range it stands for. The chart gives it its
 * props and state (a host); no React, so it is tested on its own.
 */
import { Brush, ChartState } from '../chart/state';
import {
    brushesKey, Clip, clipOf, clipShown, followTime, fullTime, joinPlan, RangeSource, rangeSources, SharedTime, SyncMember, syncGroups, timeKey,
    tracesKey
} from '../chart/sync';
import { adaptOnScreen, AdaptedChart, ChartLimits, RangeHistory } from '../chart/timeModel';
import { BoundRange, boundRange, boundZone, fixedBound, RangeExpr } from '../chart/timeRange';

/** The part of the chart's state the link reads and writes. */
export interface SyncState {
    chart: ChartState;
    history: RangeHistory;
    /** The time the pointer is at on this chart. */
    hoverT: number | null;
    /** The time another chart of the group is pointed at. */
    groupHoverT: number | null;
}

export interface SyncHost {
    /** display "clean": a dashboard tile, which draws no range brushes, so neither brings nor takes them. */
    props(): { syncGroup: string; range: BoundRange; display?: 'full' | 'clean' };
    /** The page the chart is on: groups and Time Range components are per page. */
    pageScope(): object;
    mounted(): boolean;
    /** The chart has started. */
    ready(): boolean;
    state(): SyncState;
    /** Changes the chart's state from its latest value; null: no change. */
    update(fn: (s: SyncState) => Partial<SyncState> | null): void;
    now(): number;
    /** The configuration's longest range (Infinity: no limit). */
    maxRange(): number;
    tz(): string;
    /** Moves the chart to a range (its time picker's pick, here a bound range's), and returns the chart. */
    pick(start: number, end: number, live: boolean, expr?: RangeExpr): ChartState;
}

export class SyncLink {
    constructor(private host: SyncHost) {}

    private group: { scope: object; name: string } | null = null;
    /**
     * The range this chart shows cut to its own maximum range, with the range it stands for
     * (the group's, or a bound range's): shared and kept in the zoom history whole.
     */
    private clip: Clip | null = null;
    /** The time, zoom history and traces last shared with the group or taken from it. */
    private sharedKey = '';
    private sharedHistory: RangeHistory | null = null;
    private sharedTraces = '';
    private sharedBrushes = '';
    private member: SyncMember = {
        time: (t, history) => this.onGroupTime(t, history),
        traces: (traces) => this.onGroupTraces(traces),
        brushes: (brushes) => this.onGroupBrushes(brushes),
        hover: (t) => {
            if (this.host.mounted() && t !== this.host.state().groupHoverT) this.host.update(() => ({ groupHoverT: t }));
        }
    };

    /** The range prop last followed, so each change of it moves the chart once. */
    private followed = '';
    /** The time the range prop last moved this chart to, and the time last written back to its Time Range. */
    private rangeKey = '';
    private reflectedKey = '';
    /**
     * The range prop as it was before each time this chart wrote its time back, until the last one
     * written comes back: a late copy of any of them is ignored (they arrive in order).
     */
    private staleRanges: string[] = [];
    private rangeSource: RangeSource | null = null;
    /**
     * The expression last taken from the group or brought back from the zoom history, with the zone
     * it is worked out in there (the sharing chart's, the one it was kept with): while the chart
     * keeps that expression, it moves it on in that zone.
     */
    private taken: { expr: RangeExpr; zone: string } | null = null;

    // ----- the range shown and the range it stands for -----

    /** The range a chart stands for in its group: the group's whole range while it shows a cut of it. */
    fullOf(c: ChartState): SharedTime {
        return fullTime(c, this.clip, this.zoneOf(c));
    }

    /** The chart now shows `chart`, standing for `full` (cut to its maximum range, or null: all of it). */
    clipTo(chart: ChartState, full: SharedTime | null): void {
        this.clip = full ? clipOf(chart, full) : null;
    }

    /**
     * The chart now shows a range from its zoom history (Back, Reset): `chart`, standing for `full`
     * (timeModel.restore), whose expression goes on in the zone it was kept with.
     */
    restored(chart: ChartState, full: SharedTime): void {
        this.clipTo(chart, full);
        this.taken = chart.expr && full.zone ? { expr: chart.expr, zone: full.zone } : null;
    }

    /**
     * The chart on screen under limits changed in place (its configuration's): cut only when it no
     * longer fits (adaptOnScreen, null: it fits). Cut to a shorter maximum range, it still stands
     * for the range it stood for (its group's, a bound Time Range's, its own), so the group and the
     * Time Range keep their range and only this chart shows less. Worked out from the chart then on
     * screen (from a state update: it may run twice, with the same outcome).
     */
    onLimits(chart: ChartState, limits: ChartLimits, now: number): AdaptedChart | null {
        const cut = adaptOnScreen(chart, limits, now);
        if (cut && cut.cutSpan !== null) this.clipTo(cut.state, this.fullOf(chart));
        return cut;
    }

    /** The range shown is cut to the configuration's maximum range (the group's or the Time Range's is longer). */
    limited(chart: ChartState): boolean {
        return clipShown(chart, this.clip);
    }

    // ----- the sync group -----

    /**
     * Joins the chart's sync group (once it is ready, and when the prop changes). A chart that
     * follows a range prop (a Time Range component) moves the group to its range; any other
     * takes on the group's time. Either takes the traces pinned in the group, when the group
     * has charts already.
     */
    join(): void {
        this.leave();
        const p = this.host.props();
        const name = p.syncGroup;
        if (!name) return;
        const scope = this.host.pageScope();
        this.group = { scope, name };
        const g = syncGroups.join(scope, name, this.member);
        const plan = joinPlan(g, Object.keys(p.range ?? {}).length > 0);
        if (plan.traces === 'take') {
            // (Marked as shared at once: what this chart had pinned is not told to the group meanwhile.)
            this.sharedTraces = tracesKey(g.traces ?? []);
            this.sharedBrushes = brushesKey(g.brushes ?? []);
            this.onGroupTraces(g.traces ?? []);
            if (!this.tile()) this.onGroupBrushes(g.brushes ?? []);
        } else {
            this.sharedTraces = '\u0000';
            this.sharedBrushes = '\u0000';
        }
        if (plan.time === 'take') {
            this.onGroupTime(g.time!, g.history);
        } else {
            this.sharedKey = '';
        }
        // (What it takes is set by state updates still to come: only what it brings is shared now.)
        this.share({ time: plan.time === 'bring', traces: plan.traces === 'bring' });
    }

    leave(): void {
        const g = this.group;
        if (!g) return;
        if (this.host.state().hoverT !== null) syncGroups.shareHover(g.scope, g.name, this.member, null);
        syncGroups.leave(g.scope, g.name, this.member);
        this.group = null;
        if (this.host.mounted() && this.host.state().groupHoverT !== null) this.host.update(() => ({ groupHoverT: null }));
    }

    /**
     * Tells the group when this chart's time, zoom history, traces or brushes changed (by the user, a
     * link, a saved chart, a range prop), not when the clock moved a live range on.
     */
    share(what = { time: true, traces: true }): void {
        const g = this.group;
        if (!g || !this.host.ready()) return;
        const { chart, history } = this.host.state();
        const t = this.fullOf(chart);
        const key = timeKey(t);
        if (what.time && (key !== this.sharedKey || history !== this.sharedHistory)) {
            this.sharedKey = key;
            this.sharedHistory = history;
            syncGroups.shareTime(g.scope, g.name, this.member, t, history);
        }
        const traces = tracesKey(chart.traces);
        if (what.traces && traces !== this.sharedTraces) {
            this.sharedTraces = traces;
            syncGroups.shareTraces(g.scope, g.name, this.member, chart.traces);
        }
        // (The brushes go with the traces.)
        const brushes = brushesKey(chart.brushes);
        if (what.traces && !this.tile() && brushes !== this.sharedBrushes) {
            this.sharedBrushes = brushes;
            syncGroups.shareBrushes(g.scope, g.name, this.member, chart.brushes ?? []);
        }
    }

    /** The pointer is at a time on this chart (null: it left): the group's other charts show it too. */
    hover(t: number | null): void {
        const g = this.group;
        if (g) syncGroups.shareHover(g.scope, g.name, this.member, t);
    }

    /** Another chart of the group changed the time: this one shows it too, with its zoom history. */
    private onGroupTime(t: SharedTime, history: RangeHistory | null) {
        if (!this.host.mounted() || !this.host.ready()) return;
        this.host.update((s) => {
            const chart = followTime(s.chart, t, this.host.now(), this.host.maxRange());
            const h = history ?? s.history;
            this.clip = clipOf(chart, t);
            // (The expression means what it means on the chart that shared it: its zone comes along.)
            this.taken = chart.expr && t.zone ? { expr: chart.expr, zone: t.zone } : null;
            // (Taken from the group, so not shared back to it.)
            this.sharedKey = timeKey(this.fullOf(chart));
            this.sharedHistory = h;
            return chart === s.chart && h === s.history ? null : { chart, history: h };
        });
    }

    private onGroupTraces(traces: number[]) {
        if (!this.host.mounted() || !this.host.ready()) return;
        this.host.update((s) => {
            this.sharedTraces = tracesKey(traces);
            return tracesKey(s.chart.traces) === this.sharedTraces ? null : { chart: { ...s.chart, traces: [...traces] } };
        });
    }

    /** A dashboard tile: no range brushes of its own, none taken (a saved chart's it shows stay out of the group). */
    private tile(): boolean {
        return this.host.props().display === 'clean';
    }

    private onGroupBrushes(brushes: Brush[]) {
        if (!this.host.mounted() || !this.host.ready() || this.tile()) return;
        this.host.update((s) => {
            this.sharedBrushes = brushesKey(brushes);
            if (brushesKey(s.chart.brushes) === this.sharedBrushes) return null;
            const { brushes: _gone, ...rest } = s.chart;
            void _gone;
            return { chart: brushes.length ? { ...rest, brushes: brushes.map((b) => ({ ...b })) } : rest };
        });
    }

    // ----- a Time Range component -----

    /**
     * A chart bound to a Time Range component writes its time back to it when that time changes
     * otherwise (a zoom, pan, Back, a range picked, the group's time): the Time Range then says
     * what the charts show, and so do its start and end. Its From and To come back as the range
     * prop, which is then no change.
     */
    reflect(prevChart: ChartState): void {
        const r = this.host.props().range;
        if (!r || !(r.from || r.to)) return;
        const t = this.fullOf(this.host.state().chart);
        const key = timeKey(t);
        if (key === this.reflectedKey) return;
        // (The Time Range's own time, or no change at all, such as the clock moving a live range on.)
        if (key === this.rangeKey || key === timeKey(this.fullOf(prevChart))) return;
        // (Only to the Time Range the range prop names: one that only shows the same From and To is another's.)
        const scope = this.host.pageScope();
        if (!this.rangeSource || this.rangeSource.id !== r.source || !rangeSources.has(scope, this.rangeSource)) {
            this.rangeSource = rangeSources.find(scope, r.source);
        }
        if (!this.rangeSource) return;
        this.reflectedKey = key;
        const w = this.rangeSource.reflect(t);
        // (The value comes back with the zone the Time Range wrote: an expression's own, so Today
        // in Brussels stays that on a picker in UTC.)
        const next = this.keyOf({ from: w.from, to: w.to, timeZone: w.timeZone ?? r.timeZone, source: r.source, start: t.start, end: t.end });
        // (A value the Time Range wrote before, still on its way through the binding, is no new pick:
        // it is left alone until the one written now comes back.)
        if (next !== this.followed) this.staleRanges.push(this.followed);
        this.followed = next;
        this.rangeKey = key;
    }

    /**
     * The Time Range a range prop came from: the one on the page whose id it names (`source`).
     * Null when it names none on the page: the range is the view's own (a fixed range, a start and
     * end, another binding), and the chart writes its time back to no Time Range.
     */
    private sourceOf(r: BoundRange): RangeSource | null {
        return r.from || r.to ? rangeSources.find(this.host.pageScope(), r.source) : null;
    }

    /**
     * A bound range in a word: From, To, the zone they are worked out in (their own, else the
     * chart's, so a change of the chart's zone moves a range said in words without one, see
     * boundZone) and the Time Range that wrote them (with its start and end when it is fixed, see
     * fixedBound: the same From and To said twice in autumn's repeated hour are two ranges), or
     * start and end.
     */
    private keyOf(r: BoundRange): string {
        const text = !!(r.from || r.to);
        const at = fixedBound(r) ? [r.start, r.end] : [];
        return JSON.stringify(text ? [r.from || undefined, r.to || undefined, boundZone(r, this.host.tz()), r.source, ...at]
            : [undefined, undefined, r.start, r.end]);
    }

    /**
     * The zone the chart's From and To expressions are worked out in as the clock moves: the
     * group's for an expression taken from it, so every chart of the group shows the same range
     * whatever its own zone; a bound Time Range's (the one it writes with its value), so the chart
     * and the picker, and whatever else is bound to it, mean the same hours; else the chart's own.
     */
    exprZone(): string {
        return this.zoneOf(this.host.state().chart);
    }

    /**
     * The zone a chart's expression is worked out in: the group's, while it shows the expression
     * it took from there (the same object, so one picked here since, even the same words, is its
     * own); else a bound Time Range's; else the chart's own.
     */
    private zoneOf(c: ChartState): string {
        if (this.taken && c.expr === this.taken.expr) return this.taken.zone;
        return this.ownZone();
    }

    /**
     * The zone of an expression the chart picked itself: a bound Time Range's, else the chart's own
     * (also that of a range kept without one, such as a saved chart's, when Reset brings it back).
     */
    ownZone(): string {
        const r = this.host.props().range;
        return r && (r.from || r.to) ? boundZone(r, this.host.tz()) : this.host.tz();
    }

    /**
     * A bound range (a Time Range component's value): each change moves the chart there. From and
     * To are kept as expressions, so a range such as now-8h to now follows the clock (in the Time
     * Range's zone, see exprZone).
     */
    follow(): void {
        if (!this.host.ready()) return;
        const r = this.host.props().range;
        const key = this.keyOf(r);
        if (key === this.followed) {
            this.staleRanges = [];
            return;
        }
        if (this.staleRanges.includes(key)) return;
        this.staleRanges = [];
        this.followed = key;
        // (The Time Range this value came from: the one on the page its source names.)
        this.rangeSource = this.sourceOf(r);
        // The whole range, also one longer than this chart's maximum: the chart shows its newest
        // part and shares the whole with its group.
        const b = boundRange(r, this.host.tz(), this.host.now());
        if (!b) return;
        // That is the Time Range's own time, not one to write back.
        const next = this.host.pick(b.start, b.end, b.live, b.expr);
        this.rangeKey = timeKey(this.fullOf(next));
        this.reflectedKey = this.rangeKey;
    }
}
