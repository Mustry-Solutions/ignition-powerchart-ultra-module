/**
 * PowerChart Ultra Time Range: the chart's time picker as a component of its own, for the top of a
 * dashboard. It writes the range it shows (From and To as picked, the start and end they stand
 * for, live, and the range in words) to its props, so charts and queries can be bound to it: a
 * chart's `range` prop to this component's `value`.
 */
import * as React from 'react';
import { Component, ComponentMeta, ComponentProps, PComponent, PropertyTree, Size2d } from '@inductiveautomation/perspective-client';
import { browserTimeZone, validTimeZone } from '../chart/format';
import { followsProps, FromTo, newSourceId, PickerTime, pickerZone, RangeSource, rangeSources, reflectedTime, SharedTime, sharedTime, tickTime,
    timeKey } from '../chart/sync';
import { inTime } from '../chart/timeModel';
import { parseQuickRanges, QuickRange, RangeExpr, rangeLabel, resolveRange } from '../chart/timeRange';
import { inDesigner } from './props';
import { TimePicker } from './TimePicker';

export const TIME_RANGE_TYPE = 'mustrysolutions.powerchartultra.timerange';

const DAY = 86_400_000;

export interface TimeRangeProps {
    from: string;
    to: string;
    timeZone: string;
    maxRangeDays: number;
    /** While live: how often start and end are written again, in seconds. */
    refreshSeconds: number;
    /** The picker's quick ranges; undefined: the built-in list. */
    quickRanges?: QuickRange[];
}

export interface RangeValue {
    from: string;
    to: string;
    /** The zone From and To are said in: a chart bound to this value works them out there too. */
    timeZone: string;
    start: number;
    end: number;
    live: boolean;
    label: string;
    /** This component's id: a chart bound to this value writes its time back here, to no other Time Range. */
    source: string;
}

/** What it shows (with the zone of an expression a chart wrote back, see PickerTime), and its span lock. */
interface State extends PickerTime {
    spanLock: boolean;
}

function readTimeRangeProps(tree: PropertyTree): TimeRangeProps {
    const num = (v: unknown, dflt: number, min: number, max: number) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : dflt;
    return {
        from: tree.readString('from', 'now-8h') || 'now-8h',
        to: tree.readString('to', 'now') || 'now',
        timeZone: tree.readString('timeZone', '') ?? '',
        maxRangeDays: num(tree.read('maxRangeDays', 366), 366, 1, 36600),
        refreshSeconds: num(tree.read('refreshSeconds', 10), 10, 1, 3600),
        quickRanges: parseQuickRanges(plainOf(tree.read('quickRanges', undefined)))
    };
}

/** Property tree values may be observable proxies: plain data for the parser. */
function plainOf(x: unknown): unknown {
    if (x === null || x === undefined || typeof x !== 'object') return x;
    try {
        return JSON.parse(JSON.stringify(x));
    } catch {
        return x;
    }
}

/** "2026-11-20 08:00" from an epoch time in a time zone, for From and To written as absolute times. */
function absolute(t: number, tz: string): string {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t));
    const v = (k: string) => parts.find((p) => p.type === k)?.value ?? '00';
    return `${v('year')}-${v('month')}-${v('day')} ${v('hour')}:${v('minute')}:${v('second')}`;
}

export class PowerChartTimeRange extends Component<ComponentProps<TimeRangeProps>, State> {
    private ticker = 0;
    private mounted = false;
    /** From and To as last written to the props. */
    private written: FromTo | null = null;
    /** The zone the value was last written with. */
    private writtenZone: string | null = null;
    /**
     * The last From and To written, newest last, and when: one of them coming back as the props
     * within seconds of the newest (the gateway echoes each write, also after a newer one) is no
     * change from outside. Later, the same From and To set by a script is one.
     */
    private recent: string[] = [];
    private wroteAt = 0;

