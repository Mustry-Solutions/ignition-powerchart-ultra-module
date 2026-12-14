import * as React from 'react';
import { Translation } from './translation';
import * as ReactDOM from 'react-dom';
import { carryColours } from '../chart/ink';
import { formatLong, MONTHS, offsetAt, wallTime } from '../chart/format';
import {
    addMonths, CalendarMarks, DayKey, dayByKey, dayMarks, dayOf, describeRange, EdgeText, edgeInput, edgeText, expressionMeaning, monthCells,
    opensAsExpression, pickDay, PickerLayout, pickerLayout, quickRangesOff, rangeDays, resolveEdges, tooLongText, viewMonth
} from '../chart/rangePicker';
import {
    isRelative, KNOWN_RANGES, monthGrid, parseTime, QUICK_RANGES, QuickRange, quickRanges, RangeExpr, rangeLabel, rangeText, resolveRange,
    ResolvedQuickRange, shortSpan, splitRangeLabel
} from '../chart/timeRange';

export interface TimePickerProps {
    start: number;
    end: number;
    live: boolean;
    /** From and To as picked, when relative to now. */
    expr?: RangeExpr;
    tz: string;
    /** The zone the expression is worked out in, when not tz (a sync group's or a bound Time Range's). */
    exprTz?: string;
    maxRange: number;
    spanLock: boolean;
    /** A compact button (phones): the label only, no arrows text. */
    compact?: boolean;
    /** The quick ranges (the component's quickRanges prop); undefined: the built-in list. */
    ranges?: QuickRange[];
    /** The range shown is cut to the configuration's maximum range: the button says so. */
    limited?: boolean;
    /** expr: From and To as picked when relative to now, kept so the range means the same later. */
    onApply(start: number, end: number, live: boolean, expr?: RangeExpr): void;
    onShift(direction: -1 | 1): void;
    onZoomOut(): void;
    onLive(live: boolean): void;
    onSpanLock(on: boolean): void;
}

type Field = 'from' | 'to';

interface PanelError {
    field: Field | 'range';
    /** Which of an edge's two fields, in the date and time fields. */
    part?: 'date' | 'time';
    text: string;
    /** To is wrong as well (From and To are each checked on their own). */
    also?: PanelError;
}

interface State {
    open: boolean;
    layout: PickerLayout;
    /** Dates: a date and a time per edge with the calendar; expr: one expression per edge. */
    mode: 'dates' | 'expr';
    from: EdgeText;
    to: EdgeText;
    /** To is now: the range follows the clock. */
    toNow: boolean;
    exprFrom: string;
    exprTo: string;
    /** The range relative to now the dates stand for, kept until a date or time is changed. */
    rel: RangeExpr | null;
    /** From and To as the panel opened, per mode, to tell which one was changed (span lock). */
    opened: { dates: { from: string; to: string }; expr: { from: string; to: string } };
    /** The day clicked first in the calendar, waiting for the last. */
    anchor: DayKey | null;
    hover: DayKey | null;
    /** The first month the calendar shows. */
    month: { year: number; month: number };
    error: PanelError | null;
    search: string;
    /** In the sheet: every quick range, not only the first eight. */
    allChips: boolean;
    /** The calendar's day that takes the Tab stop (the arrow keys move it); null: the range's first day. */
    calFocus: DayKey | null;
    /** The quick list's entry that takes the Tab stop (the arrow keys move it); null: the checked one. */
    quickFocus: number | null;
    /** In the sheet, the section open: the quick ranges or a range of your own (dates, times, calendar). */
    section: 'quick' | 'custom';
}

/** What an expression is made of, said under one that does not read. */
const EXPR_HINT = 'Use s, m, h, d, w, M, y, e.g. now-6h.';
let panels = 0;

const RECENT_KEY = 'pcu-recent-ranges';
const MAX_RECENT = 4;
const SHOWN_RECENT = 2;
const SHEET_CHIPS = 8;
const SEARCH_ABOVE = 12;
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const EXPR_HELP = 'Relative: now-6h, now-1d/d (yesterday 00:00), now/w (this week), now/d+6h (today 06:00). A To of now follows the clock. '
    + 'Absolute: 2026-11-26 08:00, or a date for the whole day.';

/** Quick ranges that do not read, told once to the browser console. */
const warned = new Set<string>();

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
const toMinute = (e: EdgeText): EdgeText => ({ date: e.date, time: e.time.slice(0, 5) });

