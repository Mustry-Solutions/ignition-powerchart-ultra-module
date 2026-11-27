import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { formatLong, offsetAt, wallTime } from '../chart/format';
import { KNOWN_RANGES, monthGrid, parseTime, QuickRange, quickRanges, RangeExpr, rangeLabel, rangeText, resolveRange, shortSpan } from '../chart/timeRange';
import { MONTHS } from '../chart/format';

export interface TimePickerProps {
    start: number;
    end: number;
    live: boolean;
    /** From and To as picked, when relative to now. */
    expr?: RangeExpr;
    tz: string;
    maxRange: number;
    spanLock: boolean;
    /** A compact button (phones): the label only, no arrows text. */
    compact?: boolean;
    /** The quick ranges (the component's quickRanges prop); undefined: the built-in list. */
    ranges?: QuickRange[];
    /** expr: From and To as picked when relative to now, kept so the range means the same later. */
    onApply(start: number, end: number, live: boolean, expr?: RangeExpr): void;
    onShift(direction: -1 | 1): void;
    onZoomOut(): void;
    onLive(live: boolean): void;
    onSpanLock(on: boolean): void;
}

type Field = 'from' | 'to';

interface State {
    open: boolean;
    from: string;
    to: string;
    error: { field: 'from' | 'to' | 'range'; text: string } | null;
    calendar: Field | null;
    month: { year: number; month: number };
    /** The day picked first in the calendar, waiting for the second. */
    pending: string | null;
    search: string;
    /** From and To as the picker opened, to tell which one was changed. */
    opened: { from: string; to: string };
}

const RECENT_KEY = 'pcu-recent-ranges';
const MAX_RECENT = 4;

function readRecent(): Array<{ from: string; to: string }> {
    try {
        const v = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
        return Array.isArray(v) ? v.filter((x) => x && typeof x.from === 'string' && typeof x.to === 'string').slice(0, MAX_RECENT) : [];
    } catch {
        return [];
    }
}

function remember(from: string, to: string) {
    try {
        const list = readRecent().filter((r) => !(r.from === from && r.to === to));
        list.unshift({ from, to });
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
    } catch {
        // Private mode or storage full: recent ranges are a convenience only.
    }
}

const pad = (n: number) => String(n).padStart(2, '0');

