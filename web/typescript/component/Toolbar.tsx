import * as React from 'react';
import { english, Translation } from './translation';
import { Actions } from '../chart/actions';
import { COMPARE_LABEL } from '../chart/compare';
import { CompareOffset, MarkerMode, MAX_COMPARISONS, PlotMode } from '../chart/state';
import { QuickRange, RangeExpr } from '../chart/timeRange';
import { TimePicker } from './TimePicker';
import type { DragTool } from './ChartCanvas';
import { starClass, starFailure, starIcon } from './Star';
import { starAction, StarStatus, starsText } from '../chart/favourites';
import { plotChoice } from '../chart/layout';
import { menuStep } from '../chart/focusStack';

/** A view of a condition's capsules: Chain View (end to end) or Capsule Time (over each other). */
export type ViewMode = 'chain' | 'capsule';
export const VIEW_LABEL: Record<ViewMode, string> = { chain: 'Chain View', capsule: 'Capsule Time' };
export const VIEW_GLYPH: Record<ViewMode, string> = { chain: '⛓', capsule: '⧉' };

/** The chart's conditions and the view of one that is on, as the View menu and the chart settings offer them. */
export interface ViewChoice {
    conditions?: Array<{ id: string; name: string }>;
    view?: { mode: ViewMode; cond: string } | null;
    /** Turns a view on, or off with null. */
    onView?(mode: ViewMode | null, cond?: string): void;
}

/** How the chart's pens share plots, as the Plots menu offers it. */
export type PlotLayout = 'single' | PlotMode;

export interface ToolbarProps extends ViewChoice {
    title: string;
    saved: boolean;
    changed: boolean;
    owner: string | null;
    visibility: string | null;
    /** The roles a chart shared with roles is shared with. */
    roles?: string[];
    /** The session user starred the saved chart on screen. */
    starred?: boolean;
    /** How many people starred it: a shared chart only, else null. */
    stars?: number | null;
    /** The session user may star charts (else the star says why not). */
    canStar?: boolean;
    onStar?(): void;
    /** A star change on its way or refused. */
    starStatus?: StarStatus;
    actions: Actions;
    readOnly: boolean;
    start: number;
    end: number;
    live: boolean;
    expr?: RangeExpr;
    /** The range is cut to the configuration's maximum range (its group's or Time Range's is longer). */
    limited?: boolean;
    spanLock: boolean;
    plots: PlotLayout;
    /**
     * Why the chart shows a plot per unit although the layout asks for one plot (stacked by the chart
     * itself: too narrow for its unit axes side by side, or too many of them).
     */
    autoStacked?: 'narrow' | 'many';
    /** Plots on screen now. */
    plotCount: number;
    compare: CompareOffset | null;
    /** What the chip on View says after "vs" (the one comparison, or how many); none: no chip. */
    compareChip: string | null;
    /** Comparisons in all, and those from other times (typed or from the view). */
    compareCount: number;
    otherCount: number;
    markers: MarkerMode;
    band: boolean;
    alarms: boolean;
    alarmsAvailable: boolean;
    notes: boolean;
    /** What a drag across the plot does. */
    dragTool: DragTool;
    noteMode: boolean;
    canNote: boolean;
    noteHint: string;
    canBack: boolean;
    tz: string;
    /** The zone the range's expression is worked out in (see TimePicker). */
    exprTz?: string;
    maxRange: number;
    /** The time picker's quick ranges; undefined: the built-in list. */
    quickRanges?: QuickRange[];
    /** A read on its way: the chart's history or any pen's (chart/loadTimes.ts). */
    loading: boolean;
    /** No legend shows the pens' spinners (a phone's readout in its place): "Loading" is seen here too. */
    loadingSeen?: boolean;
    panelOpen: boolean;
    exporting: boolean;
    narrow: boolean;
    /**
     * A tablet's width (not narrow, under about 1000 px): what the chart shows goes up beside the
     * title, so the zoom buttons and the time picker have a row of their own and the toolbar keeps
     * two rows whatever the range's label says (a fixed range's label is longer than "Last 8 hours").
     */
    medium?: boolean;
    /**
     * Just wider than a phone (under about 760 px): Note and Export show their icon only, so the
     * chart's title beside them keeps room to be read.
     */
    tight?: boolean;
    onRange(start: number, end: number, live: boolean, expr?: RangeExpr): void;
    onShift(direction: -1 | 1): void;
    onZoomOut(): void;
    onLive(live: boolean): void;
    onSpanLock(on: boolean): void;
    onBack(): void;
    onReset(): void;
    onDragTool(tool: DragTool): void;
    onPlots(layout: PlotLayout): void;
    onCompare(c: CompareOffset | null): void;
    /** Opens the dialog of comparisons from other times. */
    onOtherTimes(): void;
    /** Opens the chart settings: everything this menu and Plots set, in one place. */
    onSettings?(): void;
    /** Takes every comparison off (the preset and the times typed). */
    onNoCompare(): void;
    onMarkers(m: MarkerMode): void;
    onBand(on: boolean): void;
    onAlarms(on: boolean): void;
    onNotes(on: boolean): void;
    /** A click adds a trace (else it moves the one there is). */
    multiPin: boolean;
    onMultiPin(on: boolean): void;
    /** The legend says each pen's load times. */
    loadTimes: boolean;
    onLoadTimes(on: boolean): void;
    onNoteMode(on: boolean): void;
    onExport(kind: 'csv' | 'xlsx'): void;
    onPanel(): void;
    onCopyLink(): void;
    /** Says why an action is not available (a toast). */
    onHint(text: string): void;
    onNew(): void;
    onSave(): void;
    onSaveCopy(): void;
    onRename(): void;
    onShare(): void;
    onRevert(): void;
    onDelete(): void;
    /** How often the saved chart on screen was opened, per week. */
    onUsage?(): void;
}