function offsetLabel(t: number, tz: string): string {
    const off = Math.round(offsetAt(t, tz) / 60000);
    return `UTC${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

export interface CalendarDay {
    year: number;
    month: number;
    day: number;
}

/** A month of days to pick one from (weeks from Monday), with the month before and after a click away. */
export function MonthCalendar(props: { month: { year: number; month: number }; tz: string; selected(text: string): boolean;
    onMonth(month: { year: number; month: number }): void; onPick(d: CalendarDay): void; hint?: string }) {
    const t = React.useContext(Translation);
    const { year, month } = props.month;
    const today = wallTime(Date.now(), props.tz);
    const step = (n: number) => props.onMonth(addMonths(props.month, n));
    return (
        <div className="pcu-cal" data-testid="pcu-calendar">
            <div className="pcu-cal__head">
                <button type="button" className="pcu-icon" aria-label={t('Previous month')} onClick={() => step(-1)}>‹</button>
                <span>{t(MONTHS[month - 1])} {year}</span>
                <button type="button" className="pcu-icon" aria-label={t('Next month')} onClick={() => step(1)}>›</button>
            </div>
            <div className="pcu-cal__grid" role="grid">
                {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <span key={d} className="pcu-cal__dow">{t(d)}</span>)}
                {monthGrid(year, month).flat().map((d) => {
                    const text = `${d.year}-${pad(d.month)}-${pad(d.day)}`;
                    const isToday = d.year === today.year && d.month === today.month && d.day === today.day;
                    const on = props.selected(text);
                    return (
                        <button key={text} type="button" data-day={text}
                            className={`pcu-cal__day${d.inMonth ? '' : ' pcu-cal__day--out'}${on ? ' pcu-cal__day--on' : ''}${isToday ? ' pcu-cal__day--today' : ''}`}
                            aria-pressed={on} aria-label={`${d.day} ${t(MONTHS[d.month - 1])} ${d.year}`}
                            onClick={() => props.onPick(d)}>{d.day}</button>
                    );
                })}
            </div>
            {props.hint && <p className="pcu-muted pcu-small">{props.hint}</p>}
        </div>
    );
}

interface RangeCalendarProps {
    /** The first month shown, and how many side by side. */
    month: { year: number; month: number };
    count: 1 | 2;
    marks: Omit<CalendarMarks, 'hover'> & { hover: DayKey | null };
    onMonth(step: number): void;
    onPick(day: DayKey): void;
    onHover(day: DayKey | null): void;
    /** The one day the Tab key stops at; the arrow keys, Home, End, Page Up and Page Down move from it. */
    focusDay: DayKey;
    onKey(e: React.KeyboardEvent, day: DayKey): void;
}

/**
 * One or two months to pick a range of days on, after the Mustry range picker: the first and
 * last day filled, the days between as a band, a lighter band while the last day is still to
 * be clicked. Weeks from Monday; days outside a month are left blank.
 */
export function RangeCalendar(p: RangeCalendarProps) {
    const t = React.useContext(Translation);
    const months = Array.from({ length: p.count }, (_, i) => addMonths(p.month, i));
    return (
        <div className="pcu-tp__calendar" data-testid="pcu-calendar">
            <div className="pcu-tp__monthshead">
                <button type="button" className="pcu-tp__nav" aria-label={t('Previous month')} data-testid="pcu-tp-prev"
                    onClick={() => p.onMonth(-1)}>‹</button>
                {months.map((m) => <span key={`${m.year}-${m.month}`} className="pcu-tp__monthname">{t(FULL_MONTHS[m.month - 1])} {m.year}</span>)}
                <button type="button" className="pcu-tp__nav" aria-label={t('Next month')} data-testid="pcu-tp-next"
                    onClick={() => p.onMonth(1)}>›</button>
            </div>
            <div className="pcu-tp__months" onMouseLeave={() => p.onHover(null)}>
                {months.map((m) => (
                    <div key={`${m.year}-${m.month}`} className="pcu-tp__grid" role="grid" aria-label={`${t(FULL_MONTHS[m.month - 1])} ${m.year}`}>
                        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <span key={d} className="pcu-tp__dow" aria-hidden="true">{t(d)}</span>)}
                        {monthCells(m.year, m.month).map((day, i) => {
                            if (!day) return <span key={`b${i}`} className="pcu-tp__blank" />;
                            const marks = dayMarks(day, p.marks);
                            const off = marks.includes('off');
                            const n = Number(day.slice(8));
                            return (
                                <button key={day} type="button" data-day={day} data-testid="pcu-tp-day"
                                    className={['pcu-tp__day', ...marks.map((k) => `pcu-tp__day--${k}`)].join(' ')}
                                    aria-label={`${n} ${t(FULL_MONTHS[m.month - 1])} ${m.year}`}
                                    aria-pressed={marks.includes('start') || marks.includes('end') || marks.includes('in')}
                                    aria-disabled={off || undefined} title={off ? t(tooLongText(p.marks.maxRange)) : undefined}
                                    tabIndex={day === p.focusDay ? 0 : -1} onKeyDown={(e) => p.onKey(e, day)}
                                    onMouseEnter={() => p.onHover(off ? null : day)} onFocus={() => p.onHover(off ? null : day)}
                                    onClick={() => { if (!off) p.onPick(day); }}>{n}</button>
                            );
                        })}
                    </div>
                ))}
            </div>
        </div>
    );
}

/**
 * The time range control: arrows to move the range back and forward by half its span, a button
 * showing the range ("Last 8 hours", "Yesterday", "20 Nov, 08:00 to 16:00"), a zoom out, and
 * Live. The button opens a panel after the Mustry range picker: the quick ranges (the
 * component's quickRanges prop) beside From and To as a date and a 24-hour time, with Now for a
 * range that follows the clock, and a calendar of one or two months (a sheet on a phone) where
 * a range of days is two clicks. "Relative expression" swaps the fields for Grafana-style
 * expressions (now-6h, now/d) that stay relative when the chart is saved or linked.
 */
export class TimePicker extends React.Component<TimePickerProps, State> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    private root = React.createRef<HTMLDivElement>();
    /** The panel's layer on the page itself, out of every container that would cut it off. */
    private layer = React.createRef<HTMLDivElement>();
    /** The owner's classes and style when its colours were last carried onto the layer. */
    private carried = '';
    private first = React.createRef<HTMLInputElement>();

    constructor(props: TimePickerProps) {
        super(props);
        const w = wallTime(props.end, props.tz);
        const blank = { from: '', to: '' };
        this.state = { open: false, layout: 'two', mode: 'dates', from: { date: '', time: '' }, to: { date: '', time: '' }, toNow: false,
            exprFrom: '', exprTo: '', rel: null, opened: { dates: blank, expr: blank }, anchor: null, hover: null,
            month: { year: w.year, month: w.month }, error: null, search: '', allChips: false, calFocus: null, quickFocus: null, section: 'quick' };
    }

    /** Ids of this picker's error texts (for aria-describedby; two pickers may be on a page). */
    private uid = ++panels;

    componentDidMount(): void {
        document.addEventListener('mousedown', this.outside, true);
    }

    componentWillUnmount(): void {
        document.removeEventListener('mousedown', this.outside, true);
        window.removeEventListener('resize', this.resize);
        window.removeEventListener('scroll', this.place, true);
    }

    /** The panel closed with the focus in it (now gone): back to the range button. */
    componentDidUpdate(_: TimePickerProps, prev: State): void {
        if (prev.open && !this.state.open && (!document.activeElement || document.activeElement === document.body)) {
            this.root.current?.querySelector<HTMLElement>('[data-testid="pcu-range"]')?.focus();
        }
        if (this.state.open) {
            // (On the page itself, out of the component: in the component's colours, also when its
            // theme or style changes while the panel is open.)
            const owner = this.root.current?.closest('.pcu');
            const seen = owner ? `${owner.className}|${owner.getAttribute('style') ?? ''}` : '';
            if (owner && this.layer.current && (!prev.open || seen !== this.carried)) {
                carryColours(owner, this.layer.current);
                this.carried = seen;
            }
        }
        if (!prev.open && this.state.open) {
            this.place();
            window.addEventListener('resize', this.resize);
            window.addEventListener('scroll', this.place, true);
        } else if (prev.open && !this.state.open) {
            window.removeEventListener('resize', this.resize);
            window.removeEventListener('scroll', this.place, true);
        } else if (this.state.open && (prev.layout !== this.state.layout || prev.mode !== this.state.mode || prev.allChips !== this.state.allChips)) {
            this.place();
        }
    }

    private list(): QuickRange[] {
        return this.props.ranges ?? QUICK_RANGES;
    }

    private static roomLayout(): PickerLayout {
        const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
        return pickerLayout(document.documentElement.clientWidth, document.documentElement.clientHeight, coarse);
    }

    private resize = () => {
        const layout = TimePicker.roomLayout();
        if (layout !== this.state.layout) this.setState({ layout });
        else this.place();
    };

    /**
     * The panel is drawn on the page itself (a Perspective container cuts off what overflows it,
     * and a time range at the top of a dashboard sits in a short one), at the picker's right edge
     * just under it, as if it were inside. It is moved to stay in the window: right when the
     * picker is near the left edge, above the picker when there is no room under it, and it
     * scrolls when it fits neither.
     */
    private place = () => {
        const root = this.root.current;
        const layer = this.layer.current;
        const panel = layer?.querySelector<HTMLElement>('[data-testid="pcu-tp-panel"]');
        if (!root || !layer || !panel) return;
        const a = root.getBoundingClientRect();
        layer.style.left = `${a.right}px`;
        layer.style.top = `${a.top}px`;
        // (A sheet sits at the bottom of the screen: nothing to place.)
        if (getComputedStyle(panel).position !== 'absolute') return;
        panel.style.right = '';
        panel.style.top = `${a.height + 4}px`;
        panel.style.maxHeight = '';
        const r = panel.getBoundingClientRect();
        const vw = document.documentElement.clientWidth;
        const vh = document.documentElement.clientHeight;
        const shift = Math.min(Math.max(0, 8 - r.left), Math.max(0, vw - 8 - r.right));
        if (shift > 0) panel.style.right = `${-shift}px`;
        if (r.bottom <= vh - 8) return;
        if (a.top - r.height - 4 >= 8) {
            panel.style.top = `${-(r.height + 4)}px`;
            return;
        }
        // Neither under nor above: from the top of the window, as high as it is.
        panel.style.top = `${8 - a.top}px`;
        panel.style.maxHeight = `${vh - 16}px`;
    };

    private outside = (e: MouseEvent) => {
        const t = e.target as Node;
        if (this.state.open && this.root.current && !this.root.current.contains(t) && !this.layer.current?.contains(t)) {
            this.close();
        }
    };

    private close = () => this.setState({ open: false, anchor: null, hover: null });

    private open() {
        const p = this.props;
        const now = Date.now();
        const layout = TimePicker.roomLayout();
        const text = rangeText(p.start, p.end, p.live, p.tz, p.expr);
        // (A range that moves with the clock is shown to the minute: its seconds are noise.)
        const moving = p.live || isRelative(text.from);
        const from = moving ? toMinute(edgeText(p.start, p.tz)) : edgeText(p.start, p.tz);
        const to = p.live ? toMinute(edgeText(now, p.tz)) : edgeText(p.end, p.tz, p.start);
        const days = rangeDays(p.start, p.end, p.tz);
        const mode = opensAsExpression(p.expr, this.list()) ? 'expr' : 'dates';
        // (On a phone one section is open: the quick ranges when the range is one of them, else your own.)
        const quick = quickRanges(p.tz, now, p.maxRange, this.list()).some((r) => this.isRange(r, { start: p.start, end: p.end, live: p.live, expr: p.expr }));
        this.setState({
            open: true, layout, mode, from, to, toNow: p.live, exprFrom: text.from, exprTo: text.to,
            rel: isRelative(text.from) ? text : null,
            opened: { dates: { from: edgeInput(from), to: p.live ? 'now' : edgeInput(to) }, expr: text },
            anchor: null, hover: null, month: viewMonth(days.first, days.last, layout === 'two' ? 2 : 1), error: null, search: '', allChips: false,
            calFocus: null, quickFocus: null, section: quick ? 'quick' : 'custom'
        }, () => {
            if (layout === 'sheet') {
                this.layer.current?.querySelector<HTMLElement>('[data-testid="pcu-tp-panel"]')?.focus();
                if (this.state.section === 'custom') this.showSelectedDays();
            } else {
                this.first.current?.focus();
            }
        });
    }

    /** Whether a quick range is the range given (by its expression, else by its times). */
    private isRange(r: ResolvedQuickRange, cur: { start: number; end: number; live: boolean; expr?: RangeExpr }): boolean {
        if (r.disabled) return false;
        if (cur.expr) return r.from === cur.expr.from && r.to === cur.expr.to;
        return r.live === cur.live && Math.abs(r.end - r.start - (cur.end - cur.start)) < 1000 && (cur.live || Math.abs(r.start - cur.start) < 1000);
    }

    /** In the sheet: the calendar scrolled so the range's days are in view (they sat below the fold). */
    private showSelectedDays() {
        const panel = this.layer.current?.querySelector<HTMLElement>('[data-testid="pcu-tp-panel"]');
        const days = panel?.querySelectorAll<HTMLElement>('.pcu-tp__day--start, .pcu-tp__day--end, .pcu-tp__day--in');
        const cal = panel?.querySelector<HTMLElement>('[data-testid="pcu-calendar"]');
        const target = days && days.length ? days[days.length - 1] : cal;
        target?.scrollIntoView({ block: 'nearest' });
    }

    /** The calendar's keys: the focus moves by day, week or month, and the months shown follow it. */
    private calKey = (e: React.KeyboardEvent, day: DayKey) => {
        const next = dayByKey(day, e.key, e.shiftKey);
        if (!next) return;
        e.preventDefault();
        const s = this.state;
        const count = s.layout === 'two' ? 2 : 1;
        const [y, m] = next.split('-').map(Number);
        const first = s.month.year * 12 + s.month.month;
        const at = y * 12 + m;
        const month = at < first ? { year: y, month: m } : at > first + count - 1 ? addMonths({ year: y, month: m }, 1 - count) : s.month;
        this.setState({ calFocus: next, month }, () => {
            this.layer.current?.querySelector<HTMLElement>(`[data-testid="pcu-tp-day"][data-day="${next}"]`)?.focus();
        });
    };

    /** The quick list is one Tab stop: the arrow keys, Home and End move through its entries. */
    private quickKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const steps: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
        if (!(e.key in steps) && e.key !== 'Home' && e.key !== 'End') return;
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-qi]'));
        const at = items.indexOf(document.activeElement as HTMLElement);
        if (at < 0) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, at + steps[e.key]));
        this.setState({ quickFocus: Number(items[next].dataset.qi) });
        items[next].focus();
    };

    /** The focus stays in the panel while it is open: Tab from its last control goes to its first, and back. */
    private trapTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== 'Tab') return;
        const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button, input, [tabindex]'))
            .filter((x) => x.tabIndex >= 0 && !(x as HTMLButtonElement).disabled && x.offsetParent !== null);
        if (!all.length) return;
        const first = all[0];
        const last = all[all.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === e.currentTarget)) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && active === last) {
            e.preventDefault();
            first.focus();
        }
    };

    /** What Apply would do now: the range, or what is wrong and where. */
    private target(now: number): { ok: true; start: number; end: number; live: boolean; expr?: RangeExpr; from: string; to: string }
        | { ok: false; error: PanelError } {
        const p = this.props;
        const s = this.state;
        let from: string;
        let to: string;
        let opened: { from: string; to: string };
        if (s.mode === 'expr') {
            from = s.exprFrom.trim();
            to = s.exprTo.trim();
            opened = s.opened.expr;
        } else if (s.rel) {
            from = s.rel.from;
            to = s.rel.to;
            opened = s.rel;
        } else {
            const r = resolveEdges({ from: s.from, to: s.to, toNow: s.toNow }, p.tz, now, Infinity);
            if (!r.ok) {
                return { ok: false, error: { field: r.field, part: 'part' in r ? r.part : undefined, text: r.error,
                    also: r.also && { field: r.also.field, part: r.also.part, text: r.also.error } } };
            }
            from = edgeInput(s.from);
            to = s.toNow ? 'now' : edgeInput(s.to);
            opened = s.opened.dates;
        }
        // With the span locked, a changed From moves To with it, and a changed To moves From.
        const fromOnly = from !== opened.from && to === opened.to;
        const toOnly = to !== opened.to && from === opened.from;
        if (p.spanLock && (fromOnly || toOnly)) {
            const span = p.end - p.start;
            const edge = fromOnly ? parseTime(from, p.tz, now) : parseTime(to, p.tz, now, true);
            if (edge === null) {
                return { ok: false, error: { field: fromOnly ? 'from' : 'to', text: `"${fromOnly ? from : to}" is not a time.` } };
            }
            return fromOnly ? { ok: true, start: edge, end: edge + span, live: false, from, to }
                : { ok: true, start: edge - span, end: edge, live: /^now$/i.test(to), from, to };
        }
        const r = resolveRange(from, to, p.tz, now, p.maxRange);
        if (!r.ok) return { ok: false, error: { field: r.field, text: r.error, also: r.also && { field: r.also.field, text: r.also.error } } };
        return { ...r, from, to };
    }

    private apply = () => {
        const t = this.target(Date.now());
        if (!t.ok) {
            this.setState({ error: t.error });
            return;
        }
        remember(t.from, t.to);
        this.close();
        this.props.onApply(t.start, t.end, t.live, t.expr);
    };

    /** A quick or recent range: applied at once, as it is (the span lock leaves it alone). */
    private applyRange(from: string, to: string, keep: boolean) {
        const p = this.props;
        const r = resolveRange(from, to, p.tz, Date.now(), p.maxRange);
        if (!r.ok) return;
        if (keep) remember(from, to);
        this.close();
        p.onApply(r.start, r.end, r.live, r.expr);
    }

    private pick(day: DayKey) {
        const p = this.props;
        const s = this.state;
        const r = pickDay(day, { anchor: s.anchor, spanLock: p.spanLock, span: p.end - p.start, fromTime: s.from.time, tz: p.tz });
        // A day picked is a range of dates: the expressions give way to the date and time fields.
        this.setState({ mode: 'dates', from: r.from, to: r.to, toNow: false, rel: null, anchor: r.anchor, error: null });
    }

    private setEdge(field: Field, part: 'date' | 'time', value: string) {
        const s = this.state;
        const edge = { ...(field === 'from' ? s.from : s.toNow ? toMinute(edgeText(Date.now(), this.props.tz)) : s.to), [part]: value };
        // (Typing in To ends Now; any change makes the range a fixed one.)
        if (field === 'from') this.setState({ from: edge, rel: null, error: null, anchor: null });
        else this.setState({ to: edge, toNow: false, rel: null, error: null, anchor: null });
    }

    private toggleNow() {
        const s = this.state;
        this.setState({ toNow: !s.toNow, to: s.toNow ? toMinute(edgeText(Date.now(), this.props.tz)) : s.to, rel: null, error: null, anchor: null });
    }

    private switchMode() {
        const p = this.props;
        const s = this.state;
        if (s.mode === 'dates') {
            const from = s.rel ? s.rel.from : edgeInput(s.from);
            const to = s.rel ? s.rel.to : s.toNow ? 'now' : edgeInput(s.to);
            this.setState({ mode: 'expr', exprFrom: from, exprTo: to, error: null, anchor: null },
                () => this.first.current?.focus());
            return;
        }
        const r = resolveRange(s.exprFrom, s.exprTo, p.tz, Date.now());
        const next: Partial<State> = { mode: 'dates', error: null, anchor: null };
        if (r.ok) {
            Object.assign(next, { from: edgeText(r.start, p.tz), to: edgeText(r.end, p.tz, r.start), toNow: r.live,
                rel: r.expr && isRelative(r.expr.from) ? r.expr : null });
            const days = rangeDays(r.start, r.end, p.tz);
            next.month = viewMonth(days.first, days.last, s.layout === 'two' ? 2 : 1);
        }
        this.setState(next as State, () => this.first.current?.focus());
    }

    private keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            this.apply();
        }
    };

    /**
     * The quick ranges, the one that is the range in the panel checked (the range being picked,
     * not the one applied before). tabStop: the index of the entry the Tab key stops at.
     */
    private renderQuick(list: ResolvedQuickRange[], sheet: boolean, cur: { start: number; end: number; live: boolean; expr?: RangeExpr },
        tabStop: number) {
        const t = this.context;
        const exact = cur.expr ? list.find((r) => !r.disabled && r.from === cur.expr!.from && r.to === cur.expr!.to) : undefined;
        const isOn = (r: ResolvedQuickRange) => (exact ? r === exact : this.isRange(r, { ...cur, expr: undefined }));
        return list.map((r, i) => {
            const on = isOn(r);
            const label = t(r.label);
            const disabled = r.disabled && t(r.disabled);
            return (
                <button key={`${i}|${r.label}`} type="button" role="menuitemradio" aria-checked={on} data-qi={i} tabIndex={i === tabStop ? 0 : -1}
                    className={`pcu-tp__range${on ? ' pcu-tp__range--on' : ''}`} data-testid="pcu-tp-quick-item" data-from={r.from}
                    aria-disabled={r.disabled ? true : undefined} aria-label={disabled ? `${label}: ${disabled}` : undefined}
                    title={disabled ?? t('{0} to {1}', r.from, r.to)}
                    onClick={() => { if (!r.disabled) this.applyRange(r.from, r.to, false); }}>
                    {/* (The check and the warning sign are drawn by the style sheet: the entry's text is its label.) */}
                    {!sheet && <span className="pcu-tp__check" aria-hidden="true" />}
                    <span className="pcu-tp__rangetext">{label}</span>
                    {r.disabled ? <span className="pcu-tp__warn" aria-hidden="true" />
                        : on && r.live && !sheet ? <span className="pcu-live__dot pcu-tp__dot" title={t('Follows the clock')} /> : !sheet && <span />}
                </button>
            );
        });
    }

    private renderRanges(now: number) {
        const t = this.context;
        const p = this.props;
        const s = this.state;
        const sheet = s.layout === 'sheet';
        const all = quickRanges(p.tz, now, p.maxRange, this.list());
        for (const r of all) {
            if (r.disabled && !/^Longer/.test(r.disabled) && !warned.has(`${r.from}|${r.to}`)) {
                warned.add(`${r.from}|${r.to}`);
                console.warn(`PowerChart Ultra: the quick range "${r.label}" (${r.from} to ${r.to}) is left out: ${r.disabled}`);
            }
        }
        if (!all.length) return null;
        const q = s.search.trim().toLowerCase();
        const search = !sheet && all.length > SEARCH_ABOVE;
        const shown = q ? all.filter((r) => t(r.label).toLowerCase().includes(q) || r.label.toLowerCase().includes(q) || r.from.toLowerCase().includes(q)) : all;
        // (In the sheet, the first eight as chips and the rest a tap away.)
        const chips = sheet && !s.allChips && all.length > SHEET_CHIPS + 1 ? all.slice(0, SHEET_CHIPS) : shown;
        const recent = sheet ? [] : readRecent().slice(0, SHOWN_RECENT).map((r) => ({ ...r, res: resolveRange(r.from, r.to, p.tz, now, p.maxRange) }))
            .filter((r) => r.res.ok);
        // The range in the panel (as picked so far), else the one applied.
        const target = this.target(now);
        const cur = target.ok ? { start: target.start, end: target.end, live: target.live, expr: target.expr && isRelative(target.expr.from) ? target.expr : undefined }
            : { start: p.start, end: p.end, live: p.live, expr: p.expr };
        // (One Tab stop: the entry last moved to, else the checked one, else the first.)
        const checked = chips.findIndex((r) => (cur.expr ? !r.disabled && r.from === cur.expr.from && r.to === cur.expr.to
            : this.isRange(r, { ...cur, expr: undefined })));
        const more = chips.length < all.length && !q;
        // (Why an entry is off, in words: its sign says only that it is.)
        const off = quickRangesOff(chips, p.maxRange);
        const count = chips.length + (more ? 1 : 0) + recent.length;
        const tabStop = s.quickFocus !== null && s.quickFocus < count ? s.quickFocus : Math.max(0, checked);
        return (
            <div className="pcu-tp__ranges" role="menu" aria-label={t('Quick ranges')} data-testid="pcu-tp-quick" onKeyDown={this.quickKey}>
                {!sheet && <div className="pcu-tp__heading">{t('Quick ranges')}</div>}
                {search && <input type="search" className="pcu-input pcu-tp__search" placeholder={t('Search quick ranges')} value={s.search}
                    aria-label={t('Search quick ranges')} data-testid="pcu-tp-search" onChange={(e) => this.setState({ search: e.target.value })} />}
                {this.renderQuick(chips, sheet, cur, tabStop)}
                {q && shown.length === 0 && <div className="pcu-tp__none">{t('No quick range matches.')}</div>}
                {off && <div className="pcu-tp__off" data-testid="pcu-tp-quick-off">{t(off)}</div>}
                {more && (
                    <button type="button" className="pcu-tp__range pcu-tp__more" data-testid="pcu-tp-more" aria-expanded={false}
                        data-qi={chips.length} tabIndex={tabStop === chips.length ? 0 : -1}
                        onClick={() => this.setState({ allChips: true })}>{t('All {0} quick ranges', all.length)} ▾</button>
                )}
                {recent.length > 0 && <>
                    <div className="pcu-tp__sep" role="separator" />
                    <div className="pcu-tp__heading">{t('Recent')}</div>
                    {recent.map((r, k) => {
                        const qi = chips.length + (more ? 1 : 0) + k;
                        const res = r.res as { ok: true; start: number; end: number; live: boolean; expr?: RangeExpr };
                        // (A relative range that has no name is listed as typed: its times move with the clock.)
                        const named = KNOWN_RANGES.some((k) => k.from === r.from && k.to === r.to) || this.list().some((k) => k.from === r.from && k.to === r.to)
                            || (r.to === 'now' && !r.from.includes('/')) || !/now/i.test(`${r.from}${r.to}`);
                        return (
                            <button key={`${r.from}|${r.to}`} type="button" role="menuitem" className="pcu-tp__range" data-testid="pcu-tp-recent-item"
                                data-qi={qi} tabIndex={tabStop === qi ? 0 : -1}
                                title={t('{0} to {1}', r.from, r.to)} onClick={() => this.applyRange(r.from, r.to, true)}>
                                <span className="pcu-tp__check" />
                                <span className="pcu-tp__rangetext">{named ? t(rangeLabel(res.start, res.end, res.live, p.tz, now, res.expr, this.list()))
                                    : t('{0} to {1}', r.from, r.to)}</span>
                                <span />
                            </button>
                        );
                    })}
                </>}
            </div>
        );
    }

    /**
     * From and To. error: what is wrong now (as typed so far, or when Apply was pressed): said under
     * the field it is about, which has a red edge; the other field keeps saying what it stands for.
     */
    private renderEdges(now: number, error: PanelError | null) {
        const t = this.context;
        const p = this.props;
        const s = this.state;
        // (The error about a field: From's, or To's, which can be wrong at the same time.)
        const about = (field: Field): PanelError | null => (error?.field === field ? error : error?.also?.field === field ? error.also : null);
        const bad = (field: Field, part?: 'date' | 'time') => {
            if (error?.field === 'range') return true;
            const e = about(field);
            return !!e && (!part || !e.part || e.part === part);
        };
        const cls = (field: Field, part: 'date' | 'time') => `pcu-input pcu-tp__${part}${bad(field, part) ? ' pcu-invalid' : ''}`;
        const errorId = (field: Field) => `pcu-tp-${this.uid}-${field}-error`;
        // (An expression that does not read gets a word on what it is made of.)
        const fieldError = (field: Field) => {
            const e = about(field);
            return e ? (
                <span className="pcu-tp__fielderror" id={errorId(field)} role="alert" data-testid={`pcu-tp-${field}-error`}>
                    {t(e.text)}{s.mode === 'expr' && (field === 'from' || !error?.also) ? ` ${t(EXPR_HINT)}` : ''}</span>) : null;
        };
        const aria = (field: Field, part?: 'date' | 'time') => (bad(field, part) && about(field)
            ? { 'aria-invalid': true, 'aria-describedby': errorId(field) } : bad(field, part) ? { 'aria-invalid': true } : {});
        const link = (
            <button type="button" className="pcu-tp__mode" data-testid="pcu-tp-mode" onClick={() => this.switchMode()}>
                {t(s.mode === 'expr' ? 'Dates and times' : 'Relative expression')}</button>
        );
        const linkOnFrom = s.layout === 'one';
        const shownTo = s.toNow ? toMinute(edgeText(now, p.tz)) : s.to;
        const exprField = (field: Field, label: string) => {
            const value = field === 'from' ? s.exprFrom : s.exprTo;
            const meaning = expressionMeaning(value, p.tz, now, field === 'to');
            return <>
                <input ref={field === 'from' ? this.first : undefined} type="text" className={`pcu-input pcu-tp__expr${bad(field) ? ' pcu-invalid' : ''}`}
                    value={value} spellCheck={false} autoComplete="off" data-testid={`pcu-tp-${field}`} aria-label={t(label)} {...aria(field)}
                    placeholder={field === 'from' ? 'now-6h, now/d, 2026-11-26 08:00' : 'now, now/d, 2026-11-26 16:00'} title={t(EXPR_HELP)}
                    onChange={(e) => this.setState({ [field === 'from' ? 'exprFrom' : 'exprTo']: e.target.value, error: null } as unknown as State)}
                    onKeyDown={this.keys} />
                {fieldError(field) ?? <span className="pcu-tp__resolved" data-testid={`pcu-tp-${field}-resolved`}>{meaning ? t(meaning) : '\u00a0'}</span>}
            </>;
        };
        return (
            <div className="pcu-tp__edges">
                <div className="pcu-tp__edge">
                    <div className="pcu-tp__label"><span>{t('From')}</span>{linkOnFrom && link}</div>
                    {s.mode === 'expr' ? exprField('from', 'From') : (
                        <div className="pcu-tp__inputs">
                            <input ref={this.first} type="text" inputMode="numeric" className={cls('from', 'date')} value={s.from.date} spellCheck={false}
                                autoComplete="off" aria-label={t('From date')} placeholder="YYYY-MM-DD" data-testid="pcu-tp-from-date" {...aria('from', 'date')}
                                onChange={(e) => this.setEdge('from', 'date', e.target.value)} onKeyDown={this.keys} />
                            <input type="text" inputMode="numeric" className={cls('from', 'time')} value={s.from.time} spellCheck={false}
                                autoComplete="off" aria-label={t('From time')} placeholder="HH:mm" data-testid="pcu-tp-from-time" {...aria('from', 'time')}
                                onChange={(e) => this.setEdge('from', 'time', e.target.value)} onKeyDown={this.keys} />
                        </div>
                    )}
                    {s.mode === 'dates' && fieldError('from')}
                </div>
                <div className="pcu-tp__edge">
                    <div className="pcu-tp__label"><span>{t('To')}</span>{!linkOnFrom && link}</div>
                    {s.mode === 'expr' ? exprField('to', 'To') : (
                        <div className="pcu-tp__inputs">
                            <button type="button" className="pcu-tp__now" aria-pressed={s.toNow} data-testid="pcu-tp-now"
                                title={t(s.toNow ? 'To is now: the range follows the clock. Click to end it at a time of your own.'
                                    : 'End the range now and follow the clock (Live)')}
                                onClick={() => this.toggleNow()}>
                                {s.toNow && <span className="pcu-live__dot pcu-tp__dot" aria-hidden="true" />}{t('Now')}</button>
                            <input type="text" inputMode="numeric" className={`${cls('to', 'date')}${s.toNow ? ' pcu-tp__input--now' : ''}`}
                                value={shownTo.date} spellCheck={false} autoComplete="off" aria-label={t('To date')} placeholder="YYYY-MM-DD"
                                data-testid="pcu-tp-to-date" {...aria('to', 'date')} onChange={(e) => this.setEdge('to', 'date', e.target.value)} onKeyDown={this.keys} />
                            <input type="text" inputMode="numeric" className={`${cls('to', 'time')}${s.toNow ? ' pcu-tp__input--now' : ''}`}
                                value={shownTo.time} spellCheck={false} autoComplete="off" aria-label={t('To time')} placeholder="HH:mm"
                                data-testid="pcu-tp-to-time" {...aria('to', 'time')} onChange={(e) => this.setEdge('to', 'time', e.target.value)}
                                onKeyDown={this.keys} />
                        </div>
                    )}
                    {s.mode === 'dates' && fieldError('to')}
                </div>
            </div>
        );
    }

    private renderSummary(now: number) {
        const t = this.context;
        const p = this.props;
        const s = this.state;
        // (Between the two clicks, or with the span locked: the range the day pointed at would give.)
        const preview = s.hover && !s.error && (s.anchor || (p.spanLock && s.mode === 'dates'))
            ? resolveEdges({ ...pickDay(s.hover, { anchor: s.anchor, spanLock: p.spanLock, span: p.end - p.start, fromTime: s.from.time, tz: p.tz }),
                toNow: false }, p.tz, now, p.maxRange) : null;
        const target = preview?.ok ? { ...preview, from: '', to: '' } : this.target(now);
        // (An error of From or To is said under its field; one of the range as a whole here.)
        const error0 = s.error ?? (target.ok ? null : target.error);
        const error = error0 && error0.field === 'range' ? error0 : null;
        const hint = s.anchor ? 'Now click the last day.' : p.spanLock && s.mode === 'dates' ? 'Span locked: a click moves the range to that day.' : null;
        return (
            <div className="pcu-tp__summary" data-testid="pcu-tp-summary">
                {error ? <span className="pcu-tp__error" role="alert">{t(error.text)}</span> : hint && <span className="pcu-tp__hint">{t(hint)}</span>}
                {target.ok && <span className="pcu-tp__result">
                    <span className="pcu-tp__what">{describeRange(target.start, target.end, target.live, p.tz, now, !!target.expr && isRelative(target.expr.from), t)}</span>
                    <span className="pcu-tp__span" data-testid="pcu-tp-span">{shortSpan(target.end - target.start)}</span></span>}
            </div>
        );
    }

    private renderPanel() {
        const t = this.context;
        const p = this.props;
        const s = this.state;
        const now = Date.now();
        const sheet = s.layout === 'sheet';
        // The calendar marks the range in the fields (the days it would be now, for a relative one).
        const target = this.target(now);
        const selected = target.ok ? rangeDays(target.start, target.end, p.tz) : null;
        const lockedStart = p.spanLock && !s.anchor && s.hover ? parseTime(`${s.hover} ${s.from.time}`, p.tz, now) : null;
        const marks = { selected, anchor: s.anchor, hover: s.hover, today: dayOf(now, p.tz), maxRange: p.maxRange, tz: p.tz,
            locked: lockedStart === null ? null : rangeDays(lockedStart, lockedStart + (p.end - p.start), p.tz) };
        const error = s.error ?? (target.ok ? null : target.error);
        // The calendar's one Tab stop: the day moved to, else the first day clicked, the range's first
        // day or today when in view, else the first of the first month shown.
        const count = s.layout === 'two' ? 2 : 1;
        const inView = (d: DayKey | null | undefined): d is DayKey => {
            if (!d) return false;
            const [y, m] = d.split('-').map(Number);
            const at = y * 12 + m - (s.month.year * 12 + s.month.month);
            return at >= 0 && at < count;
        };
        const firstShown = `${s.month.year}-${String(s.month.month).padStart(2, '0')}-01`;
        const focusDay = [s.calFocus, s.anchor, selected?.first, selected?.last, marks.today].find(inView) ?? firstShown;
        const custom = !sheet || s.section === 'custom';
        const quick = !sheet || s.section === 'quick';
        const section = (which: 'quick' | 'custom', label: string) => (
            <button type="button" className="pcu-tp__section" aria-expanded={s.section === which} data-testid={`pcu-tp-section-${which}`}
                onClick={() => this.setState({ section: s.section === which ? (which === 'quick' ? 'custom' : 'quick') : which },
                    () => { if (this.state.section === 'custom') this.showSelectedDays(); })}>
                <span>{t(label)}</span>
                {which === 'custom' && s.section !== 'custom' && target.ok && (
                    <span className="pcu-tp__sectionwhat">{describeRange(target.start, target.end, target.live, p.tz, now, !!target.expr && isRelative(target.expr.from), t)}</span>)}
                <span aria-hidden="true" className="pcu-caret">{s.section === which ? '\u25b4' : '\u25be'}</span>
            </button>
        );
        return (
            <div className={`pcu-tp__panel pcu-tp__panel--${s.layout}${this.list().length ? '' : ' pcu-tp__panel--bare'}`} role="dialog" aria-label={t('Time range')} data-testid="pcu-tp-panel"
                data-layout={s.layout} tabIndex={-1}
                onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                        e.stopPropagation();
                        this.close();
                    } else {
                        this.trapTab(e);
                    }
                }}>
                {sheet && (
                    <div className="pcu-tp__title">
                        <h4 className="pcu-h">{t('Time range')}</h4>
                        <button type="button" className="pcu-icon" aria-label={t('Close')} data-testid="pcu-tp-close" onClick={this.close}>×</button>
                    </div>
                )}
                {sheet && section('quick', 'Quick ranges')}
                {quick && this.renderRanges(now)}
                {sheet && section('custom', 'Custom range')}
                {custom && <div className="pcu-tp__main">
                    {this.renderEdges(now, error)}
                    {s.mode === 'dates' && s.rel && (
                        <div className="pcu-tp__rel" data-testid="pcu-tp-relative">
                            {t('Relative')}: <code>{s.rel.from}</code> {t('to')} <code>{s.rel.to}</code>, {t('kept when the chart is saved or linked.')}
                            {' '}{t('Changing a date or time makes it a fixed range.')}</div>
                    )}
                    <RangeCalendar month={s.month} count={count} marks={marks} focusDay={focusDay} onKey={this.calKey}
                        onMonth={(n) => this.setState({ month: addMonths(s.month, n), calFocus: null })}
                        onPick={(day) => { this.setState({ calFocus: day }); this.pick(day); }}
                        onHover={(hover) => { if (hover !== s.hover && (s.anchor || p.spanLock || hover === null)) this.setState({ hover }); }} />
                    {this.renderSummary(now)}
                </div>}
                <div className="pcu-tp__foot">
                    <span className="pcu-tp__zone" title={t('Times are shown and typed in the chart\'s time zone')}>
                        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 4.2V8l2.6 1.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                        {p.tz} <span className="pcu-tp__offset">{offsetLabel(p.end, p.tz)}</span></span>
                    <label className="pcu-check pcu-tp__lockspan" title={t('Moving the range or typing one edge keeps the span; zooming is off')}>
                        <input type="checkbox" checked={p.spanLock} data-testid="pcu-spanlock"
                            onChange={(e) => p.onSpanLock(e.target.checked)} /> {t('Lock the span')}</label>
                    <span className="pcu-spacer" />
                    <button type="button" className="pcu-btn" data-testid="pcu-tp-cancel" onClick={this.close}>{t('Cancel')}</button>
                    <button type="button" className="pcu-btn pcu-btn--primary" data-testid="pcu-tp-apply" onClick={this.apply}
                        disabled={!target.ok} title={target.ok ? undefined : t('Put right what is marked first')}>{t('Apply')}</button>
                </div>
            </div>
        );
    }

    render() {
        const t = this.context;
        const p = this.props;
        const rawLabel = rangeLabel(p.start, p.end, p.live, p.tz, Date.now(), p.expr, p.ranges, p.exprTz);
        const parts = splitRangeLabel(rawLabel);
        const second = parts && t('to {0}', parts[1].slice('to '.length));
        const label = parts ? `${parts[0]} ${second}` : t(rawLabel);
        const sheet = this.state.layout === 'sheet';
        return (
            <div className={`pcu-tp${p.compact ? ' pcu-tp--compact' : ''}`} ref={this.root}>
                <div className="pcu-tp__bar" role="group" aria-label={t('Time range')}>
                    <button type="button" className="pcu-btn pcu-tp__shift" aria-label={t('Move the range back by half')}
                        title={t('Back by half the range')} data-testid="pcu-shift-back" onClick={() => p.onShift(-1)}>‹</button>
                    <button type="button" className={`pcu-btn pcu-tp__button${this.state.open ? ' pcu-btn--on' : ''}`}
                        aria-haspopup="dialog" aria-expanded={this.state.open} data-testid="pcu-range"
                        title={t('{0} to {1} ({2})', formatLong(p.start, p.tz), formatLong(p.end, p.tz), p.tz)
                            + (p.limited ? '\n' + t('Limited by this chart\'s configuration to {0}: the charts it is synchronised with show more.', shortSpan(p.maxRange)) : '')}
                        onClick={() => (this.state.open ? this.close() : this.open())}>
                        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 4.2V8l2.6 1.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                        {/* (A fixed range in a narrow button: its start, and "to" its end on a second line when it does not fit on one.) */}
                        {p.compact && parts
                            ? <span className="pcu-tp__text pcu-tp__text--split" data-testid="pcu-range-label" aria-label={label}>
                                <span>{parts[0]}</span> <span>{second}</span></span>
                            : <span className="pcu-tp__text" data-testid="pcu-range-label">{label}</span>}
                        {/^(\d|now)/.test(rawLabel) && <span className="pcu-tp__dur" data-testid="pcu-range-span">{shortSpan(p.end - p.start)}</span>}
                        {p.limited && <span className="pcu-tp__dur pcu-tp__limited" data-testid="pcu-range-limited">
                            {t(p.compact ? 'limited' : 'limited by configuration')}</span>}
                        {p.spanLock && <svg className="pcu-tp__lock" viewBox="0 0 16 16" width="12" height="12" aria-label={t('span locked')} data-testid="pcu-span-locked"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5.3 7V5a2.7 2.7 0 015.4 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>}
                        <span aria-hidden="true" className="pcu-caret">▾</span>
                    </button>
                    <button type="button" className="pcu-btn pcu-tp__shift" aria-label={t('Move the range forward by half')}
                        title={t(p.live ? 'Already at now' : 'Forward by half the range')} disabled={p.live}
                        data-testid="pcu-shift-forward" onClick={() => p.onShift(1)}>›</button>
                    {!p.compact && <button type="button" className="pcu-btn pcu-tp__zoom" aria-label={t('Zoom out')}
                        title={t(p.spanLock ? 'The span is locked: unlock it in the time picker to zoom out' : 'Zoom out: twice the range')}
                        disabled={p.spanLock} data-testid="pcu-zoom-out" onClick={p.onZoomOut}>
                        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M10.6 10.6L14 14M4.8 7h4.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                    </button>}
                    <button type="button" className={`pcu-btn pcu-live${p.live ? ' pcu-btn--on pcu-live--on' : ''}`}
                        aria-pressed={p.live} data-testid="pcu-live"
                        title={t(p.live ? 'Following the clock: click to stop here' : 'Go to now and follow the clock')}
                        onClick={() => p.onLive(!p.live)}>
                        <span className="pcu-live__dot" aria-hidden="true" />{t('Live')}</button>
                </div>
                {this.state.open && ReactDOM.createPortal(
                    <div className="pcu pcu-layer" ref={this.layer}>
                        {sheet && <div className="pcu-tp__scrim" onClick={this.close} />}
                        {this.renderPanel()}
                    </div>, document.body)}
            </div>
        );
    }
}
