/**
 * The legend's head, right of the folders the pens share: the comparisons (as many as fit, the
 * rest in a list behind "+N"), comparisons whose earlier bars could not be read, the alarm count
 * with its list of alarm periods, and what is wrong with notes. Plain components: the chart works
 * out what they show and hands it in, with what a click does.
 */
import * as React from 'react';
import { Translation } from './translation';
import { compareDash, compareInkCss, Comparison } from '../chart/compare';
import { formatShort } from '../chart/format';
import { AlarmEvent, alarmCss } from '../chart/options';
import { Swatch } from './Legend';
import { plural } from './SidePanel';
import { CompareError } from '../chart/legend';

/** Bringing a comparison forward: pointed at (null: let go), tapped (again: lets go). */
export interface CompareFocus {
    /** The comparison brought forward now (pointed at or tapped), by its index. */
    on: number | null;
    /** The comparison tapped, which stays in front. */
    pinned: number | null;
    point(index: number | null): void;
    tap(index: number): void;
}

/** How a comparison is drawn, in a tooltip's words. */
function drawnAs(c: Comparison): string {
    return c.ref ? 'a reference period, drawn from the same start, thicker and dashed in each pen\'s colour'
        : c.source === 'capsule' ? 'drawn from the same start in this colour' : 'drawn in a lighter shade on the same axes, in this dash';
}

function CompareSwatch(props: { c: Comparison }) {
    return <Swatch pen={{ color: props.c.ref ? 'var(--pcu-ink)' : props.c.color ?? compareInkCss(props.c.index), dash: 'solid', style: 'line' }}
        compareDash={compareDash(props.c)} />;
}

/**
 * Every comparison, from the legend's "+N" (those that do not fit in its head): each with its
 * dash and start, and a tap brings it forward on the chart (again: lets go), as its key does.
 */
export function CompareList(props: { comparisons: Comparison[]; what(c: Comparison): string; focus: CompareFocus; onClose(): void;
    focusRef(el: HTMLElement | null): void }) {
    const t = React.useContext(Translation);
    const { comparisons, what, focus } = props;
    return (
        <div className="pcu-alarmlist pcu-cmplist" role="dialog" aria-label={t('Comparisons')} data-testid="pcu-compare-list" tabIndex={-1}
            ref={props.focusRef}>
            <div className="pcu-alarmlist__head">
                <span>{plural(comparisons.length, 'comparison', t)}: {t('tap one to bring it forward')}</span>
                <button type="button" className="pcu-icon" aria-label={t('Close')} data-testid="pcu-compare-list-close"
                    onClick={props.onClose}>×</button>
            </div>
            {comparisons.map((c) => (
                <button key={c.key} type="button" className={`pcu-cmplist__row${focus.on === c.index ? ' pcu-cmplist__row--on' : ''}`}
                    data-testid="pcu-compare-list-row" data-key={c.key} aria-pressed={focus.pinned === c.index}
                    title={`${what(c)}, ${t(drawnAs(c))}.`}
                    onPointerEnter={(e) => { if (e.pointerType === 'mouse') focus.point(c.index); }}
                    onPointerLeave={(e) => { if (e.pointerType === 'mouse') focus.point(null); }}
                    onClick={() => focus.tap(c.index)}>
                    <CompareSwatch c={c} />
                    <span className="pcu-cmplist__label">{c.label}</span>
                    <span className="pcu-cmplist__state">{focus.pinned === c.index ? t('In front') : ''}</span>
                </button>
            ))}
        </div>
    );
}