interface State {
    menu: 'export' | 'view' | 'plots' | 'chart' | null;
    /** The chart's title shown whole (a click or tap on a title cut short). */
    titleFull?: boolean;
}

const VIS_LABEL: Record<string, string> = { private: 'Private', everyone: 'Shared with everyone', roles: 'Shared with roles' };

const AUTO_REASON = { narrow: 'Too narrow for the unit axes side by side', many: 'More than three units' };

const PLOT_LABEL: Record<PlotLayout, string> = {
    single: 'One plot', unit: 'A plot per unit', pen: 'A plot per pen', custom: 'Plots as set per pen'
};

/** Small line icons, drawn in the text colour. */
const ICON: Record<string, React.ReactElement> = {
    single: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M3 10l3-3 3 2 4-4" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>,
    unit: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" /><rect x="1.5" y="8.5" width="13" height="6" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>,
    pen: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="3.6" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><rect x="1.5" y="6.2" width="13" height="3.6" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><rect x="1.5" y="10.9" width="13" height="3.6" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>,
    custom: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="8" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" /><rect x="1.5" y="10.5" width="13" height="4" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>,
    note: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3 2.5h7l3 3v8H3z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /><path d="M5.5 7.5h5M5.5 10h3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>,
    back: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M6 4L2.5 7.5 6 11" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /><path d="M3 7.5h6.5a4 4 0 010 8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>,
    reset: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.2 6.5a5 5 0 11-.2 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><path d="M2.5 2.8v3.9h3.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>,
    zoom: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2.4 1.6" /></svg>,
    view: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" fill="none" stroke="currentColor" strokeWidth="1.3" /><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>,
    export: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 2v8M4.8 7L8 10.2 11.2 7M2.5 11.5v2h11v-2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>,
    // (A span between two edges: the stretch of time it measures, marked off at both ends.)
    brush: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><rect x="3.5" y="4.5" width="9" height="7" fill="currentColor" opacity="0.22" /><path d="M2 2v12M14 2v12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /><path d="M4.6 8h6.8M4.6 8l1.6-1.6M4.6 8l1.6 1.6M11.4 8l-1.6-1.6M11.4 8l-1.6 1.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>,
    pan: <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 1.8v12.4M1.8 8h12.4M8 1.8L6.2 3.6M8 1.8l1.8 1.8M8 14.2l-1.8-1.8M8 14.2l1.8-1.8M1.8 8l1.8-1.8M1.8 8l1.8 1.8M14.2 8l-1.8-1.8M14.2 8l-1.8 1.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
};

/**
 * The chart's toolbar. The first row holds the chart: panel, title and the saved-chart
 * actions. The second row holds what is on it (plots, notes, view, export) and, on the
 * right, the zoom history and the time picker with its arrows, zoom out and Live.
 */
/** How long a read runs before it is said: as the legend's spinners, so a quick read (the 5 s clock's) is not. */
export const LOADING_SAID_MS = 250;

/**
 * "Loading" to a screen reader, once a read has run `LOADING_SAID_MS`, and cleared when none runs
 * (a live region always there, so each change is said); seen too while no legend shows the pens'
 * spinners (`seen`).
 */