    /**
     * How the charts bound to this component reach it: a zoom, pan or range picked in one of them
     * (or in its sync group) is written here too, so this shows what they show and whatever is
     * bound to start and end follows.
     */
    private source: RangeSource = {
        id: newSourceId(Date.now(), Math.random()),
        reflect: (t: SharedTime) => {
            // (An expression keeps the zone it means on the chart: Today in Brussels stays that on
            // a picker in UTC, as it moves on with the clock and in the value written.)
            const next = { expr: undefined, zone: undefined, ...reflectedTime(t, this.tz) };
            if (timeKey(t) === timeKey(sharedTime(this.state, this.zone()))) {
                return { ...(this.written ?? this.fromTo()), timeZone: this.zone() };
            }
            const out = { ...this.fromTo(next), timeZone: pickerZone(next, this.tz) };
            if (this.mounted) this.setState(next);
            return out;
        }
    };

    private scope: object | null = null;

    constructor(props: ComponentProps<TimeRangeProps>) {
        super(props);
        this.state = { ...this.resolved(props.props.from, props.props.to), spanLock: false };
    }

    private get tz(): string {
        const tz = this.props.props.timeZone;
        return tz && validTimeZone(tz) ? tz : browserTimeZone();
    }

    private get maxRange(): number {
        return this.props.props.maxRangeDays * DAY;
    }

    /** The zone its expression is worked out in and its value is written with (see pickerZone). */
    private zone(s: PickerTime = this.state): string {
        return pickerZone(s, this.tz);
    }

    /**
     * From and To as text, resolved now in its own zone; text that does not read as a range keeps
     * the last 8 hours.
     */
    private resolved(from: string, to: string): Omit<State, 'spanLock'> {
        const now = Date.now();
        const r = resolveRange(from, to, this.tz, now, this.maxRange);
        if (r.ok) return { start: r.start, end: r.end, live: r.live, expr: r.expr, zone: undefined };
        return { start: now - 8 * 3_600_000, end: now, live: true, expr: { from: 'now-8h', to: 'now' }, zone: undefined };
    }

    componentDidMount(): void {
        this.mounted = true;
        this.write();
        this.syncTicker();
        this.scope = (this.props.store as unknown as { view?: { page?: object } }).view?.page ?? null;
        if (this.scope) rangeSources.add(this.scope, this.source);
    }

    componentDidUpdate(prev: ComponentProps<TimeRangeProps>, prevState: State): void {
        const p = this.props.props;
        // From and To changed from outside (a binding, a script), or the zone they are read in: the picker follows them.
        if (prev.props.from !== p.from || prev.props.to !== p.to || prev.props.timeZone !== p.timeZone) {
            const echo = Date.now() - this.wroteAt < 5000 && this.recent.includes(`${p.from}\u0000${p.to}`);
            if (followsProps(prev.props, p, this.fromTo(), echo, this.state)) {
                this.setState(this.resolved(p.from, p.to));
                return;
            }
        }
        if (prevState.start !== this.state.start || prevState.end !== this.state.end || prevState.live !== this.state.live
            || prevState.expr !== this.state.expr || prevState.zone !== this.state.zone || this.zone() !== this.writtenZone) {
            this.write();
        }
        if (prev.props.refreshSeconds !== p.refreshSeconds || prevState.live !== this.state.live) this.syncTicker();
    }

    componentWillUnmount(): void {
        this.mounted = false;
        if (this.scope) rangeSources.remove(this.scope, this.source);
        window.clearInterval(this.ticker);
    }

    /** While live, the range moves with the clock: start and end are written again every so often. */
    private syncTicker() {
        window.clearInterval(this.ticker);
        this.ticker = 0;
        if (!this.state.live) return;
        this.ticker = window.setInterval(() => {
            if (!this.mounted || !this.state.live) return;
            this.setState({ expr: undefined, zone: undefined, ...tickTime(this.state, this.tz, Date.now(), this.maxRange) });
        }, this.props.props.refreshSeconds * 1000);
    }