/** The alarm periods in the range: what, on which pen, how urgent, when; a click shows it. */
export function AlarmList(props: { alarms: AlarmEvent[]; penOf(a: AlarmEvent): string; tz: string;
    onShow(start: number, end: number, active: boolean): void; onClose(): void; focusRef(el: HTMLElement | null): void }) {
    const t = React.useContext(Translation);
    const items = props.alarms.slice().sort((a, b) => b.active - a.active);
    const show = (a: AlarmEvent) => props.onShow(a.active, a.clear ?? Date.now(), a.clear === undefined);
    return (
        <div className="pcu-alarmlist" role="dialog" aria-label={t('Alarm periods')} data-testid="pcu-alarm-list" tabIndex={-1}
            ref={props.focusRef}>
            <div className="pcu-alarmlist__head">
                <span>{plural(items.length, 'alarm period', t)} {t('in this range')}</span>
                <button type="button" className="pcu-icon" aria-label={t('Close')} data-testid="pcu-alarm-list-close"
                    onClick={props.onClose}>×</button>
            </div>
            <table>
                <thead><tr><th>{t('Alarm')}</th><th>{t('Pen')}</th><th>{t('Priority')}</th><th>{t('Active')}</th><th>{t('Cleared')}</th></tr></thead>
                <tbody>
                    {items.map((a, i) => (
                        <tr key={`${a.path}${a.active}${i}`} data-testid="pcu-alarm-row" tabIndex={0}
                            title={t('Show this period on the chart')}
                            onClick={() => show(a)}
                            onKeyDown={(e) => { if (e.key === 'Enter') show(a); }}>
                            <td className="pcu-alarmlist__name"><span className="pcu-alarmlist__dot" style={{ background: alarmCss(a.priorityLevel) }} />{a.label || a.name}</td>
                            <td className="pcu-alarmlist__pen">{props.penOf(a)}</td>
                            <td className="pcu-alarmlist__prio">{a.priority}</td>
                            <td className="pcu-alarmlist__from" data-label={t('Active')}>{formatShort(a.active, props.tz, 'date')}</td>
                            <td data-label={t('Cleared')} className={a.clear ? 'pcu-alarmlist__cleared' : 'pcu-alarmlist__active'}>{a.clear ? formatShort(a.clear, props.tz, 'date') : t('Still active')}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** What the legend's head shows. */
export interface LegendHeadProps {
    /** The comparisons, empty when no pen is visible; the first `shown` in the head, the rest behind "+N". */
    comparisons: Comparison[];
    shown: number;
    /** What a comparison shows, in words ("The same pens 1 day earlier"). */
    what(c: Comparison): string;
    focus: CompareFocus;
    compareListOpen: boolean;
    toggleCompareList(): void;
    /** Comparisons whose earlier bars could not be read for some pens: the pens' names, and why. */
    compareErrors: CompareError[];
    /** The alarm count and its list; an error instead; null: no alarms on this chart. */
    alarms: null | { error: string } | { list: AlarmEvent[]; truncated: boolean; open: boolean; toggle(): void; penOf(a: AlarmEvent): string;
        show(start: number, end: number, active: boolean): void };
    /** Notes that could not be read (why), or more than are shown; null: nothing to say. */
    notes: null | { error: string } | 'truncated';
    tz: string;
    focusRef(el: HTMLElement | null): void;
}

/** Whether the head has anything to show. */
export function headShows(p: Pick<LegendHeadProps, 'comparisons' | 'compareErrors' | 'alarms' | 'notes'>): boolean {
    return p.comparisons.length > 0 || p.compareErrors.length > 0 || p.alarms !== null || p.notes !== null;
}

export function LegendHead(p: LegendHeadProps) {
    const t = React.useContext(Translation);
    const { comparisons, shown, what, focus } = p;
    const rest = comparisons.slice(shown);
    const alarms = p.alarms;
    return (
        <>
            {/* Pointing at a comparison (or the keyboard on it) brings its curves and x-trace boxes forward
                and fades the rest, so crossing curves of earlier batches can be told apart; a tap keeps it so. */}
            {comparisons.slice(0, shown).map((c) => (
                <span key={c.key} className={`pcu-legend__compare${focus.on === c.index ? ' pcu-legend__compare--on' : ''}`} data-testid="pcu-legend-compare"
                    data-key={c.key} role="button" tabIndex={0} aria-pressed={focus.pinned === c.index}
                    title={`${what(c)}, ${t(drawnAs(c))}. ${t('Point at it or tap it to bring it forward.')}`}
                    onPointerEnter={(e) => { if (e.pointerType === 'mouse') focus.point(c.index); }}
                    onPointerLeave={(e) => { if (e.pointerType === 'mouse') focus.point(null); }}
                    // (Moved to with the keyboard only: a click focuses it too, and is a tap.)
                    onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) focus.point(c.index); }}
                    onBlur={() => focus.point(null)}
                    onClick={() => focus.tap(c.index)}
                    onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        e.preventDefault();
                        focus.tap(c.index);
                    }}>
                    <CompareSwatch c={c} />
                    {c.label}
                </span>
            ))}
            {rest.length > 0 && (
                // (A button: a touch screen has no tooltip. It lists every comparison, each with its
                // dash, to bring forward with a tap as the keys in the head do.)
                <span key="compare-more" className="pcu-alarms-wrap">
                    <button type="button" className="pcu-legend__compare pcu-legend__compare--more" data-testid="pcu-legend-compare-more"
                        aria-haspopup="dialog" aria-expanded={p.compareListOpen}
                        title={rest.map((c) => `${c.label}: ${what(c).toLowerCase()}`).join('\n')}
                        onClick={p.toggleCompareList}>
                        {shown === 0 ? t('{0} comparisons', comparisons.length) : `+${rest.length}`}
                    </button>
                    {p.compareListOpen && <CompareList comparisons={comparisons} what={what} focus={focus} onClose={p.toggleCompareList}
                        focusRef={p.focusRef} />}
                </span>
            )}
            {/* A comparison whose earlier bars could not be read for some pens says so beside it (the pens' own bars still show). */}
            {p.compareErrors.map((e) => e.incomplete ? (
                <span key={`compare-incomplete-${e.key}`} className="pcu-legend__error" data-testid="pcu-compare-incomplete" data-key={e.key}
                    title={`The bars of ${e.label.toLowerCase()} for ${e.names}: ${e.why}`}>⚠ {e.label}: {t('periods without a bar')}</span>
            ) : (
                <span key={`compare-error-${e.key}`} className="pcu-legend__error" data-testid="pcu-compare-error" data-key={e.key}
                    title={`The bars of ${e.label.toLowerCase()} could not be read for ${e.names}: ${e.why}`}>⚠ {e.label}: {e.names}</span>
            ))}
            {alarms && 'error' in alarms && (
                <span key="alarm-error" className="pcu-legend__error" title={alarms.error}>⚠ {t('Alarms')}: {alarms.error}</span>
            )}
            {alarms && 'list' in alarms && (
                <span key="alarms" className="pcu-alarms-wrap">
                    <button type="button" className="pcu-link pcu-legend__alarms" data-testid="pcu-alarm-count" disabled={alarms.list.length === 0}
                        aria-expanded={alarms.open}
                        title={t(alarms.truncated ? 'The journal has more alarms in this range: zoom in to see them all' : 'Click for the list of alarm periods')}
                        onClick={alarms.toggle}>
                        {alarms.list.length === 0 ? t('No alarms') : plural(alarms.list.length, 'alarm period', t)}
                        {alarms.truncated ? ', ' + t('more not shown') : ''}{alarms.list.length ? ' ▾' : ''}
                    </button>
                    {alarms.open && alarms.list.length > 0 && <AlarmList alarms={alarms.list} penOf={alarms.penOf} tz={p.tz} onShow={alarms.show}
                        onClose={alarms.toggle} focusRef={p.focusRef} />}
                </span>
            )}
            {p.notes && p.notes !== 'truncated' && (
                <span key="notes-error" className="pcu-legend__error" title={p.notes.error}>⚠ {t('Notes')}</span>
            )}
            {p.notes === 'truncated' && (
                <span key="notes-more" className="pcu-legend__more" data-testid="pcu-notes-truncated"
                    title={t('There are more notes in this range than the chart shows (the newest are shown): zoom in to see them all')}>
                    {t('Notes: more not shown')}</span>
            )}
        </>
    );
}