function offsetLabel(t: number, tz: string): string {
    const off = Math.round(offsetAt(t, tz) / 60000);
    return `UTC${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

export interface CalendarDay {
    year: number;
    month: number;
    day: number;
}

/** A month of days to pick from (weeks from Monday), with the month before and after a click away. */
export function MonthCalendar(props: { month: { year: number; month: number }; tz: string; selected(text: string): boolean;
    onMonth(month: { year: number; month: number }): void; onPick(d: CalendarDay): void; hint?: string }) {
    const { year, month } = props.month;
    const today = wallTime(Date.now(), props.tz);
    const step = (n: number) => {
        const d = new Date(Date.UTC(year, month - 1 + n, 1));
        props.onMonth({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
    };
    return (
        <div className="pcu-cal" data-testid="pcu-calendar">
            <div className="pcu-cal__head">
                <button type="button" className="pcu-icon" aria-label="Previous month" onClick={() => step(-1)}>‹</button>
                <span>{MONTHS[month - 1]} {year}</span>
                <button type="button" className="pcu-icon" aria-label="Next month" onClick={() => step(1)}>›</button>
            </div>
            <div className="pcu-cal__grid" role="grid">
                {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <span key={d} className="pcu-cal__dow">{d}</span>)}
                {monthGrid(year, month).flat().map((d) => {
                    const text = `${d.year}-${pad(d.month)}-${pad(d.day)}`;
                    const isToday = d.year === today.year && d.month === today.month && d.day === today.day;
                    const on = props.selected(text);
                    return (
                        <button key={text} type="button" data-day={text}
                            className={`pcu-cal__day${d.inMonth ? '' : ' pcu-cal__day--out'}${on ? ' pcu-cal__day--on' : ''}${isToday ? ' pcu-cal__day--today' : ''}`}
                            aria-pressed={on} aria-label={`${d.day} ${MONTHS[d.month - 1]} ${d.year}`}
                            onClick={() => props.onPick(d)}>{d.day}</button>
                    );
                })}
            </div>
            {props.hint && <p className="pcu-muted pcu-small">{props.hint}</p>}
        </div>
    );
}

/**
 * The time range control, after Grafana's: arrows to move the range back and forward by half
 * its span, a button showing the range ("Last 8 hours", "Yesterday", "20 Nov, 08:00 to 16:00")
 * that opens From and To with relative expressions and a calendar next to a searchable list
 * of quick ranges, a zoom out, and Live.
 */
export class TimePicker extends React.Component<TimePickerProps, State> {
    private root = React.createRef<HTMLDivElement>();
    /** The panel's layer on the page itself, out of every container that would cut it off. */
    private layer = React.createRef<HTMLDivElement>();
    private fromInput = React.createRef<HTMLInputElement>();

    constructor(props: TimePickerProps) {
        super(props);
        const w = wallTime(props.end, props.tz);
        this.state = { open: false, from: '', to: '', error: null, calendar: null, month: { year: w.year, month: w.month },
            pending: null, search: '', opened: { from: '', to: '' } };
    }

    componentDidMount(): void {
        document.addEventListener('mousedown', this.outside, true);
    }

    componentWillUnmount(): void {
        document.removeEventListener('mousedown', this.outside, true);
        window.removeEventListener('resize', this.place);
        window.removeEventListener('scroll', this.place, true);
    }

    /** The panel closed with the focus in it (now gone): back to the range button. */
    componentDidUpdate(_: TimePickerProps, prev: State): void {
        if (prev.open && !this.state.open && (!document.activeElement || document.activeElement === document.body)) {
            this.root.current?.querySelector<HTMLElement>('[data-testid="pcu-range"]')?.focus();
        }
        if (!prev.open && this.state.open) {
            this.place();
            window.addEventListener('resize', this.place);
            window.addEventListener('scroll', this.place, true);
        } else if (prev.open && !this.state.open) {
            window.removeEventListener('resize', this.place);
            window.removeEventListener('scroll', this.place, true);
        }
    }

    /**
     * The panel is drawn on the page itself (a Perspective container cuts off what overflows it,
     * and a time range at the top of a dashboard sits in a short one), at the picker's right edge
     * just under it, as if it were inside. It is moved to stay in the window: right when the
     * picker is near the left edge, above the picker when there is no room under it.
     */
    private place = () => {
        const root = this.root.current;
        const layer = this.layer.current;
        const panel = layer?.querySelector<HTMLElement>('[data-testid="pcu-tp-panel"]');
        if (!root || !layer || !panel) return;
        const a = root.getBoundingClientRect();
        layer.style.left = `${a.right}px`;
        layer.style.top = `${a.top}px`;
        // (On a phone the panel is a sheet at the bottom of the screen: nothing to place.)
        if (getComputedStyle(panel).position !== 'absolute') return;
        panel.style.right = '';
        panel.style.top = '';
        const r = panel.getBoundingClientRect();
        const vw = document.documentElement.clientWidth;
        const vh = document.documentElement.clientHeight;
        const shift = Math.min(Math.max(0, 8 - r.left), Math.max(0, vw - 8 - r.right));
        if (shift > 0) panel.style.right = `${-shift}px`;
        if (r.bottom > vh - 8 && a.top - r.height - 4 >= 8) panel.style.top = `${-(r.height + 4)}px`;
    };

    private outside = (e: MouseEvent) => {
        const t = e.target as Node;
        if (this.state.open && this.root.current && !this.root.current.contains(t) && !this.layer.current?.contains(t)) {
            this.setState({ open: false });
        }
    };

    private open() {
        const p = this.props;
        const text = rangeText(p.start, p.end, p.live, p.tz, p.expr);
        const w = wallTime(p.start, p.tz);
        this.setState({ open: true, from: text.from, to: text.to, opened: text, error: null, calendar: null, pending: null, search: '',
            month: { year: w.year, month: w.month } }, () => this.fromInput.current?.focus());
    }

    private apply(from = this.state.from, to = this.state.to, keep = true, quick = false) {
        const p = this.props;
        const now = Date.now();
        // With the span locked, a changed From moves To with it, and a changed To moves From.
        const span = p.end - p.start;
        const fromOnly = from.trim() !== this.state.opened.from && to.trim() === this.state.opened.to;
        const toOnly = to.trim() !== this.state.opened.to && from.trim() === this.state.opened.from;
        if (p.spanLock && !quick && (fromOnly || toOnly)) {
            const edge = fromOnly ? parseTime(from, p.tz, now) : parseTime(to, p.tz, now, true);
            if (edge === null) {
                this.setState({ error: { field: fromOnly ? 'from' : 'to', text: `"${(fromOnly ? from : to).trim()}" is not a time.` } });
                return;
            }
            this.setState({ open: false, error: null });
            if (fromOnly) p.onApply(edge, edge + span, false);
            else p.onApply(edge - span, edge, /^now$/i.test(to.trim()));
            return;
        }
        const r = resolveRange(from, to, p.tz, now, p.maxRange);
        if (!r.ok) {
            this.setState({ error: { field: r.field, text: r.error } });
            return;
        }
        if (keep) remember(from.trim(), to.trim());
        this.setState({ open: false, error: null });
        p.onApply(r.start, r.end, r.live, r.expr);
    }

    private pickDay(d: { year: number; month: number; day: number }) {
        const text = `${d.year}-${pad(d.month)}-${pad(d.day)}`;
        const s = this.state;
        // The first click sets From (the whole day), the second sets To: a range of days, as in Grafana.
        if (s.calendar === 'from' && !s.pending) {
            this.setState({ from: text, to: text, pending: text, error: null });
            return;
        }
        if (s.pending) {
            const [a, b] = s.pending <= text ? [s.pending, text] : [text, s.pending];
            this.setState({ from: a, to: b, pending: null, calendar: null, error: null });
            return;
        }
        this.setState({ to: text, calendar: null, error: null });
    }

    private renderCalendar() {
        const s = this.state;
        const sel = (text: string) => {
            const day = (v: string) => v.trim().slice(0, 10);
            // A To at midnight ends the day before: that day was picked, not the next.
            const toDay = (() => {
                const v = s.to.trim();
                if (!/^\d{4}-\d{2}-\d{2} 00:00(:00)?$/.test(v) || day(v) <= day(s.from)) return day(v);
                const [y, m, d] = day(v).split('-').map(Number);
                const prev = new Date(Date.UTC(y, m - 1, d - 1));
                return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}-${String(prev.getUTCDate()).padStart(2, '0')}`;
            })();
            return day(s.from) === text || toDay === text || s.pending === text;
        };
        return <MonthCalendar month={s.month} tz={this.props.tz} selected={sel} onMonth={(month) => this.setState({ month })}
            onPick={(d) => this.pickDay(d)} hint={s.pending ? 'Now pick the last day.' : s.calendar === 'from'
                ? 'Pick the first day, then the last.' : 'Pick the last day.'} />;
    }

    private renderPanel() {
        const p = this.props;
        const s = this.state;
        const now = Date.now();
        const q = s.search.trim().toLowerCase();
        const quick = quickRanges(p.tz, now, p.maxRange, p.ranges).filter((r) => !q || r.label.toLowerCase().includes(q)
            || r.from.toLowerCase().includes(q));
        const recent = readRecent();
        const field = (f: Field, label: string, ref?: React.RefObject<HTMLInputElement>) => (
            <label className="pcu-tp__field">
                <span className="pcu-tp__label">{label}</span>
                <span className="pcu-tp__input">
                    <input ref={ref} type="text" className={`pcu-input${s.error && (s.error.field === f || s.error.field === 'range') ? ' pcu-invalid' : ''}`}
                        value={s[f]} spellCheck={false} data-testid={`pcu-tp-${f}`} aria-label={label}
                        onChange={(e) => this.setState({ [f]: e.target.value, error: null } as Pick<State, Field | 'error'>)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); this.apply(); } }} />
                    <button type="button" className={`pcu-icon pcu-tp__cal${s.calendar === f ? ' pcu-icon--on' : ''}`}
                        aria-label={`Pick the ${label.toLowerCase()} date on a calendar`} aria-pressed={s.calendar === f}
                        data-testid={`pcu-tp-cal-${f}`}
                        onClick={() => {
                            // (Each calendar opens on its own day's month: To on the last day picked,
                            // the day before a To at midnight.)
                            const w = wallTime(f === 'to' ? Math.max(p.start, p.end - (wallTime(p.end, p.tz).hour === 0 && wallTime(p.end, p.tz).minute === 0 ? 1 : 0)) : p.start, p.tz);
                            this.setState({ calendar: s.calendar === f ? null : f, pending: null,
                                month: s.calendar === f ? s.month : { year: w.year, month: w.month } });
                        }}>
                        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M2 6.5h12M5 1.5v3M11 1.5v3" stroke="currentColor" strokeWidth="1.4" /></svg>
                    </button>
                </span>
                {s.error && s.error.field === f && <span className="pcu-error pcu-small" role="alert">{s.error.text}</span>}
                {!(s.error && s.error.field === f) && (() => {
                    // What the text stands for now, so an expression is never a guess.
                    const t = parseTime(s[f], p.tz, now, f === 'to');
                    return t === null ? null : <span className="pcu-muted pcu-small pcu-tp__resolved" data-testid={`pcu-tp-${f}-resolved`}>
                        {/^now$/i.test(s[f].trim()) ? `Now (${formatLong(t, p.tz)}), following the clock` : formatLong(t, p.tz)}</span>;
                })()}
            </label>
        );
        return (
            <div className="pcu-tp__panel" role="dialog" aria-label="Time range" data-testid="pcu-tp-panel"
                onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); this.setState({ open: false }); } }}>
                <div className="pcu-tp__title">
                    <h4 className="pcu-h">Time range</h4>
                    <button type="button" className="pcu-icon" aria-label="Close" data-testid="pcu-tp-close"
                        onClick={() => this.setState({ open: false })}>×</button>
                </div>
                <div className="pcu-tp__abs">
                    {field('from', 'From', this.fromInput)}
                    {field('to', 'To')}
                    {s.error && s.error.field === 'range' && <div className="pcu-error pcu-small" role="alert">{s.error.text}</div>}
                    <button type="button" className="pcu-btn pcu-btn--primary" data-testid="pcu-tp-apply" onClick={() => this.apply()}>
                        Apply time range</button>
                    <p className="pcu-muted pcu-small pcu-tp__hint">
                        Relative: now-6h, now-1d/d (yesterday 00:00), now/w (this week). A To of now follows the clock.
                        Absolute: 2026-11-26 08:00, or a date for the whole day.</p>
                    {s.calendar && this.renderCalendar()}
                    {!s.calendar && recent.length > 0 && (
                        <div className="pcu-tp__recent">
                            <h4 className="pcu-h">Recently used</h4>
                            <ul className="pcu-tp__list">
                                {recent.map((r) => {
                                    const res = resolveRange(r.from, r.to, p.tz, now, p.maxRange);
                                    if (!res.ok) return null;
                                    return (
                                        <li key={`${r.from}|${r.to}`}>
                                            <button type="button" onClick={() => this.apply(r.from, r.to)}>
                                                {/* (A relative range that has no name is listed as typed: its times move with the clock.) */}
                                                {KNOWN_RANGES.some((q) => q.from === r.from && q.to === r.to) || (r.to === 'now' && !r.from.includes('/'))
                                                    || !/now/i.test(`${r.from}${r.to}`)
                                                    ? rangeLabel(res.start, res.end, res.live, p.tz, now, res.expr) : `${r.from} to ${r.to}`}
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    )}
                </div>
                <div className="pcu-tp__quick">
                    <input type="search" className="pcu-input" placeholder="Search quick ranges" value={s.search}
                        aria-label="Search quick ranges" data-testid="pcu-tp-search"
                        onChange={(e) => this.setState({ search: e.target.value })} />
                    <ul className="pcu-tp__list" data-testid="pcu-tp-quick">
                        {quick.map((r) => {
                            const on = r.live === p.live && Math.abs(r.end - r.start - (p.end - p.start)) < 1000
                                && (p.live || Math.abs(r.start - p.start) < 1000);
                            return (
                                <li key={r.label}>
                                    <button type="button" className={on ? 'pcu-tp__on' : ''} aria-current={on || undefined}
                                        data-testid="pcu-tp-quick-item" data-from={r.from}
                                        onClick={() => this.apply(r.from, r.to, false, true)}>{r.label}</button>
                                </li>
                            );
                        })}
                        {quick.length === 0 && <li className="pcu-muted">No quick range matches.</li>}
                    </ul>
                </div>
                <div className="pcu-tp__foot">
                    <span title="Times are shown and typed in the chart's time zone">
                        {p.tz} <span className="pcu-muted">{offsetLabel(p.end, p.tz)}</span></span>
                    <label className="pcu-check" title="Moving the range or typing one edge keeps the span; zooming is off">
                        <input type="checkbox" checked={p.spanLock} data-testid="pcu-spanlock"
                            onChange={(e) => p.onSpanLock(e.target.checked)} /> Lock the span</label>
                </div>
            </div>
        );
    }

    render() {
        const p = this.props;
        const label = rangeLabel(p.start, p.end, p.live, p.tz, Date.now(), p.expr, p.ranges);
        return (
            <div className={`pcu-tp${p.compact ? ' pcu-tp--compact' : ''}`} ref={this.root}>
                <div className="pcu-tp__bar" role="group" aria-label="Time range">
                    <button type="button" className="pcu-btn pcu-tp__shift" aria-label="Move the range back by half"
                        title="Back by half the range" data-testid="pcu-shift-back" onClick={() => p.onShift(-1)}>‹</button>
                    <button type="button" className={`pcu-btn pcu-tp__button${this.state.open ? ' pcu-btn--on' : ''}`}
                        aria-haspopup="dialog" aria-expanded={this.state.open} data-testid="pcu-range"
                        title={`${formatLong(p.start, p.tz)} to ${formatLong(p.end, p.tz)} (${p.tz})`}
                        onClick={() => (this.state.open ? this.setState({ open: false }) : this.open())}>
                        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 4.2V8l2.6 1.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                        <span className="pcu-tp__text" data-testid="pcu-range-label">{label}</span>
                        {/^(\d|now)/.test(label) && <span className="pcu-tp__dur" data-testid="pcu-range-span">{shortSpan(p.end - p.start)}</span>}
                        {p.spanLock && <svg className="pcu-tp__lock" viewBox="0 0 16 16" width="12" height="12" aria-label="span locked" data-testid="pcu-span-locked"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5.3 7V5a2.7 2.7 0 015.4 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>}
                        <span aria-hidden="true" className="pcu-caret">▾</span>
                    </button>
                    <button type="button" className="pcu-btn pcu-tp__shift" aria-label="Move the range forward by half"
                        title={p.live ? 'Already at now' : 'Forward by half the range'} disabled={p.live}
                        data-testid="pcu-shift-forward" onClick={() => p.onShift(1)}>›</button>
                    {!p.compact && <button type="button" className="pcu-btn pcu-tp__zoom" aria-label="Zoom out"
                        title={p.spanLock ? 'The span is locked: unlock it in the time picker to zoom out' : 'Zoom out: twice the range'}
                        disabled={p.spanLock} data-testid="pcu-zoom-out" onClick={p.onZoomOut}>
                        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M10.6 10.6L14 14M4.8 7h4.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                    </button>}
                    <button type="button" className={`pcu-btn pcu-live${p.live ? ' pcu-btn--on pcu-live--on' : ''}`}
                        aria-pressed={p.live} data-testid="pcu-live"
                        title={p.live ? 'Following the clock: click to stop here' : 'Go to now and follow the clock'}
                        onClick={() => p.onLive(!p.live)}>
                        <span className="pcu-live__dot" aria-hidden="true" />Live</button>
                </div>
                {this.state.open && ReactDOM.createPortal(
                    <div className="pcu pcu-layer" ref={this.layer}>{this.renderPanel()}</div>, document.body)}
            </div>
        );
    }
}