    /** From and To as the range should be written: the expressions as picked, else absolute times. */
    private fromTo(s: Pick<State, 'start' | 'end' | 'live' | 'expr'> = this.state): FromTo {
        if (s.expr) return { from: s.expr.from, to: s.expr.to };
        if (s.live) {
            const minutes = Math.max(1, Math.round((s.end - s.start) / 60_000));
            return { from: `now-${minutes}m`, to: 'now' };
        }
        return { from: absolute(s.start, this.tz), to: absolute(s.end, this.tz) };
    }

    private write() {
        // (Not in the Designer, which would save what it wrote into the view: see inDesigner.)
        if (inDesigner(this.props.store)) return;
        const s = this.state;
        const { from, to } = this.fromTo();
        this.written = { from, to };
        this.writtenZone = this.zone();
        this.recent = [...this.recent.filter((x) => x !== `${from}\u0000${to}`), `${from}\u0000${to}`].slice(-6);
        this.wroteAt = Date.now();
        const label = rangeLabel(s.start, s.end, s.live, this.tz, Date.now(), s.expr, this.props.props.quickRanges, this.zone());
        const value: RangeValue = { from, to, timeZone: this.zone(), start: s.start, end: s.end, live: s.live, label, source: this.source.id };
        const w = this.props.store.props;
        w.write('from', from);
        w.write('to', to);
        w.write('start', s.start);
        w.write('end', s.end);
        w.write('live', s.live);
        w.write('label', label);
        w.write('value', value);
    }

    private apply = (start: number, end: number, live: boolean, expr?: RangeExpr) => {
        const r = inTime(start, end);
        this.setState({ ...r, live, expr: r.start === start && r.end === end ? expr : undefined, zone: undefined });
    };

    /** Back or forward by half the range; a range moved off now stops following it. */
    private shift = (direction: -1 | 1) => {
        const span = this.state.end - this.state.start;
        const now = Date.now();
        let end = this.state.end + direction * span / 2;
        if (end >= now) end = now;
        this.setState({ ...inTime(end - span, end), live: end >= now && this.state.live, expr: undefined });
    };

    private zoomOut = () => {
        const span = Math.min(this.maxRange, (this.state.end - this.state.start) * 2);
        const now = Date.now();
        const mid = (this.state.start + this.state.end) / 2;
        const end = this.state.live ? now : Math.min(now, mid + span / 2);
        this.setState({ ...inTime(end - span, end), expr: undefined });
    };

    private live = (on: boolean) => {
        const span = this.state.end - this.state.start;
        const now = Date.now();
        this.setState(on ? { start: now - span, end: now, live: true, expr: undefined }
            : { start: this.state.start, end: this.state.end, live: false, expr: undefined });
    };

    render() {
        const s = this.state;
        return (
            <div {...this.props.emit({ classes: ['pcu', 'pcu-timerange'] })} data-testid="pcu-timerange">
                <TimePicker start={s.start} end={s.end} live={s.live} expr={s.expr} tz={this.tz} exprTz={this.zone()} maxRange={this.maxRange}
                    ranges={this.props.props.quickRanges}
                    spanLock={s.spanLock} onApply={this.apply} onShift={this.shift} onZoomOut={this.zoomOut} onLive={this.live}
                    onSpanLock={(on) => this.setState({ spanLock: on })} />
            </div>
        );
    }
}

export class PowerChartTimeRangeMeta implements ComponentMeta {
    getComponentType(): string {
        return TIME_RANGE_TYPE;
    }

    getViewComponent(): PComponent {
        return PowerChartTimeRange as unknown as PComponent;
    }

    getDefaultSize(): Size2d {
        return { width: 420, height: 40 };
    }

    getPropsReducer(tree: PropertyTree): TimeRangeProps {
        return readTimeRangeProps(tree);
    }
}
