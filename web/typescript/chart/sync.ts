/**
 * Sync groups: charts with the same syncGroup on one page share their time. A group shares
 * the range (with Live and a range kept relative to now) and its zoom history (so Back and
 * Reset do the same on every chart), the pinned x-traces, the range brushes and the time the pointer is at; each
 * chart keeps its own pens and axes. Everything stays in the browser:
 * the charts of a group are on one page of one session, so hovering needs no gateway.
 */
import { Brush, ChartState } from './state';
import { KeptRange, keptRange, pickRange, RangeHistory } from './timeModel';
import { RangeExpr, resolveRange } from './timeRange';

/**
 * The time a group shares: a kept range (timeModel), the one form the zoom history keeps too. Its
 * zone is the sharing chart's: every chart of the group moves the expression on with the clock in
 * that zone, so "Today so far" starts at the same instant on a chart in UTC and one in Brussels.
 */
export type SharedTime = KeptRange;

/** The time a chart shares; `zone` is the one its expression is worked out in. */
export function sharedTime(c: Pick<ChartState, 'start' | 'end' | 'live' | 'expr'>, zone?: string): SharedTime {
    return keptRange(c, zone);
}

/**
 * What a time is, in a word: the clock moving a live range on does not change it (the same span,
 * or the same expression), a zoom, pan, Live or a range picked does.
 */
export function timeKey(t: SharedTime): string {
    // (An expression in another zone is another time: Today in Brussels is not Today in UTC.)
    const expr = t.expr ? `${t.expr.from}|${t.expr.to}|${t.zone ?? ''}` : '';
    if (t.live) return expr ? `L|${expr}` : `L|${t.end - t.start}`;
    return `F|${t.start}|${t.end}|${expr}`;
}

/** The pinned traces as one word, to tell a change from the same list. */
export function tracesKey(traces: number[]): string {
    return traces.join(',');
}

/** The range brushes as one word, likewise. */
export function brushesKey(brushes: Brush[] | undefined): string {
    return (brushes ?? []).map((b) => `${b.start}-${b.end}`).join(',');
}

/**
 * A chart takes on the time another chart of its group shared: the same range (within its own
 * maximum range), Live, and the expression. The same chart when it shows that time already.
 */
export function followTime<T extends ChartState>(chart: T, time: SharedTime, now: number, maxRange: number): T {
    // (A fixed range is taken as shared, also one that ends later than now, such as Today.)
    const next: T = { ...pickRange(chart, time.start, time.end, time.live, now, maxRange), expr: time.expr ? { ...time.expr } : undefined };
    const sameExpr = (chart.expr?.from ?? null) === (time.expr?.from ?? null) && (chart.expr?.to ?? null) === (time.expr?.to ?? null);
    return next.start === chart.start && next.end === chart.end && next.live === chart.live && sameExpr ? chart : next;
}

/**
 * A range as a chart shows it: a live one by its span (the clock moving it on keeps it the
 * same), a fixed one by its ends.
 */
function shownKey(t: Pick<ChartState, 'start' | 'end' | 'live' | 'expr'>): string {
    const expr = t.expr ? `${t.expr.from}|${t.expr.to}` : '';
    return t.live ? `L|${t.end - t.start}|${expr}` : `F|${t.start}|${t.end}|${expr}`;
}

/** A chart showing a cut of the group's range (its maximum range is shorter), and the range it stands for. */
export interface Clip {
    shown: string;
    full: SharedTime;
}

/**
 * The clip of a chart that took on a range within its own maximum range: null when it shows
 * the range whole.
 */
export function clipOf(chart: Pick<ChartState, 'start' | 'end' | 'live' | 'expr'>, full: SharedTime): Clip | null {
    const same = full.live ? chart.live && chart.end - chart.start === full.end - full.start
        : !chart.live && chart.start === full.start && chart.end === full.end;
    return same ? null : { shown: shownKey(chart), full: keptRange(full) };
}

/**
 * The time a chart stands for in its group: the group's whole range while it shows the cut of
 * it, else its own. What it shares and keeps in the group's zoom history, so a chart with a
 * shorter maximum range never shortens the others' range. `zone`: the one its expression is
 * worked out in.
 */
export function fullTime(chart: Pick<ChartState, 'start' | 'end' | 'live' | 'expr'>, clip: Clip | null, zone?: string): SharedTime {
    if (clip && clip.shown === shownKey(chart)) {
        const f = keptRange(clip.full);
        return f.expr && !f.zone && zone ? { ...f, zone } : f;
    }
    return sharedTime(chart, zone);
}