export class LoadingStatus extends React.Component<{ loading: boolean; seen?: boolean }, { said: boolean }> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    state = { said: false };
    private timer: ReturnType<typeof setTimeout> | null = null;

    componentDidMount() {
        this.follow();
    }

    componentDidUpdate(prev: { loading: boolean }) {
        if (prev.loading !== this.props.loading) this.follow();
    }

    componentWillUnmount() {
        if (this.timer) clearTimeout(this.timer);
    }

    private follow() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        if (!this.props.loading) {
            if (this.state.said) this.setState({ said: false });
            return;
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            this.setState({ said: true });
        }, LOADING_SAID_MS);
    }

    render() {
        const t = this.context ?? english;
        const said = this.state.said;
        return (
            <span className={this.props.seen ? 'pcu-loading' : 'pcu-sr'} role="status" data-testid="pcu-loading">
                {said && this.props.seen ? <span className="pcu-spinner" aria-hidden="true" /> : null}{said ? t('Loading') : ''}
            </span>
        );
    }
}

export class Toolbar extends React.Component<ToolbarProps, State> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    state: State = { menu: null };
    private root = React.createRef<HTMLDivElement>();

    componentDidMount(): void {
        document.addEventListener('mousedown', this.outside, true);
        document.addEventListener('keydown', this.escape, true);
    }

    componentWillUnmount(): void {
        document.removeEventListener('mousedown', this.outside, true);
        document.removeEventListener('keydown', this.escape, true);
    }

    /** Escape closes an open menu (focus back on its button); the arrow keys move through its items. */
    private escape = (e: KeyboardEvent) => {
        if (!this.state.menu || !this.root.current) return;
        const list = this.root.current.querySelector('.pcu-menu__list');
        if (e.key === 'Escape') {
            const trigger = list?.parentElement?.querySelector<HTMLButtonElement>('[aria-haspopup]');
            this.setState({ menu: null });
            trigger?.focus();
            return;
        }
        if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !list) return;
        const items = Array.from(list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')).filter((b) => b.offsetParent !== null);
        const next = menuStep(items.indexOf(document.activeElement as HTMLButtonElement), items.length, e.key);
        if (next === null) return;
        e.preventDefault();
        items[next].focus();
    };

    private outside = (e: MouseEvent) => {
        if (this.state.menu && this.root.current) {
            const menus = this.root.current.querySelectorAll('.pcu-menu');
            if (!Array.from(menus).some((m) => m.contains(e.target as Node))) this.setState({ menu: null });
        }
    };

    /** On a phone a menu is a sheet: a close button at its top (hidden on wider screens). */
    private sheetHead(title?: string) {
        const t = this.context;
        return (
            <div className="pcu-menu__sheethead">
                {title && <span className="pcu-menu__sheettitle">{t(title)}</span>}
                <button type="button" className="pcu-icon" aria-label={t('Close')} data-testid="pcu-menu-close"
                    onClick={() => this.setState({ menu: null })}>×</button>
            </div>
        );
    }

    private toggle(menu: State['menu']) {
        const opening = this.state.menu !== menu;
        // (Opened from the keyboard, Enter or Space, which clicks with no pointer: the focus goes to
        // the ticked item, else the first, as a menu does.)
        const byKeyboard = opening && (window.event as MouseEvent | undefined)?.detail === 0;
        this.setState({ menu: opening ? menu : null }, () => {
            if (!byKeyboard || !this.root.current) return;
            const list = this.root.current.querySelector('.pcu-menu__list');
            const items = Array.from(list?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []).filter((b) => b.offsetParent !== null);
            (items.find((b) => b.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
        });
    }

    private button(label: React.ReactNode, onClick: () => void, opts: { active?: boolean; disabled?: boolean; title?: string;
        testId?: string; primary?: boolean; icon?: boolean; ariaLabel?: string; haspopup?: boolean; expanded?: boolean } = {}) {
        return (
            <button type="button" className={`pcu-btn${opts.active ? ' pcu-btn--on' : ''}${opts.primary ? ' pcu-btn--primary' : ''}${opts.icon ? ' pcu-btn--icon' : ''}`}
                aria-pressed={opts.active === undefined ? undefined : opts.active} disabled={opts.disabled}
                aria-label={opts.ariaLabel} aria-haspopup={opts.haspopup ? 'menu' : undefined}
                aria-expanded={opts.haspopup ? !!opts.expanded : undefined}
                title={opts.title ?? (typeof label === 'string' ? label : undefined)} data-testid={opts.testId} onClick={onClick}>{label}</button>
        );
    }

    /** One segment of the drag tool control: a radio, filled while it is the tool in use; arrows move between them. */
    private segment(icon: React.ReactElement, tool: DragTool, label: string, title: string) {
        const p = this.props;
        const on = p.dragTool === tool;
        const order: DragTool[] = ['zoom', 'pan', 'brush'];
        return (
            <button type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} aria-label={this.context(label)} title={this.context(title)}
                className={`pcu-toolseg__item${on ? ' pcu-toolseg__item--on' : ''}`} data-testid={`pcu-tool-${tool}`}
                onClick={() => p.onDragTool(tool)}
                onKeyDown={(e) => {
                    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
                    if (!step) return;
                    e.preventDefault();
                    const next = order[(order.indexOf(tool) + step + order.length) % order.length];
                    p.onDragTool(next);
                    const group = e.currentTarget.parentElement;
                    requestAnimationFrame(() => group?.querySelector<HTMLElement>(`[data-testid="pcu-tool-${next}"]`)?.focus());
                }}>{icon}</button>
        );
    }

    private item(label: React.ReactNode, onClick: () => void, opts: { checked?: boolean; disabled?: boolean; testId?: string;
        title?: string; role?: string; danger?: boolean } = {}) {
        return (
            <button type="button" role={opts.role ?? (opts.checked === undefined ? 'menuitem' : 'menuitemradio')}
                aria-checked={opts.checked} disabled={opts.disabled} data-testid={opts.testId} title={opts.title}
                className={opts.danger ? 'pcu-menu__danger' : undefined}
                onClick={(e) => {
                    // The focus goes back to the menu's button first; a dialog the item opens then
                    // takes it, and gives it back there when it closes.
                    const trigger = e.currentTarget.closest('.pcu-menu')?.querySelector<HTMLElement>('[aria-haspopup]');
                    this.setState({ menu: null });
                    trigger?.focus();
                    onClick();
                }}>
                <span className="pcu-menu__check" aria-hidden="true">{opts.checked ? '✓' : ''}</span>{label}
            </button>
        );
    }

    private renderChartActions() {
        const t = this.context;
        const p = this.props;
        const a = p.actions;
        const save = t('Save');
        const saveHint = a.saveHint && t(a.saveHint);
        // On a phone the zoom buttons live here: Back, Reset and Zoom out.
        // (and, for room, Note and Export).
        const phoneItems = p.narrow ? [
            !p.readOnly && this.item(t(p.noteMode ? 'Cancel the note' : 'Add a note…'), () => p.onNoteMode(!p.noteMode), { testId: 'pcu-note' }),
            this.item(t('Export CSV'), () => p.onExport('csv'), { disabled: p.exporting, testId: 'pcu-export-csv' }),
            this.item(t('Export Excel'), () => p.onExport('xlsx'), { disabled: p.exporting, testId: 'pcu-export-xlsx' })
        ].filter(Boolean) : [];
        const zoomItems = p.narrow ? [
            // (No drag tools on a phone's toolbar: what a finger's drag does is picked here, one of two, as the
            // segments of a wider toolbar pick one of three. A finger pans with box zoom picked too.)
            <div key="drag" className="pcu-menu__head" id="pcu-drag-head">{t('A drag on the chart')}</div>,
            <div key="dragitems" role="group" aria-labelledby="pcu-drag-head">
                {this.item(t('Pans in time'), () => p.onDragTool('pan'), { checked: p.dragTool !== 'brush', testId: 'pcu-tool-pan' })}
                {this.item(t('Measures a range (brush)'), () => p.onDragTool('brush'), { checked: p.dragTool === 'brush', testId: 'pcu-tool-brush',
                    title: t('Drag across the chart to see each pen\'s statistics over that time') })}
            </div>,
            this.item(t('Back to the previous range'), p.onBack, { disabled: !p.canBack, testId: 'pcu-back' }),
            this.item(t('Zoom out'), p.onZoomOut, { disabled: p.spanLock, testId: 'pcu-zoom-out' }),
            this.item(t('Reset the zoom'), p.onReset, { testId: 'pcu-reset' })
        ] : [];
        const copy = this.item(t('Copy link'), p.onCopyLink, { testId: 'pcu-copy-link', title: t('A link to what is on screen, for a colleague') });
        if (p.readOnly) {
            return (
                <div className="pcu-menu">
                    {this.button('⋯', () => this.toggle('chart'), { testId: 'pcu-chart-menu', ariaLabel: t('More chart actions'), title: t('More chart actions'),
                        haspopup: true, expanded: this.state.menu === 'chart', icon: true })}
                    {this.state.menu === 'chart' && <div className="pcu-menu__list pcu-menu__list--right" role="menu">{this.sheetHead('Chart')}{phoneItems}{zoomItems}{copy}</div>}
                </div>
            );
        }
        const more = [
            p.narrow && p.saved && a.share && this.item(t('Share…'), p.onShare, { testId: 'pcu-share' }),
            ...phoneItems,
            ...zoomItems,
            copy,
            p.saved && this.item(t('Save a copy…'), p.onSaveCopy, { disabled: !a.saveCopy, testId: 'pcu-save-copy', title: a.saveCopy ? undefined : saveHint }),
            p.saved && a.rename && this.item(t('Rename…'), p.onRename, { testId: 'pcu-rename' }),
            p.saved && this.item(t('Revert to saved'), p.onRevert, { disabled: !a.revert, testId: 'pcu-revert' }),
            p.saved && p.onUsage && this.item(t('Usage…'), p.onUsage, { testId: 'pcu-usage-item', title: t('How often this chart was opened, per week') }),
            this.item(t('New chart'), p.onNew, { testId: 'pcu-new' }),
            p.saved && a.remove && this.item(t('Delete…'), p.onDelete, { testId: 'pcu-delete', danger: true })
        ].filter(Boolean);
        return (
            <div className="pcu-group" role="group" aria-label={t('Chart')}>
                {(a.save || !p.saved) && this.button(save, a.save ? p.onSave : () => { if (saveHint) p.onHint(saveHint); },
                    // (Not allowed to save: still clickable, it says why; a tooltip never shows on a touch screen.)
                    { disabled: !a.save && !a.saveHint, primary: a.save, ariaLabel: a.save ? save : `${save}: ${saveHint || t('nothing to save')}`,
                        title: a.save ? t('Save the chart') : saveHint || t('Nothing to save'), testId: 'pcu-save' })}
                {p.saved && a.share && !p.narrow && this.button(t('Share'), p.onShare, { testId: 'pcu-share', title: t('Who may open this chart') })}
                <div className="pcu-menu">
                    {this.button('⋯', () => this.toggle('chart'), { testId: 'pcu-chart-menu', ariaLabel: t('More chart actions'), title: t('More chart actions'),
                        haspopup: true, expanded: this.state.menu === 'chart', icon: true })}
                    {this.state.menu === 'chart' && <div className="pcu-menu__list pcu-menu__list--right" role="menu">{this.sheetHead('Chart')}{more}</div>}
                </div>
            </div>
        );
    }

    /** The saved chart's star beside its title, with the count of a shared chart. */
    private renderStar() {
        const t = this.context;
        const p = this.props;
        const starred = !!p.starred;
        const canStar = !!p.canStar;
        const count = starsText(p.stars, t);
        const status = p.starStatus;
        const action = starAction(starred, canStar, status, t);
        return (
            <button type="button" className={`pcu-star pcu-star--title${starred ? ' pcu-star--on' : ''}${canStar ? '' : ' pcu-star--off'}${starClass(status)}`}
                data-testid="pcu-star" aria-pressed={canStar ? starred : undefined} aria-busy={status && 'pending' in status ? true : undefined}
                data-status={status ? ('pending' in status ? 'pending' : 'failed') : undefined}
                aria-label={`${canStar ? t('Favourite') : action}${count ? `. ${count}` : ''}${status ? `. ${action}` : ''}`}
                title={[action, count].filter(Boolean).join('\n')} onClick={p.onStar}>
                {starIcon(starred)}
                {!!p.stars && <span className="pcu-star__count" data-testid="pcu-star-count" aria-hidden="true">{p.stars.toLocaleString('en')}</span>}
                {starFailure(status, t)}
            </button>
        );
    }

    private renderPlots() {
        const t = this.context;
        const p = this.props;
        const shown: PlotLayout = p.autoStacked ? 'unit' : p.plots;
        const choice = plotChoice(p.autoStacked);
        const options: PlotLayout[] = ['single', 'unit', 'pen'];
        if (p.plots === 'custom') options.push('custom');
        return (
            <div className="pcu-menu">
                {/* (A word beside the icon on a phone too: no tooltip there says what the icon is.) */}
                {this.button(<>{ICON[shown]}<span className="pcu-btn__text pcu-btn__text--keep">{p.plotCount > 1 ? t('{0} plots', p.plotCount) : t('Plots')}</span><span aria-hidden="true" className="pcu-caret">▾</span></>,
                    () => this.toggle('plots'), { testId: 'pcu-plots', haspopup: true, expanded: this.state.menu === 'plots',
                        ariaLabel: `${t('Plots')}: ${t(PLOT_LABEL[shown])}`,
                        title: `${t(PLOT_LABEL[shown])}${p.autoStacked ? ` (${t(AUTO_REASON[p.autoStacked])})` : ''}` })}
                {this.state.menu === 'plots' && (
                    <div className="pcu-menu__list" role="menu">
                        {this.sheetHead()}
                        <div className="pcu-menu__head">{t('Arrange the pens')}</div>
                        {options.map((o) => this.item(<>{ICON[o]} {t(PLOT_LABEL[o])}</>, () => p.onPlots(o),
                            // (One plot cannot be shown on a chart too narrow for it: said in the note below. The same rule as the chart settings.)
                            { checked: shown === o, testId: `pcu-plots-${o}`, disabled: choice.singleDisabled && o === 'single' }))}
                        <div className="pcu-menu__note" data-testid="pcu-plots-note">
                            {choice.note ? `${t(choice.note)} ` : ''}
                            {t('To put pens in plots of your own, drag them between the plots in the Pens tab, or pick a plot in a pen\'s settings.')}</div>
                    </div>
                )}
            </div>
        );
    }

    /** The view on now, beside View with a ✕ that turns it off. */
    private renderViewChip() {
        const t = this.context;
        const p = this.props;
        const v = p.view;
        const cond = v && p.conditions?.find((c) => c.id === v.cond);
        if (!v || !cond || !p.onView) return null;
        const label = `${t(VIEW_LABEL[v.mode])}: ${cond.name}`;
        return (
            <span className="pcu-viewchip" data-testid="pcu-view-chip" title={label}>
                <span aria-hidden="true" className="pcu-viewchip__glyph">{VIEW_GLYPH[v.mode]}</span>
                <span className="pcu-viewchip__text">{p.narrow ? cond.name : label}</span>
                <button type="button" className="pcu-viewchip__off" data-testid="pcu-view-off" aria-label={t('Turn {0} off', t(VIEW_LABEL[v.mode]))}
                    title={t('Back to the continuous time axis')} onClick={() => p.onView!(null)}>✕</button>
            </span>
        );
    }

    private renderView() {
        const t = this.context;
        const p = this.props;
        const conds = p.onView ? p.conditions ?? [] : [];
        const v = p.view ?? null;
        // A single comparison picked by the user keeps the name they gave it.
        const chip = p.compareCount > 1 ? t('{0} periods', p.compareCount)
            : p.compareChip && p.compare && !p.otherCount ? t(p.compareChip) : p.compareChip;
        return (
            <div className="pcu-menu">
                {/* (Narrow, the eye says "View" too: an eye alone was a riddle, and a phone shows no tooltip.) */}
                {this.button(p.narrow ? <>{ICON.view}<span className="pcu-btn__text pcu-btn__text--keep">{t('View')}</span></>
                    : <>{t('View')}{chip && !v && <span className="pcu-btn__chip" data-testid="pcu-compare-chip">{t('vs {0}', chip)}</span>}
                        <span aria-hidden="true" className="pcu-caret">▾</span></>, () => this.toggle('view'),
                    { testId: 'pcu-view', haspopup: true, expanded: this.state.menu === 'view', ariaLabel: t('View'),
                        title: t('View: comparisons, data points, min/max band, notes, alarms and chart settings') })}
                {this.state.menu === 'view' && (
                    <div className="pcu-menu__list" role="menu">
                        {this.sheetHead()}
                        <div className="pcu-menu__head">{t('Compare with')}</div>
                        {this.item(t('No comparison'), p.onNoCompare, { checked: p.compareCount === 0 && v?.mode !== 'capsule', testId: 'pcu-compare-none',
                            title: p.otherCount && p.compareCount > 0 ? t('Takes off the presets and the times typed') : undefined })}
                        {(['day', 'week', 'year'] as CompareOffset[]).map((c) => {
                            // (A fifth comparison does not fit: the preset takes the place of one only if there is one.)
                            const full = !p.compare && p.compareCount >= MAX_COMPARISONS;
                            return this.item(t(COMPARE_LABEL[c]), () => p.onCompare(c), { checked: p.compare === c, testId: `pcu-compare-${c}`,
                                disabled: full, title: full ? t('At most {0} comparisons: remove one under Other times first', MAX_COMPARISONS) : undefined });
                        })}
                        {this.item(<>{t('Other times…')}{p.otherCount > 0 && <span className="pcu-menu__count">{p.otherCount}</span>}</>, p.onOtherTimes,
                            { testId: 'pcu-compare-other',
                                title: t('Compare with periods from earlier starts you give, such as the start of a batch') })}
                        {/* (A condition's capsules over each other: a comparison of its own periods, so it is listed here.) */}
                        {conds.map((c) => this.item(`${t(VIEW_LABEL.capsule)}: ${c.name}`, () => p.onView!('capsule', c.id),
                            { checked: v?.mode === 'capsule' && v.cond === c.id, testId: 'pcu-view-capsule',
                                title: t('Each capsule of the condition over the others, from its start') }))}
                        {conds.length > 0 && <>
                            <div className="pcu-menu__head">{t('Time')}</div>
                            {this.item(t('Continuous'), () => v?.mode === 'chain' && p.onView!(null), { checked: v?.mode !== 'chain', testId: 'pcu-view-continuous',
                                title: t('The time axis as it runs') })}
                            {conds.map((c) => this.item(`${t(VIEW_LABEL.chain)}: ${c.name}`, () => p.onView!('chain', c.id),
                                { checked: v?.mode === 'chain' && v.cond === c.id, testId: 'pcu-view-chain',
                                    title: t('Only the condition\'s capsules, end to end, the time between them cut out') }))}
                        </>}
                        <div className="pcu-menu__head">{t('Data points')}</div>
                        {(['auto', 'on', 'off'] as MarkerMode[]).map((m) => this.item(
                            t(m === 'auto' ? 'Markers when sparse' : m === 'on' ? 'Always markers' : 'No markers'), () => p.onMarkers(m),
                            { checked: p.markers === m }))}
                        <div className="pcu-menu__head">{t('Show')}</div>
                        {this.item(t('Min/max band'), () => p.onBand(!p.band), { checked: p.band, role: 'menuitemcheckbox' })}
                        {this.item(t('Notes'), () => p.onNotes(!p.notes), { checked: p.notes, role: 'menuitemcheckbox', testId: 'pcu-notes-toggle' })}
                        {this.item(t('Alarms'), () => p.onAlarms(!p.alarms), { checked: p.alarms, role: 'menuitemcheckbox', disabled: !p.alarmsAvailable,
                            testId: 'pcu-alarms', title: p.alarmsAvailable ? undefined : t('No alarm journal is set in this configuration') })}
                        {this.item(t('Load times'), () => p.onLoadTimes(!p.loadTimes), { checked: p.loadTimes, role: 'menuitemcheckbox', testId: 'pcu-load-times',
                            title: t('Beside each pen in the legend: the whole wait of its last read and, of it, the historian\'s query') })}
                        <div className="pcu-menu__head">{t('Traces')}</div>
                        {/* (Several traces with a plain click or tap: Alt-click does it too, but no phone has an Alt key.) */}
                        {this.item(t('A click adds a trace'), () => p.onMultiPin(!p.multiPin), { checked: p.multiPin, role: 'menuitemcheckbox',
                            testId: 'pcu-multi-pin', title: t('Off: a click moves the trace (Alt-click adds one). On: every click adds a trace; × removes one') })}
                        {p.onSettings && <div className="pcu-menu__sep" role="separator" />}
                        {p.onSettings && this.item(t('Chart settings…'), p.onSettings, { testId: 'pcu-settings-open',
                            title: t('Plots, comparisons, data points, band, notes, alarms and traces in one place') })}
                    </div>
                )}
            </div>
        );
    }

    private renderExport() {
        const t = this.context;
        const p = this.props;
        return (
            <div className="pcu-menu">
                {this.button(p.narrow || p.tight ? ICON.export : <>{t('Export')}<span aria-hidden="true" className="pcu-caret">▾</span></>, () => this.toggle('export'),
                    { disabled: p.exporting, testId: 'pcu-export', title: t(p.tight ? 'Export: download every stored point in the range'
                        : 'Download every stored point in the range'), haspopup: true,
                        expanded: this.state.menu === 'export', icon: p.narrow || p.tight, ariaLabel: t('Export') })}
                {this.state.menu === 'export' && (
                    <div className="pcu-menu__list" role="menu">
                        {this.sheetHead()}
                        {this.item(t('CSV (.csv)'), () => p.onExport('csv'), { testId: 'pcu-export-csv' })}
                        {this.item(t('Excel (.xlsx)'), () => p.onExport('xlsx'), { testId: 'pcu-export-xlsx' })}
                    </div>
                )}
            </div>
        );
    }

    render() {
        const t = this.context;
        const p = this.props;
        const tools = (
            <div className="pcu-group" role="group" aria-label={t('What the chart shows')}>
                {this.renderPlots()}
                {!p.readOnly && !p.narrow && this.button(p.tight ? ICON.note : <>{ICON.note}<span className="pcu-btn__text">{t('Note')}</span></>, () => p.onNoteMode(!p.noteMode), {
                    active: p.noteMode, testId: 'pcu-note', icon: p.tight, ariaLabel: t('Note'),
                    title: p.noteMode ? t('Click the chart where the note goes (Esc cancels)')
                        : p.canNote ? t(p.tight ? 'Note: add a note on a pen, stored in its historian' : 'Add a note on a pen, stored in its historian')
                        : t(p.tight ? 'Note: add a note to this chart ({0} in the historian)' : 'Add a note to this chart ({0} in the historian)', t(p.noteHint.toLowerCase())) })}
                {this.renderView()}
                {this.renderViewChip()}
                {!p.narrow && this.renderExport()}
            </div>
        );
        return (
            <div className={`pcu-toolbar${p.narrow ? ' pcu-toolbar--narrow' : p.medium ? ' pcu-toolbar--medium' : ''}`} ref={this.root}>
                <div className="pcu-toolbar__row">
                    {this.button(<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.3" />{p.panelOpen && <rect x="2" y="3" width="3.5" height="10" fill="currentColor" opacity="0.35" />}</svg>,
                        p.onPanel, { title: t(p.panelOpen ? 'Hide tags, pens and charts' : 'Show tags, pens and charts'),
                            ariaLabel: t(p.panelOpen ? 'Hide the side panel' : 'Show the side panel'),
                            testId: 'pcu-panel-toggle', active: p.panelOpen, icon: true })}
                    <div className="pcu-title" data-testid="pcu-title">
                        {/* (A title cut short shows whole on a click or tap, and in its tooltip; a screen reader reads it whole anyway.) */}
                        <span className={`pcu-title__text pcu-title__text--cut${this.state.titleFull ? ' pcu-title__text--full' : ''}`}
                            data-testid="pcu-title-text" title={p.title}
                            onClick={(e) => {
                                const el = e.currentTarget;
                                if (this.state.titleFull || el.scrollWidth > el.clientWidth) this.setState({ titleFull: !this.state.titleFull });
                            }}>{p.title}</span>
                        {p.saved && p.onStar && this.renderStar()}
                        {/* (A word on a phone too: a dot's meaning is a tooltip no finger can open.) */}
                        {p.changed && <span className="pcu-badge" data-testid="pcu-changed"
                            title={t('The chart on screen differs from the saved one')}>{t('Changed')}</span>}
                        {p.visibility && <span className="pcu-title__meta">{p.visibility === 'roles' && p.roles?.length ? t('Shared with {0}', p.roles.join(', ')) : t(VIS_LABEL[p.visibility] ?? p.visibility)}{p.owner ? ` · ${p.owner}` : ''}</span>}
                    </div>
                    {/* (Each pen's spinner in the legend shows its load; this says it to a screen reader, and
                        shows it while the legend is away.) */}
                    <LoadingStatus loading={p.loading} seen={p.loadingSeen} />
                    <div className="pcu-spacer" />
                    {(p.narrow || p.medium) && tools}
                    {this.renderChartActions()}
                </div>
                <div className="pcu-toolbar__row pcu-toolbar__row--tools">
                    {!p.narrow && !p.medium && tools}
                    {!p.narrow && <div className="pcu-spacer" />}
                    {!p.narrow && <div className="pcu-group pcu-group--tight" role="group" aria-label={t('Zoom')}>
                        {this.button(ICON.back, p.onBack, { disabled: !p.canBack, title: t('Back to the previous range (or double-click the plot)'),
                            ariaLabel: t('Back to the previous range'), testId: 'pcu-back', icon: true })}
                        {this.button(ICON.reset, p.onReset, { title: t('Back to the first range and automatic axes'), ariaLabel: t('Reset the zoom'),
                            testId: 'pcu-reset', icon: true })}
                    </div>}
                    {/* What a drag on the plot does: one control of three segments, the one in use filled. */}
                    {!p.narrow && <div className="pcu-toolseg" role="radiogroup" aria-label={t('What a drag on the plot does')}>
                        {this.segment(ICON.zoom, 'zoom', 'Box zoom', 'Box zoom: drag across the plot to zoom in (Shift-drag or a middle-button drag pans)')}
                        {this.segment(ICON.pan, 'pan', 'Pan', 'Pan: drag the plot to move in time (Shift-drag zooms a box; a middle-button drag pans with any tool)')}
                        {this.segment(ICON.brush, 'brush', 'Range brush',
                            'Range brush: drag across the plot to mark a span; a table under the chart gives each pen\'s Min, Max, Avg, Delta, First and Last there (Shift-drag pans)')}
                    </div>}
                    <TimePicker start={p.start} end={p.end} live={p.live} expr={p.expr} tz={p.tz} exprTz={p.exprTz} maxRange={p.maxRange} spanLock={p.spanLock} limited={p.limited}
                        compact={p.narrow} ranges={p.quickRanges} onApply={p.onRange} onShift={p.onShift} onZoomOut={p.onZoomOut} onLive={p.onLive}
                        onSpanLock={p.onSpanLock} />
                </div>
            </div>
        );
    }
}