/** A chart in a group: what it is told when another chart of the group changes. */
export interface SyncMember {
    /** The group's time, with the zoom history of the chart that changed it. */
    time(t: SharedTime, history: RangeHistory | null): void;
    traces(traces: number[]): void;
    brushes(brushes: Brush[]): void;
    /** The time another chart is pointed at, or null when the pointer left it. */
    hover(t: number | null): void;
}

interface Group {
    members: Set<SyncMember>;
    time: SharedTime | null;
    history: RangeHistory | null;
    traces: number[] | null;
    brushes: Brush[] | null;
}

/** What a chart joining a group finds there: the time and traces its charts share, if any. */
export interface GroupSnapshot {
    time: SharedTime | null;
    history: RangeHistory | null;
    traces: number[] | null;
    /** The range brushes they share (absent: none shared yet). */
    brushes?: Brush[] | null;
    /** Charts already in the group. */
    others: number;
}

/**
 * The groups of each page (the scope: one object per page, so two pages, or two views open in
 * the Designer, never share). A group lives while it has charts.
 */
export class SyncGroups {
    private scopes = new WeakMap<object, Map<string, Group>>();

    private group(scope: object, name: string, create: boolean): Group | undefined {
        let groups = this.scopes.get(scope);
        if (!groups) {
            if (!create) return undefined;
            groups = new Map();
            this.scopes.set(scope, groups);
        }
        let g = groups.get(name);
        if (!g && create) {
            g = { members: new Set(), time: null, history: null, traces: null, brushes: null };
            groups.set(name, g);
        }
        return g;
    }

    join(scope: object, name: string, member: SyncMember): GroupSnapshot {
        const g = this.group(scope, name, true)!;
        const others = [...g.members].filter((m) => m !== member).length;
        g.members.add(member);
        return { time: g.time, history: g.history, traces: g.traces, brushes: g.brushes, others };
    }

    leave(scope: object, name: string, member: SyncMember): void {
        const groups = this.scopes.get(scope);
        const g = groups?.get(name);
        if (!groups || !g) return;
        g.members.delete(member);
        if (!g.members.size) groups.delete(name);
    }

    /** The group's time is now this; the other charts follow. */
    shareTime(scope: object, name: string, from: SyncMember, t: SharedTime, history: RangeHistory | null = null): void {
        const g = this.group(scope, name, false);
        if (!g || !g.members.has(from)) return;
        g.time = t;
        g.history = history;
        this.others(g, from).forEach((m) => m.time(t, history));
    }

    shareTraces(scope: object, name: string, from: SyncMember, traces: number[]): void {
        const g = this.group(scope, name, false);
        if (!g || !g.members.has(from)) return;
        g.traces = [...traces];
        this.others(g, from).forEach((m) => m.traces([...traces]));
    }

    shareBrushes(scope: object, name: string, from: SyncMember, brushes: Brush[]): void {
        const g = this.group(scope, name, false);
        if (!g || !g.members.has(from)) return;
        g.brushes = brushes.map((b) => ({ ...b }));
        this.others(g, from).forEach((m) => m.brushes(brushes.map((b) => ({ ...b }))));
    }

    shareHover(scope: object, name: string, from: SyncMember, t: number | null): void {
        const g = this.group(scope, name, false);
        if (!g || !g.members.has(from)) return;
        this.others(g, from).forEach((m) => m.hover(t));
    }

    private others(g: Group, from: SyncMember): SyncMember[] {
        // (A copy: a chart told may leave or join while the others are told.)
        return [...g.members].filter((m) => m !== from);
    }
}

/** The groups of every chart in this browser window. */
export const syncGroups = new SyncGroups();

/**
 * What a chart joining a group does with the time and the pinned traces (the range brushes go
 * with the traces): take the group's, or bring its own. A chart that follows a bound range (a
 * Time Range component) brings its time, since the range moves the group, but takes the traces
 * pinned there; any other takes both.
 * The first chart of a group, or one whose others have shared nothing yet, brings both.
 */
export function joinPlan(g: GroupSnapshot, followsRange: boolean): { time: 'take' | 'bring'; traces: 'take' | 'bring' } {
    return {
        time: g.time && !followsRange ? 'take' : 'bring',
        traces: g.others > 0 && g.traces !== null ? 'take' : 'bring'
    };
}

/**
 * A chart showing a cut of the group's range: true while the range it shows is the cut it took
 * (not one picked since).
 */
export function clipShown(chart: Pick<ChartState, 'start' | 'end' | 'live' | 'expr'>, clip: Clip | null): boolean {
    return !!clip && clip.shown === shownKey(chart);
}

/** From and To as a Time Range component writes them. */
export interface FromTo {
    from: string;
    to: string;
}

/**
 * A Time Range component on a page, as the charts bound to it see it. Bindings carry its value
 * to the charts but nothing back; this carries the charts' time back, so the Time Range shows
 * what they show after a zoom, a pan or a range picked in one of them.
 */
export interface RangeSource {
    /** Its id, written in its value as `source`: a chart writes back only to the Time Range its range names. */
    readonly id: string;
    /**
     * Shows this time and writes it to its props (unless it shows it already); From and To as
     * written, and the zone written with them (an expression's own, see pickerZone).
     */
    reflect(t: SharedTime): FromTo & { timeZone?: string };
}

/**
 * A Time Range component's range: what it shows, and the zone its expression is worked out in
 * when that is not the component's own (`zone`: an expression a chart in another zone wrote back,
 * such as Today in Brussels on a picker in UTC).
 */
export interface PickerTime {
    start: number;
    end: number;
    live: boolean;
    expr?: RangeExpr;
    zone?: string;
}

/** The zone a Time Range's expression is worked out in, and written with its value: the one it came with, else its own. */
export function pickerZone(t: PickerTime, tz: string): string {
    return t.expr && t.zone ? t.zone : tz;
}

/** A Time Range's From, To and zone props. */
export interface TimeProps extends FromTo {
    timeZone: string;
}

/**
 * Whether a Time Range reads its From and To props again (in its zone now) after they or its zone
 * changed: From and To set from outside (not the echo of its own write, and not what it shows), or
 * its zone changed while what it shows is worked out in it (not an expression a chart in another
 * zone wrote back, which keeps that zone): a fixed range given as times is those times in the new
 * zone, and an expression is worked out there.
 */
export function followsProps(prev: TimeProps, next: TimeProps, shown: FromTo, echo: boolean, shownTime: PickerTime): boolean {
    if (prev.timeZone !== next.timeZone && !(shownTime.expr && shownTime.zone)) return true;
    if (prev.from === next.from && prev.to === next.to) return false;
    return (shown.from !== next.from || shown.to !== next.to) && !echo;
}

/**
 * A chart's time as a Time Range takes it: its expression kept with the zone it means on the
 * chart, so the picker, its clock and its value go on meaning the same hours.
 */
export function reflectedTime(t: SharedTime, tz: string): PickerTime {
    const out: PickerTime = { start: t.start, end: t.end, live: t.live };
    if (t.expr) {
        out.expr = { ...t.expr };
        if (t.zone && t.zone !== tz) out.zone = t.zone;
    }
    return out;
}

/**
 * A live Time Range as the clock moves on: its expression worked out again in its zone (one that
 * no longer reads as a range: the last 8 hours), else the same span up to now.
 */
export function tickTime(t: PickerTime, tz: string, now: number, maxRange: number): PickerTime {
    if (!t.expr) return { start: now - (t.end - t.start), end: now, live: t.live };
    const r = resolveRange(t.expr.from, t.expr.to, pickerZone(t, tz), now, maxRange);
    if (!r.ok) return { start: now - 8 * 3_600_000, end: now, live: true, expr: { from: 'now-8h', to: 'now' } };
    return { start: r.start, end: r.end, live: r.live, ...(r.expr ? { expr: r.expr, ...(t.zone ? { zone: t.zone } : {}) } : {}) };
}

/**
 * An id for a Time Range component, new on each mount (an older page's value never names a new
 * one): the time `now` and a random number from 0 to 1 (`random`).
 */
export function newSourceId(now: number, random: number): string {
    return `pcu-tr-${now.toString(36)}-${random.toString(36).slice(2, 10)}`;
}

/**
 * The Time Range components of each page. A chart finds the one its range prop came from by the
 * id in it (`source`): a range that names none (the view's own, though it may say the same From
 * and To as a Time Range) came from none.
 */
export class RangeSources {
    private scopes = new WeakMap<object, Set<RangeSource>>();

    add(scope: object, source: RangeSource): void {
        let set = this.scopes.get(scope);
        if (!set) {
            set = new Set();
            this.scopes.set(scope, set);
        }
        set.add(source);
    }

    remove(scope: object, source: RangeSource): void {
        this.scopes.get(scope)?.delete(source);
    }

    has(scope: object, source: RangeSource): boolean {
        return !!this.scopes.get(scope)?.has(source);
    }

    find(scope: object, id: string | undefined): RangeSource | null {
        if (!id) return null;
        return [...(this.scopes.get(scope) ?? [])].find((s) => s.id === id) ?? null;
    }
}

/** The Time Range components of every page in this browser window. */
export const rangeSources = new RangeSources();
