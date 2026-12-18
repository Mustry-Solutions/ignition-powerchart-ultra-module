import * as React from 'react';
import { Translation, translator, Translate } from './translation';
import {
    AbstractUIElementStore, Component, ComponentMeta, ComponentProps, i18n, PComponent, PropertyTree, Size2d
} from '@inductiveautomation/perspective-client';
import { chartActions, openRefused, startNotice, UserInfo } from '../chart/actions';
import { Loaded, noDataShown } from '../chart/aggregation';
import { AxisLayout, dragAxis, newPlotRefusal, placePen, withAxisScale, zoomAxis } from '../chart/axes';
import { BoundPenDef, boundNotesIn, parseAnnotations, parseBoundPens } from '../chart/boundPens';
import { derived, inputIds, penDependencies, penReads, wouldCycle } from '../chart/calc';
import { PenLoads } from '../chart/loadTimes';
import { unitOf as exprUnit } from '../chart/expr';
import { DEFAULT_PICK, viewable } from '../chart/conditions';
import { brushTimes, capsuleColorRows, clampWindow, headWindows, viewAlarms, viewBrushes, viewNotes, viewPens, ViewPlan, viewPlan, viewTraces, ViewWindow, withCapsuleColor, viewBrushReal, movedZoom, NO_ZOOM_BACK, popZoom, pushZoom, ZoomBack, viewAxisKey, readableRefs } from '../chart/viewData';
import { scaleTicks, scaleTimeText, timeNear, TimeScale } from '../chart/timeScale';
import {
    compareChip, CompareCurve, curveColor, compareEmphasis, Comparison, comparisonsOf, emphasisedCompare,
    parseCompareTimes, shiftTo
} from '../chart/compare';
import { browserTimeZone, formatBoxTime, formatInput, formatLong, formatNumber, validTimeZone } from '../chart/format';
import { Geometry, xOf } from '../chart/layout';
import { Favourite, StarStatus } from '../chart/favourites';
import { exprLabel, fitLabel, fullLabel, labelModel, PenLabel, shortestLabel } from '../chart/names';
import { textMeasurer } from './measure';
import { Address, linkRefused, Navigation } from './Address';
import { SyncLink, SyncState } from './SyncLink';
import { AlarmEvent, RenderPen, sameRenderPens } from '../chart/options';
import { chartModel } from '../chart/chartModel';
import { InkFollower } from '../chart/ink';
import { coversPast, LevelPen, limitPenIds, LimitSteps, limitsOf, markCurrent, PenLimits, ResolvedLimits, stepsOf, unitsAgree, withPenLevels } from '../chart/limits';
import { CompareBars, CompareHistory, evaluateCalcs, heldTo, PenDataCache } from '../chart/penData';
import { SourceChange, withSource } from '../chart/penSource';
import { PenFacts, TagLimitsRead, TagNodeInfo } from '../chart/penFacts';
import { applyToPicked, keptPick, MultiField, MultiValues, NO_PICK, PenPick, pickPen, PickGesture } from '../chart/multiEdit';
import { MultiPenEditor } from './MultiPenEditor';
import { BarsLoader, BarsState, BarsView } from './BarsLoader';
import { HistoryLoader, LoaderState, LoaderView } from './HistoryLoader';
import { LoadCount } from './LoadCount';
import { HistorianNote, newNotePen, notePen, notesByKey, OverlayLoader, OverlayState, OverlayView, ShownNotes, shownNotes } from './OverlayLoader';
import { ChartSummary, SavedChart, SavedCharts, SavedState, RESTORE_DAYS, ShareRoles, UnusedCharts, DeletedCharts } from './SavedCharts';
import { DialogState, ListedDelete, ListedSave, SavedChartDialogs, SavedDialog, UsageView } from './SavedChartDialogs';
import { TagInfoLoader, TagInfoState } from './TagInfoLoader';
import { hasDataIn, PenData, PenResult, previews, readTo, settledAll } from '../chart/series';
import {
    AxisScale, ChartState, HOUR, inputName, keptView, MarkerMode, MAX_COMPARISONS, MIN_COMPARE_SHIFT, newPenId, nextColor, normalizeState, penDash,
    Note, penLimit, PenLimitSource, PenState, sameChart, viewPen,
} from '../chart/state';
import { viewPropKey, viewPropOf, withViewProp } from '../chart/viewProp';
import {
    adaptChart, adaptNotice, ChartLimits, emptyChart, emptyHistory, finalReadDue, followClock, goToNow, longestSpan, pan, pickRange, popHistory,
    pushHistory, RangeHistory, restore, setLive, setRange, shiftHalf, viewBlank, zoom, zoomOut
} from '../chart/timeModel';
import { RangeExpr, rangeLabel } from '../chart/timeRange';
import { sameInAddress } from '../chart/urlState';
import { ChartCanvas, DragTool, NoteFlag } from './ChartCanvas';
import { BrushPen, brushGroups, heldSpan, shownColumns, snapBrush, StatKey, withBrush } from '../chart/brushStats';
import { BrushReadout, BrushTable } from './BrushTable';
import { noteFlags } from '../chart/flags';
import { ReadingContext, readoutTrace, TraceView, traceView } from '../chart/readings';
import { Legend, LegendMode, Readout } from './Legend';
import { alarmPen, compareErrors, headComparisons, LegendPen, legendPens, readoutRows } from '../chart/legend';
import { headShows, LegendHead } from './LegendHead';
import { CompareDialog, ConfirmDialog, NoteDialog as NoteDialogView, NotePen, SaveDialog, UsageDialog } from './Dialogs';
import { usedTags } from '../chart/tagInput';
import { type CleanUpTimes, peopleStorageKey } from '../chart/chartList';
import { DerivedDraft, DerivedEditor, DraftCheck } from './DerivedEditor';
import { NoteDialog, NoteDialogs, NoteDialogState } from './NoteDialogs';
import { ChartOutput } from './ChartOutput';
import { download, ExportCancelled, exportChart, ExportTooLarge, NothingStored } from './exporter';
import { GatewayError, PowerChartDelegate } from './gateway';
import { inDesigner, PowerChartProps, readProps, themeClasses } from './props';
import { BoundRow, SidePanel, Tab } from './SidePanel';
import { TagListing, TagNode } from './TagTreeLoader';
import { noteFixed, noteRows, PenRow, penRows } from '../chart/penRows';
import { PlotLayout, Toolbar } from './Toolbar';
import { ChartSettings } from './ChartSettings';
import { PenEditor, PenEditorProps } from './PenEditor';
import type { LimitPen } from './LimitsEditor';
import { ChartGenerations, ChartScoped, editorBox, editorOn, stepPen } from '../chart/editor';
import { errorText } from './errors';
import { ConfigInfo, ConfigLink, ConfigNotice, Init } from './ConfigLink';

// Must match PowerChartUltraModule.COMPONENT_ID on the Java side.
export const COMPONENT_TYPE = 'mustrysolutions.powerchartultra.chart';

interface Me extends UserInfo {
    /** May add, change and remove notes on the pens' tags (historian annotations). */
    canNote?: boolean;
    /** May star charts: signed in, with a chart database. */
    canStar?: boolean;
    /** The identity source the user signed in through (with the username, who the gateway says owns a chart). */
    source?: string;
    userName: string;
    displayName: string;
    roles: string[];
}

/**
 * Below this width (px) the side panel starts closed: it would be a drawer over the chart, or leave
 * the chart too little room beside it.
 */
const PANEL_DOCKS = 900;

/** An editor: a sheet beside the chart (the whole component on a phone), not a dialog over it. */
type Editor = (
    | { kind: 'pen'; id: string }
    // (Several pens' settings together: the pens picked when it opened.)
    | { kind: 'pens'; ids: string[] }
    | { kind: 'settings' }
    // (Opened from another editor: closing it goes back there.)
    | { kind: 'calc'; penKind: 'calc' | 'cond'; editId: string | null; back?: Editor }
    | { kind: 'compare'; back?: Editor }
    // (The chart generation it was opened on: closed once another chart is on screen, see newGeneration.)
) & ChartScoped;

/** What the start read, for the chart it puts on screen (PowerChartUltra.go). */
interface StartContext {
    config: ConfigInfo | null;
    configNotice: Notice | null;
    /** The view's chart as it opens under the configuration read, with its notice. */
    first: { chart: ChartState; notice: Notice | null };
    /** A link in the address that could not be read. */
    refused: Notice | null;
    /** Started again (a switch of configuration): the chart on screen goes to the address. */
    again: boolean;
}

type Dialog =
    | Editor
    // (Save, Save a copy, Rename, Share, Revert and Delete, each with the chart it was opened on.)
    | SavedDialog
    // (Delete from the Charts list: a chart that is not the one on screen.)
    | ListedDelete
    | ListedSave
    // (How often a saved chart was opened: its answer once it came, or why it did not.)
    | UsageView
    // (The note dialog, with the chart it was opened on.)
    | NoteDialog;

const EDITORS = new Set<Dialog['kind']>(['pen', 'pens', 'settings', 'calc', 'compare']);
const isEditor = (d: Dialog | null): d is Editor => !!d && EDITORS.has(d.kind);

interface Notice {
    kind: 'error' | 'info';
    text: string;
}

/** A toast's button and what it does. */
interface ToastAction {
    label: string;
    run(): void;
}

interface State {
    phase: 'starting' | 'ready' | 'failed';
    failure: string | null;
    user: Me;
    config: ConfigInfo | null;
    chart: ChartState;
    saved: SavedChart | null;
    notice: Notice | null;
    toast: string | null;
    /** The toast's button (Undo), if it has one. */
    toastAction?: ToastAction | null;
    data: Record<string, PenResult>;
    /** Pens shown as one bar per period: their bars, with the read they are for. */
    barData: Record<string, PenResult & { spec: string }>;
    /** Tag pens' earlier data per comparison (by its key), with the shift it was read for. */
    compare: Record<string, CompareHistory>;
    /** Bar pens' bars of each comparison's earlier period (by its key), then per pen, with the shift they were read for. */
    compareBars: Record<string, Record<string, CompareBars>>;
    /** The compareTo prop's times as offsets from the chart's start when they were applied. */
    bindingShifts: number[];
    loading: number;
    loaded: Loaded | null;
    /** Each pen's load: its spinner in the legend and the times of its last read (chart/loadTimes.ts). */
    loads: PenLoads;
    /** The history read whose answer each pen's data is (HistoryLoader's `LoaderState.answered`). */
    answered?: Record<string, number>;
    /** The legend says each pen's load times (View > Load times, kept in the browser). */
    loadTimes: boolean;
    tagInfo: Record<string, TagNodeInfo | { error: string }>;
    /** Tags' limits as last read, by lower-case path: only of tags whose pens show limits (or whose settings are open). */
    tagLimits: Record<string, TagLimitsRead>;
    alarms: AlarmEvent[];
    alarmError: string | null;
    /** The journal had more alarm periods than the chart shows. */
    alarmsTruncated: boolean;
    history: RangeHistory;
    hoverT: number | null;
    /** The time another chart of the sync group is pointed at. */
    groupHoverT: number | null;
    size: { w: number; h: number };
    panelOpen: boolean;
    tab: Tab;
    /** What a drag across the plot does: box zoom, pan or the range brush. */
    dragTool: DragTool;
    noteMode: boolean;
    dialog: Dialog | null;
    dialogBusy: boolean;
    dialogError: string | null;
    charts: ChartSummary[] | null;
    chartsError: string | null;
    /** The user's starred charts, with the ones that can no longer be opened by status. */
    favourites: Favourite<ChartSummary>[] | null;
    /** Why favourites are unavailable (the gateway could not create their table), if they are. */
    favouritesProblem: string | null;
    usageProblem?: string | null;
    /** When the chart table started counting opens (the list's word). */
    countingSince?: number | null;
    /** What the list says of the admins' clean-up by the gateway's clock (null: not said). */
    cleanUp?: CleanUpTimes | null;
    /** The charts nobody opens, read on the gateway for an admin's clean-up (null: not asked). */
    unused?: UnusedCharts | null;
    /** The charts deleted lately, while their list is open (null: closed). */
    deleted?: DeletedCharts | null;
    chartsTruncated: boolean;
    /** Per chart, a star change on its way to the gateway or refused by it (said at the star). */
    starStatus: Record<string, StarStatus>;
    exporting: string | null;
    /** Notes from the pens' historians in the visible range. */
    hnotes: HistorianNote[];
    /** Why notes could not be read, per pen path or for all. */
    notesError: string | null;
    /** The historians had more notes than the chart shows. */
    notesTruncated: boolean;
    showNotes: boolean;
    /** A tag is being dragged over the chart. */
    dropping: boolean;
    /** The list of alarm periods is open. */
    alarmList: boolean;
    /** The list of comparisons from the legend's "+N". */
    cmpList: boolean;
    /** A pen pointed out in the legend for a moment. */
    flashPen: string | null;
    /**
     * The pen the mouse points at in the legend (or the keyboard moved to there): emphasised on the
     * chart. Only while pointed at: the pen whose settings are open is emphasised from the editor.
     */
    pointPen: string | null;
    /** The pens picked in the Pens tab to edit together (multiEdit.ts), and whether a tap picks (Select). */
    pick: PenPick;
    picking: boolean;
    /** A comparison tapped (or clicked) in the legend's head: forward until tapped again. */
    cmpPinned: number | null;
    /** On a phone, the pinned trace the readout shows (else the newest). */
    readoutPin?: number;
    /** On a phone, the range brush its readout shows (else the newest). */
    brushPin?: number;
    /** Chain View or Capsule Time: the part of its axis shown (zoomed or panned on it); null: all of it. */
    viewWindow: ViewWindow | null;
    /** On a phone with traces and brushes both, which the legend's place shows: the one added last. */
    phoneShows?: 'trace' | 'brush';
    /** The brush table's height while its border is dragged (then kept per chart, brushTableHeight). */
    brushDrag?: number;
    /** The component's own size and its plot area's (the legend's width and rows follow them). */
    rootSize: { w: number; h: number };
    areaSize: { w: number; h: number };
    /** A click adds a trace instead of moving it (the View menu; Alt-click does it at any time). */
    multiPin: boolean;
    /** The roles to share with, as last asked when a dialog that shares opened. */
    shareRoles: ShareRoles | null;
}

const ANON: Me = { authenticated: false, canSave: false, canShare: false, isAdmin: false, userName: '', displayName: '', roles: [] };
const DEFAULT_MAX_RANGE = 366 * 24 * HOUR;
/** The scope of sync groups and URL keys for a chart that cannot say which page it is on. */
const NO_PAGE = {};
/** No periods yet (one object, so the drawn pens compare the same). */
const NO_CAPSULES: never[] = [];
/** No tags offered (one array, so the side panel's list, kept while its inputs are the same, holds). */
const NO_TAGS: string[] = [];

/** Where the browser keeps whether the legend says each pen's load times (View > Load times). */
const LOAD_TIMES_KEY = 'pcu.loadTimes.v1';

function readLoadTimes(): boolean {
    try {
        return typeof window !== 'undefined' && window.localStorage.getItem(LOAD_TIMES_KEY) === '1';
    } catch {
        return false;
    }
}

/**
 * PowerChart Ultra. The chart state (pens, range, view options) is the component's own
 * state; saved charts, the URL and props.output follow it. Data comes from the gateway
 * delegate (tag pens), from props.boundPens, or is calculated here. The gateway checks
 * every request; the UI only hides what would be refused.
 */
export class PowerChartUltra extends Component<ComponentProps<PowerChartProps>, State> {
    private delegate: PowerChartDelegate | null = null;
    private unsubscribe: Array<() => void> = [];
    private ticker = 0;
    private mounted = false;
    private boundCache: { raw: unknown; pens: BoundPenDef[] } = { raw: undefined, pens: [] };
    /** The layout the chart last picked by itself, and when a pen was last added (see announceAutoStack). */
    private lastAutoStacked: 'narrow' | 'many' | undefined;
    private penAddedAt = 0;
    private optionCache: { key: unknown[]; pens: RenderPen[]; option: Record<string, unknown> | null; layout: AxisLayout | null;
        geometry: Geometry | null; autoStacked?: 'narrow' | 'many' } = { key: [], pens: [], option: null, layout: null, geometry: null };
    private dragAxisStart: Record<string, { min: number; max: number }> = {};
    private panStart: ChartState | null = null;

    constructor(props: ComponentProps<PowerChartProps>) {
        super(props);
        const now = Date.now();
        this.state = {
            phase: 'starting', failure: null, user: ANON, config: null, chart: this.initialChart(now), saved: null,
            notice: null, toast: null, data: {}, barData: {}, compare: {}, compareBars: {}, bindingShifts: [], loading: 0, loaded: null, loads: {}, loadTimes: readLoadTimes(), tagInfo: {}, tagLimits: {}, alarms: [],
            alarmError: null, alarmsTruncated: false, history: emptyHistory(), hoverT: null, groupHoverT: null, viewWindow: null, size: { w: 800, h: 400 },
            panelOpen: props.props.panel.open, tab: props.props.readOnly ? 'pens' : 'tags', dragTool: 'zoom', noteMode: false,
            dialog: null, dialogBusy: false, dialogError: null, charts: null, chartsError: null, favourites: null, favouritesProblem: null, chartsTruncated: false, starStatus: {}, exporting: null,
            hnotes: [], notesError: null, notesTruncated: false, showNotes: true, dropping: false, alarmList: false, cmpList: false, flashPen: null, pointPen: null, cmpPinned: null, multiPin: false,
            pick: NO_PICK, picking: false, rootSize: { w: 0, h: 0 }, areaSize: { w: 0, h: 0 }, shareRoles: null
        };
    }

    // ----- lifecycle -----

    componentDidMount(): void {
        this.mounted = true;
        // A range that ends later than now (Today, This week) is read again every 30 seconds, so
        // its latest values grow with the day without following the clock as Live does. Once its
        // end has passed and settled, it is read once more (finalReadDue): the read before may
        // have started just before the end. Bars per period keep their own clock, on the end of
        // the latest period the chart shows part of (BarsLoader.tick).
        this.futureTicker = window.setInterval(() => {
            if (!this.mounted) return;
            const c = this.state.chart;
            const now = Date.now();
            this.bars.tick();
            // (A saved chart left on screen in a visible tab, a display that stays open, counts as opened once
            // a day; a hidden tab sends none, SavedCharts.daily.)
            this.savedCharts.daily();
            // (A capsule or reference period ending after now, read up to now: read again as its time comes, also on a
            // range of the past, which reads nothing else.)
            if (!c.live) this.loader.tickComparisons(now);
            if (c.live || this.state.loading > 0) return;
            const loaded = this.state.loaded;
            // (Not while a read that did not come through waits to be made again, nor for one the
            // gateway refused: HistoryLoader.clockRead.)
            if (c.end > now) {
                if (now - (loaded?.asOf ?? 0) >= 30_000) this.loader.clockRead();
            } else if (finalReadDue(c, loaded && loaded.start === c.start ? loaded.asOf ?? null : null, now, this.finalHistory)
                && this.loader.clockRead()) {
                this.finalHistory = { start: c.start, end: c.end };
            }
        }, 5_000);
        // Limits read from a tag follow it: its alarm setpoints and engineering range are read
        // again every 15 seconds while a pen shows them (see refreshLimits).
        this.limitsTicker = window.setInterval(() => this.refreshLimits(), 15_000);
        // Back in the window: whether the saved chart on screen is still there (one read, at most
        // every 30 seconds; no polling while the user is elsewhere).
        window.addEventListener('focus', this.onWindowFocus);
        // (A tab shown again sends a daily open whose hour passed while it was hidden at once, one.)
        document.addEventListener('visibilitychange', this.onVisibility);
        const d = this.props.store.delegate;
        if (d instanceof PowerChartDelegate) {
            this.delegate = d;
            this.unsubscribe.push(d.onLive((s, g, r, f, n, l) => this.loader.onLive(s, g, r, f, n, l)),
                d.onSeries((seq, key, s, loadId) => this.loader.onSeries(seq, key, s, loadId)),
                d.onConfigChanged(() => void this.configLink.changed()));
        }
        window.addEventListener('hashchange', this.address.onHashChange);
        window.addEventListener('popstate', this.address.onPopState);
        window.addEventListener('pagehide', this.onPageHide);
        this.address.claim();
        void this.configLink.start();
        this.inkFollower.start();
    }

    /** Bound pen ids seen so far: one that appears later and is marked visible joins the chart. */
    private knownBound = new Set<string>();

    /** When the chart on screen was last made from the view: its empty chart, for the address, is the one of that time. */
    private viewAt = Date.now();

    /**
     * The page is left or reloaded (beforeunload, then pagehide): the address takes the change still
     * waiting, and an anonymous session keeps its entry for a sign-in, which loads the page again
     * without it (Address.keepForSignIn).
     */
    private onPageHide = () => {
        this.address.flushUrl();
        // (Only once init said who the user is, Address.keepForSignIn: before, the user is a stand-in.)
        this.address.keepForSignIn(!this.state.user.authenticated, Date.now());
    };

    /** Whether onPageHide listens to beforeunload too (watchSignIn). */
    private onBeforeUnload = false;

    /**
     * Perspective takes its views down after beforeunload and before pagehide when it goes to sign
     * in, so an anonymous session's chart is kept on beforeunload too. Only while the session is
     * anonymous: a beforeunload listener keeps Firefox from putting the page in its back/forward
     * cache, and a signed-in session keeps nothing (its pagehide still clears what it may find).
     */
    private watchSignIn(): void {
        const want = this.mounted && this.state.phase === 'ready' && !this.state.user.authenticated;
        if (want === this.onBeforeUnload) return;
        this.onBeforeUnload = want;
        if (want) window.addEventListener('beforeunload', this.onPageHide);
        else window.removeEventListener('beforeunload', this.onPageHide);
    }

    /** The chart's place in the address bar: its saved chart's page and its state under its URL key (Address.ts). */
    private address = new Address({
        props: () => this.props.props,
        pageScope: () => this.pageScope(),
        pages: () => this.props.store.view?.page?.parent?.mounts?.center?.mounts,
        isDesigner: () => this.isDesigner(),
        mounted: () => this.mounted,
        ready: () => this.state.phase === 'ready',
        shown: () => this.state,
        blank: () => viewBlank(this.props.props.initial, this.limitsOf(), this.viewAt),
        location: () => window.location,
        history: () => window.history,
        storage: () => { try { return window.sessionStorage; } catch { return null; } },
        go: (to, from) => void this.go(to, from),
        notice: (text, kind = 'error') => this.setState({ notice: { kind, text } }),
        redraw: () => this.forceUpdate()
    });

    // ----- sizes and labels for the legend -----

    private areaObserver: ResizeObserver | null = null;
    private area: HTMLDivElement | null = null;

    /** The plot area, observed: the legend's width and rows follow it and the component's size. */
    private setArea = (el: HTMLDivElement | null) => {
        if (el === this.area) return;
        this.areaObserver?.disconnect();
        this.area = el;
        this.inkFollower.check();
        if (!el || typeof ResizeObserver === 'undefined') return;
        const read = () => {
            const root = el.closest('[data-testid="pcu-root"]') as HTMLElement | null;
            const rootSize = { w: Math.round(root?.clientWidth ?? el.clientWidth), h: Math.round(root?.clientHeight ?? el.clientHeight) };
            const areaSize = { w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) };
            const s = this.state;
            if (rootSize.w !== s.rootSize.w || rootSize.h !== s.rootSize.h || areaSize.w !== s.areaSize.w || areaSize.h !== s.areaSize.h) {
                this.setState({ rootSize, areaSize });
            }
        };
        this.areaObserver = new ResizeObserver(() => read());
        this.areaObserver.observe(el);
        const root = el.closest('[data-testid="pcu-root"]');
        if (root) this.areaObserver.observe(root);
        read();
    };

    /** A phone (the component narrower than 600 px): touch-sized legend, the readout for a pinned trace. */
    private isPhone(): boolean {
        const w = this.state.rootSize.w || this.state.size.w;
        return w > 0 && w < 600 && this.props.props.display !== 'clean';
    }

    private labelCache: { key: unknown[]; value: { prefix: string; labels: Map<string, PenLabel> } } = { key: [], value: { prefix: '', labels: new Map() } };

    /** Every pen's label (chart/names.ts) and the folders the path pens share: one rule everywhere. */
    private penLabels(): { prefix: string; labels: Map<string, PenLabel> } {
        const chart = this.state.chart;
        const bound = this.boundPens();
        const key = [chart.pens, bound, this.state.tagInfo];
        if (key.every((k, i) => k === this.labelCache.key[i])) return this.labelCache.value;
        const value = labelModel(chart.pens.map((p) => ({ id: p.id, kind: p.kind, path: p.path, name: p.name, expr: p.expr, ref: p.ref,
            boundName: p.kind === 'bound' ? bound.find((b) => b.id === p.ref)?.name : undefined })));
        this.labelCache = { key, value };
        return value;
    }

    private labelOf(id: string): PenLabel {
        return this.penLabels().labels.get(id) ?? { kind: 'named', rel: [], keep: new Set(), text: id, full: id };
    }

    /** The shortest label that still tells a pen apart: lists, notes, expressions. */
    private shortLabel(p: PenState): string {
        return shortestLabel(this.labelOf(p.id));
    }

    /** Trace boxes' text, measured in their font (11 px). */
    private measureTrace = textMeasurer('11px "Noto Sans", "Segoe UI", system-ui, sans-serif');
    private measureHead = textMeasurer('12px "Noto Sans", "Segoe UI", system-ui, sans-serif');

    componentWillUnmount(): void {
        this.mounted = false;
        this.inkFollower.stop();
        window.removeEventListener('focus', this.onWindowFocus);
        document.removeEventListener('visibilitychange', this.onVisibility);
        this.sync.leave();
        this.address.release();
        window.removeEventListener('hashchange', this.address.onHashChange);
        window.removeEventListener('popstate', this.address.onPopState);
        window.removeEventListener('pagehide', this.onPageHide);
        this.watchSignIn();
        this.unsubscribe.forEach((u) => u());
        this.output.dispose();
        window.clearInterval(this.ticker);
        window.clearInterval(this.futureTicker);
        window.clearInterval(this.limitsTicker);
        this.configLink.dispose();
        this.areaObserver?.disconnect();
        this.loader.dispose();
        this.bars.dispose();
        this.overlays.dispose();
    }

    /** The capsule reads of the view last asked for (componentDidUpdate). */
    private followedWindows = '';
    /** This chart's own, for a pen dragged within it (penDrag.ts): another chart on the page has its own pen ids. */
    private readonly dragScope = `pcu${Math.random().toString(36).slice(2)}`;

    /** The props before an update that switched configuration, for the update the switch makes (componentDidUpdate). */
    private propsBefore: PowerChartProps | null = null;

    componentDidUpdate(prev: ComponentProps<PowerChartProps>, prevState: State): void {
        this.inkFollower.check();
        this.watchSignIn();
        this.applyFocusIntent();
        this.announceAutoStack();
        const p = this.props.props;
        const { pick, picking, dialog } = this.state;
        if (pick.ids.length || picking || dialog?.kind === 'pens') {
            const ids = this.state.chart.pens.map((pen) => pen.id);
            const allowed = !p.readOnly && p.display !== 'clean' && ids.length >= 2;
            const kept = allowed ? keptPick(pick, ids) : NO_PICK;
            if (pick !== kept || (picking && !allowed)) this.setState({ pick: kept, picking: allowed && picking });
            // A sheet that lost its selection must not reopen when editing is enabled or a pen id is reused.
            if (dialog?.kind === 'pens' && (!allowed || dialog.ids.some((id) => !ids.includes(id)))) this.closeEditor();
        }
        if (prev.props.chartId !== p.chartId) {
            // (While starting, start() opens the chart asked for once it is ready, see there. A
            // chartId beside the chart the address names already (its path, or a link's entry, an
            // unsaved chart's too), a binding that came late, opens nothing again: a link's state
            // stays on screen. The address decides, Address.onChartIdChange.)
            const to = this.address.onChartIdChange();
            if (this.state.phase === 'ready' && to) void this.go(to, 'prop');
        }
        // (The props to compare with: those before the update a switch of configuration left to this one, see below.)
        const was = this.propsBefore ?? prev.props;
        this.propsBefore = null;
        if (prev.props.configuration !== p.configuration) {
            // (Also while starting or after a failed start: the start under the old one ends, its
            // init answer is not used, and the chart starts again under the new one.)
            this.configLink.switchConfiguration();
            // The rest waits for the update the switch makes (it always sets the state), so it acts
            // on the chart as the switch left it, never on reads and a saved chart of the old
            // configuration. The props that changed with it (bound pens, URL key, display, sync
            // group, compareTo, time zone) are compared there with those before this update, so
            // none of their changes is lost (Fable, round 31).
            this.propsBefore = was;
            return;
        }
        if (was.boundPens !== p.boundPens) this.addLateBoundPens();
        // (A clean tile that gets its controls back reads the list it did not read.)
        if (was.display === 'clean' && p.display !== 'clean' && this.state.phase === 'ready' && this.listsCharts()) {
            void this.savedCharts.load();
            this.savedCharts.replay();
        }
        // (A dialog about the chart as a saved chart, once another chart is on screen or it was
        // saved again, closes: what it asked about is no longer what is there.)
        this.savedDialogs.changed();
        // (The note dialog likewise, once another chart is on screen.)
        this.noteDialogs.changed();
        // (A tag pen's settings opened: its Limits section says what the tag's alarms give, so they are read.)
        const pd = this.state.dialog;
        const qd = prevState.dialog;
        if (pd && pd.kind === 'pen' && this.state.phase === 'ready' && !(qd && qd.kind === 'pen' && qd.id === pd.id)) {
            this.refreshTagInfo(this.state.chart);
        }
        // (The editor of a calculated pen or a condition reads hidden pens too while it is open, see alsoRead.)
        if ((pd?.kind === 'calc') !== (qd?.kind === 'calc') && this.state.phase === 'ready' && prevState.chart === this.state.chart) {
            this.scheduleQuery(false);
        }
        if (was.urlKey !== p.urlKey || was.urlState !== p.urlState || was.chartUrl !== p.chartUrl
            || was.display !== p.display || was.readOnly !== p.readOnly) this.address.claim();
        this.sync.follow();
        if (this.state.phase !== 'ready') return;
        // (Browser Back or Forward while it started: taken up now.)
        if (prevState.phase !== 'ready') this.address.started();
        if (prevState.phase !== 'ready' || was.syncGroup !== p.syncGroup) this.sync.join();
        else this.sync.share();
        if (prevState.phase === 'ready') this.sync.reflect(prevState.chart);
        const chart = this.state.chart;
        if (JSON.stringify(was.compareTo ?? null) !== JSON.stringify(p.compareTo ?? null)) this.applyCompareTo(chart);
        if (viewPropKey(was.view) !== viewPropKey(p.view)) this.applyViewProp();
        const keys = new Set(this.comparisons().map((c) => c.key));
        if (Object.keys(this.state.compare).some((k) => !keys.has(k)) || Object.keys(this.state.compareBars).some((k) => !keys.has(k))) {
            // Earlier values of a comparison that was removed are not shown under another one's label.
            this.setState((st) => ({ compare: Object.fromEntries(Object.entries(st.compare).filter(([k]) => keys.has(k))),
                compareBars: Object.fromEntries(Object.entries(st.compareBars).filter(([k]) => keys.has(k))) }));
        }
        // (A view of a condition: its zoom goes with another view, other capsules or another range;
        // its capsules are read once they are known, and again for another part of its axis.)
        const v = chart.view;
        const pv = prevState.chart.view;
        const otherView = !v || !pv || v.mode !== pv.mode || v.cond !== pv.cond || v.pick !== pv.pick;
        // (Its zooms go with it: a view shown again starts without them.)
        if (otherView && v !== pv) this.zoomBack = NO_ZOOM_BACK;
        // (A live range moving with the clock, "Today so far" growing too, keeps it: it follows its real
        // times below. Another range picked does not.)
        const ex = chart.expr;
        const pex = prevState.chart.expr;
        const otherRange = chart.live && prevState.chart.live
            ? ex?.from !== pex?.from || ex?.to !== pex?.to || (!ex && chart.end - chart.start !== prevState.chart.end - prevState.chart.start)
            : chart.start !== prevState.chart.start || chart.end !== prevState.chart.end;
        // (Another range: its zooms go too, though the same capsules may be on it.)
        if (otherRange && !otherView) this.zoomBack = NO_ZOOM_BACK;
        if (this.state.viewWindow && (otherView || otherRange)) {
            this.setState({ viewWindow: null });
        }
        const plan = this.viewPlan();
        // (The same view laid out anew, a cut widening as an open capsule grows or a capsule coming or
        // leaving on a live chart: the zoom and its Back keep the real times they showed.)
        const laid = this.laidOut;
        if (plan && laid && laid.view === JSON.stringify(plan.view) && laid.scale !== plan.scale
            && (plan.scale.segments.length !== laid.scale.segments.length
                || plan.scale.segments.some((g, k) => g.x0 !== laid.scale.segments[k].x0 || g.start !== laid.scale.segments[k].start))) {
            const moved = movedZoom(this.state.viewWindow, this.zoomBack, laid.scale, plan.scale);
            this.zoomBack = moved.back.axis === laid.axis ? { axis: viewAxisKey(plan), stack: moved.back.stack } : moved.back;
            if (this.state.viewWindow) this.setState({ viewWindow: moved.window });
        }
        this.laidOut = plan ? { view: JSON.stringify(plan.view), axis: viewAxisKey(plan), scale: plan.scale } : null;
        const windows = plan ? plan.windows.map((w) => `${w.key}:${w.range?.start}:${w.range?.end}:${w.width}`).join() : '';
        if (windows !== this.followedWindows) {
            this.followedWindows = windows;
            if (plan) this.loader.followComparisons();
            // (Bound pens read back as far as its reference periods, known only once the condition's capsules are.)
            this.output.schedule();
        }
        if (prevState.chart.alarms !== chart.alarms) {
            // The overlay reads alarms only: no history read for it.
            this.overlays.alarmsSwitched();
        }
        if (prevState.chart.live && !chart.live) {
            // Live values stop: what is on screen stays as it is, and going live again reads the gap.
            this.loader.paused(chart.end);
        }
        if (prevState.chart !== chart || prevState.size.w !== this.state.size.w) {
            this.scheduleQuery(false);
            this.scheduleBars(false);
            this.syncTicker();
            this.address.scheduleUrl();
            this.output.schedule(chart.live && p.liveDelivery === 'responsive');
        }
        if (prevState.chart !== chart || prevState.size.w !== this.state.size.w || was.liveDelivery !== p.liveDelivery) {
            this.syncLive();
        }
        // (The brush table went while its border was dragged: no height is held for it.)
        if (this.state.brushDrag !== undefined && !this.state.chart.brushes?.length) this.setState({ brushDrag: undefined });
        // (An unsaved chart saved: its table keeps the height it had, unless the saved chart has one.)
        const savedNow = this.state.saved?.id;
        if (!prevState.saved && savedNow) {
            const was = this.brushHeightKey(null);
            const height = this.brushTableHeightAt(was);
            const key = this.brushHeightKey(savedNow);
            if (height !== null && this.brushTableHeightAt(key) === null) this.storeBrushHeight(key, height);
        }
        if (prevState.saved !== this.state.saved) {
            this.output.schedule();
            this.address.scheduleUrl();
        }
        if (was.timeZone !== p.timeZone) {
            // Bars fall on the zone's clock and calendar, and a comparison's shift may follow it:
            // read for the new zone (bars read for another zone are not shown).
            this.scheduleQuery(false);
            this.scheduleBars(true);
        }
        if (prevState.bindingShifts !== this.state.bindingShifts && prevState.chart === chart) {
            // The view's comparisons changed: read them, and tell bound pens how far back to read.
            this.scheduleQuery(false);
            this.scheduleBars(false);
            this.output.schedule();
        }
    }

    /** What stops each export running (exportChart's onSwitch). */
    private exportStops = new Set<() => void>();

    /**
     * The chart's configuration: its start, a switch of configuration and a change taken in place
     * (ConfigLink.ts), carried out here.
     */
    private configLink: ConfigLink<Me> = new ConfigLink<Me>({
        request: (op) => this.request(op),
        mounted: () => this.mounted,
        ready: () => this.state.phase === 'ready',
        config: () => this.state.config,
        started: (init, notice, current) => this.started(init, notice, current),
        startFailed: (failure) => this.setState({ phase: 'failed', failure }),
        startingAgain: (start) => this.setState({ phase: 'starting', failure: null }, start),
        switched: (start) => this.switched(start),
        take: (init, notice, said, done) => this.takeConfig(init, notice, said, done),
        clearReads: () => this.clearReads(),
        readTagInfo: () => {
            const chart = this.state.chart;
            void this.tags.renew(chart.pens.filter((p) => p.kind === 'tag' && p.path).map((p) => p.path!), this.limitPaths(chart));
        },
        readData: (force) => {
            this.scheduleQuery(force);
            this.scheduleBars(force);
            this.syncLive();
        },
        alarmsSwitched: () => this.overlays.alarmsSwitched(),
        loadCharts: () => {
            if (this.listsCharts()) void this.savedCharts.load();
        }
    });

    /**
     * The component's configuration changed (ConfigLink.switchConfiguration). Nothing read from the
     * gateway under the old one stays, replies on their way neither (the new one may allow other
     * tags, historians and ranges, and have another chart database): tag info and limits, history,
     * bars and the range they cover, comparisons, alarms and notes, the roles to share with, the
     * saved charts' list, favourites and stars, and the saved chart on screen with its title (the
     * side panel's tag tree and search start again too, see its generation). A new chart
     * generation drops the replies; the chart on screen stays, unsaved, and is read again under
     * the new configuration once its init is in (`start`). A saved chart the view asks for (its
     * chartId, or the page's path) opens again there, with its access checked under the new
     * configuration. A chart that had not started yet (its init on its way) or could not start
     * starts anew.
     */
    private switched(start: () => void) {
        // (An export running stops: nothing more is asked or saved under the old configuration.)
        [...this.exportStops].forEach((stop) => stop());
        this.newGeneration();
        this.tags.reset();
        this.loader.reset();
        this.bars.reset();
        this.overlays.reset();
        this.savedCharts.reset();
        this.address.configurationSwitched();
        const phase = this.state.phase === 'ready' ? 'ready' : 'starting';
        // (A dialog about the chart as a saved chart closes with the new chart generation, see savedDialogs.)
        this.setState({ phase, failure: null, data: {}, barData: {}, compare: {}, compareBars: {}, loaded: null, loads: {}, shareRoles: null, saved: null },
            start);
    }

    /**
     * A change of the configuration taken in place (ConfigLink.changed): the user's permissions,
     * the configuration and its problem, said first; its limits, the chart on screen cut only when
     * it no longer fits (worked out from the chart then on screen, through the sync link, so a
     * group keeps its range, SyncLink.onLimits) and what was cut said after. A notice of something
     * else stays, unless one of these replaces it.
     */
    private takeConfig(init: Init<Me>, configNotice: ConfigNotice | null, said: ConfigNotice | null, done: () => void) {
        // (The admins' clean-up list is put away: the admin role or what counts may have changed with it.)
        if (this.state.unused) void this.savedCharts.loadUnused(true);
        const config = init.configuration;
        const limits = this.limitsOf(config);
        const now = Date.now();
        this.setState((s) => {
            const cut = this.sync.onLimits(s.chart, limits, now);
            const cutText = cut ? adaptNotice('chart', s.chart, cut, limits) : null;
            const notice = configNotice ?? (cutText ? { kind: 'info' as const, text: cutText } : s.notice === said ? null : s.notice);
            return { user: init.user, config, notice, ...(cut ? { chart: cut.state } : {}) } as Pick<State, 'user' | 'config' | 'notice' | 'chart'>;
        }, done);
    }

    /**
     * What the configuration allows to be read changed in place (ConfigLink): what was read under
     * it before goes, replies on their way too (history, bars, comparisons, notes, alarms, tag
     * info and limits), the chart and its settings kept; ConfigLink then reads it all again.
     */
    private clearReads() {
        this.tags.reset();
        this.loader.reset();
        this.bars.reset();
        this.overlays.reset();
        this.setState({ data: {}, barData: {}, compare: {}, compareBars: {}, loaded: null, loads: {} });
    }

    private request<T = any>(op: string, payload: Record<string, unknown> = {}): Promise<T> {
        if (!this.delegate) {
            return Promise.reject(new GatewayError('offline', 'This chart is not connected to the gateway.'));
        }
        return this.delegate.request<T>(op, payload);
    }

    private get tz(): string {
        const tz = this.props.props.timeZone;
        return tz && validTimeZone(tz) ? tz : browserTimeZone();
    }

    private get maxRange(): number {
        return this.limitsOf().maxRange;
    }

    /** What a configuration allows a chart (its pens and range; before it is read: the usual year, no configuration's limit on pens). */
    private limitsOf(config: ConfigInfo | null = this.state?.config ?? null): ChartLimits {
        // (A configuration without a limit on the range: none.)
        return { maxPens: penLimit(config), maxRange: !config ? DEFAULT_MAX_RANGE : config.maxRangeMs ?? Infinity, tz: this.tz };
    }

    private isDesigner(): boolean {
        return inDesigner(this.props.store);
    }

    /** The chart from props.initial: tag pens and span, within the configuration's limits (as every pen added later: the gateway reads no more). */
    private initialChart(now: number): ChartState {
        this.viewAt = now;
        return adaptChart(this.viewChart(now), this.limitsOf(), now).state;
    }

    /** The chart props.initial asks for, with every pen it names (see initialChart). */
    private viewChart(now: number): ChartState {
        const init = this.props.props.initial;
        const pens: PenState[] = [];
        const limited: Array<[number, PenLimits]> = [];
        for (const ip of init.pens) {
            // (By the rules of a chart state's pens: a name or colour of another type never reaches the chart.)
            const pen = viewPen(ip, pens);
            if (!pen) continue;
            const limits = limitsOf(ip.limits);
            if (limits && !limits.off) limited.push([pens.length, limits]);
            pens.push(pen);
        }
        // (Their limits once every pen has its id, p1 for the first: a level that follows a later one names the id it gets.)
        // (A level that names its own pen follows none, as normalizeState has it.)
        for (const [i, limits] of limited) {
            const own = pens[i].id;
            const follows = limits.pens ? Object.entries(limits.pens).filter(([, to]) => to !== own) : [];
            const { pens: _all, ...rest } = limits;
            void _all;
            pens[i] = { ...pens[i], limits: follows.length ? { ...rest, pens: Object.fromEntries(follows) } : rest };
        }
        // (A pen a level follows starts hidden, as in the editor: the chart would show it twice. Not one it cannot follow, as
        // far as is known now: a condition, or a unit given of its own other than the pen's (limits.unitsAgree).)
        const followed = new Set(limited.flatMap(([i]) => limitPenIds(pens[i]).filter((id) => {
            const q = pens.find((x) => x.id === id);
            return !!q && q.kind !== 'cond' && unitsAgree(pens[i].unit, q.unit);
        })));
        for (let i = 0; i < pens.length; i++) if (followed.has(pens[i].id)) pens[i] = { ...pens[i], visible: false };
        // Bound pens marked visible start on the chart (and ones whose binding answers later
        // join it then, see componentDidUpdate).
        for (const b of this.boundPens()) {
            this.knownBound.add(b.id);
            if (b.visible) {
                pens.push({ id: newPenId(pens), kind: 'bound', ref: b.id, color: b.color || nextColor(pens), visible: true,
                    axis: 'auto', line: b.discrete ? 'step' : 'linear' });
            }
        }
        const chart: ChartState = { ...emptyChart(this.props.props.initial, now), pens };
        // (The view's Chain View or Capsule Time, with its periods, part of the view's own chart.)
        const prop = viewPropOf(this.props.props.view);
        if (!prop) {
            this.viewProblem = null;
            return chart;
        }
        const v = withViewProp(chart, prop);
        this.viewProblem = v.problem ?? null;
        return v.chart;
    }

    /** Why the view prop left the view's own chart as it is (a condition named it has not), said as it starts. */
    private viewProblem: string | null = null;

    /**
     * A change of the view prop: its Chain View or Capsule Time put on the chart on screen (its condition
     * added when the prop defines one the chart has not, its periods picked and covered by the range), or
     * why it cannot be; an empty prop leaves the chart's view as it is.
     */
    private applyViewProp(): void {
        const prop = viewPropOf(this.props.props.view);
        if (!prop) return;
        const { chart, problem } = withViewProp(this.state.chart, prop);
        if (problem) {
            this.setState({ notice: { kind: 'info', text: problem } });
            return;
        }
        // (Within the configuration's pen limit and maximum range, as a link opens; said as the view's.)
        const { chart: fitted, notice } = this.adapted(chart, 'view');
        if (notice) this.setState({ notice });
        this.setState({ viewWindow: null });
        this.setChart(fitted);
        this.refreshTagInfo(fitted);
    }

    /**
     * A chart snapshot (a saved chart, a link, the view's chart) as it opens under the configuration
     * now (adaptChart: its pen limit and maximum range, its range worked out now), and the notice
     * that says what was cut. The snapshot is left as it is.
     */
    private adapted(c: ChartState, source: PenLimitSource, config: ConfigInfo | null = this.state.config): { chart: ChartState; notice: Notice | null } {
        const limits = this.limitsOf(config);
        const a = adaptChart(c, limits, Date.now());
        const text = adaptNotice(source, c, a, limits);
        return { chart: a.state, notice: text ? { kind: 'info', text } : null };
    }

    /**
     * A chart's state from the address put on screen as an unsaved chart: a link the page opens
     * with, one pasted into the tab, or browser Back or Forward to a new chart's address. Every one
     * opens as a link does under the configuration now (adapted: its pen limit and maximum range,
     * the notice of what was cut), and what was read for the chart before is dropped. `url` false
     * leaves the address as it is. At the start, the configuration just read and a notice of its
     * own (said before the link's) come along.
     */
    private showLinked(state: ChartState, url: boolean, start: { config: ConfigInfo | null; notice: Notice | null } | null = null): void {
        const { chart, notice } = this.adapted(state, 'link', start ? start.config : this.state.config);
        this.newGeneration();
        this.address.fromLink = true;
        this.setState({ phase: 'ready', saved: null, chart, history: emptyHistory(chart), notice: start?.notice ?? notice,
            data: {}, compare: {}, compareBars: {}, loaded: null, loads: {}, alarms: [], alarmError: null, alarmsTruncated: false });
        this.afterChartChange(chart, url);
    }

    /**
     * The one chart transition of the address (Address's Navigation): what the start, the address
     * or the chartId prop asks for goes on screen here. A saved chart opens with its access checked
     * by the gateway, with a link's state on top or as saved; an unsaved chart's state from a link
     * opens as an unsaved chart, never on a saved chart the view names (so Save makes a new chart of
     * it, and a saved chart the user may not read is never asked for); the view's chart. Each moves
     * the chart generation on (newGeneration), which closes the editors and dialogs of the chart
     * before. `from`: the start (`start`: what it read, and the view's chart it shows), browser
     * history (the address left as it is), a link pasted into the tab (the chart's entry written as
     * it opens), the chartId prop (the view's chart only in place of a saved chart, shown or on its
     * way).
     */
    private async go(to: Navigation, from: 'start' | 'history' | 'paste' | 'prop', start: StartContext | null = null): Promise<void> {
        if (to.kind === 'saved') {
            if (start) {
                // A saved chart's page shows nothing of the link's state until access is confirmed.
                // (openChart cuts the link's state to the pen limit and says so.)
                // (Nothing is said of the chart on screen: the saved chart replaces it, and its answer
                // says its own, also that the configuration switched to has no such chart.)
                if (to.state) this.address.fromLink = true;
                this.setState({ notice: startNotice({ link: start.refused, config: start.configNotice, chart: start.first.notice }, true) });
            }
            await this.openChart(to.id, false, to.state);
        } else if (to.kind === 'linked') {
            this.showLinked(to.state, from === 'paste', start ? { config: start.config, notice: start.configNotice } : null);
        } else if (start) {
            const { first } = start;
            const notice = startNotice({ link: start.refused, config: start.configNotice, chart: first.notice }, false);
            this.setState({ phase: 'ready', chart: first.chart, notice, history: emptyHistory(first.chart) });
            // (Bars too: after a switch of configuration the chart on screen is the same, so no change of it reads them.
            // That chart, cut to the new configuration's limits maybe, goes to the address then: what is
            // there is no longer what is on screen.)
            this.afterChartChange(first.chart, start.again);
        } else if (from === 'history') {
            this.newChart(false, false);
        } else if (from !== 'prop' || this.state.saved || this.opening === this.gens.asked) {
            // (For the chartId prop also while a chart asked for is still on its way: it no longer is
            // asked for, so it does not open.)
            this.newChart(false);
        }
    }

    /**
     * Another chart goes on screen at once (a link's state, a new chart, a switch of configuration):
     * the chart generations move on (shown), and an editor of the chart before (a pen's settings,
     * a calculated pen's draft, comparisons, chart settings) closes; a submit from one opened before
     * is refused (editorOn). The dialogs about a saved chart and the note dialog close by the same
     * generation (savedDialogs.changed, noteDialogs.changed). A saved chart opening asks first and
     * moves the shown generation on only once it comes (openChart).
     */
    private newGeneration(): void {
        this.gens.ask();
        this.shownChanged();
    }

    /** Another chart is on screen now: the editors of the one before close (see newGeneration). */
    private shownChanged(): void {
        const gen = this.gens.show();
        this.setState((s) => (isEditor(s.dialog) && !editorOn(s.dialog, gen)
            ? { dialog: null, dialogBusy: false, dialogError: null, pointPen: null } : null));
    }

    /**
     * The start, once its init is in (ConfigLink.start): the user and configuration, then the chart
     * the address and the view ask for put on screen under it (go). `current`: false once a switch
     * of configuration took over from this start.
     */
    private async started(init: Init<Me>, configNotice: Notice | null, current: () => boolean): Promise<void> {
        const config = init.configuration;
        this.setState({ user: init.user, config, notice: configNotice });
        const now = Date.now();
        // The page's own chart again, now that the pen limit is known (on the first start
        // only: a later configuration change keeps the chart on screen, within its limit).
        // (Its notice, and a link's, say when pens were left out for the limit; a problem of the
        // configuration or a link refused is said before that, startNotice.)
        const again = this.state.phase !== 'starting';
        if (!again) this.viewAt = now;
        const viewed = !again ? this.adapted(this.viewChart(now), 'view', config) : null;
        // (A view prop the view's chart could not take says why, as a change of the prop does: applyViewProp.)
        const first = viewed ? { ...viewed, notice: viewed.notice ?? (this.viewProblem ? { kind: 'info' as const, text: this.viewProblem } : null) }
            : this.adapted(this.state.chart, 'chart', config);
        // (An unsaved chart the page left as an anonymous session went to sign in comes back as the
        // address's entry, Address.takeKeptEntry.)
        if (!again) this.address.takeKeptEntry(init.user.authenticated, now);
        // (Where the address takes the chart: a link's entry counts first, on the saved chart it or
        // the path names, or as the unsaved chart it is, Address.atStart.)
        const { to, refused: why } = this.address.atStart(now);
        const refused: Notice | null = why ? { kind: 'error', text: linkRefused(why) } : null;
        const prop = this.props.props.chartId;
        await this.go(to, 'start', { config, configNotice, first, refused, again });
        if (!current()) return;
        if (to.kind === 'saved') this.setState({ phase: 'ready' });
        // The page asked for another chart while this one started (its chartId changed then,
        // which componentDidUpdate leaves to here): that one opens instead. (Only then: a link
        // refused as it opened stays refused, its notice on screen.)
        const asked = this.address.asked();
        if (this.props.props.chartId !== prop && asked && this.address.askedId() !== (to.kind === 'saved' ? to.id : null)) {
            void this.go(asked, 'start');
        }
        // The list, and star clicks a reload cut short, once the user and configuration from init
        // are in the state: React applies them later (read before, a chart that opened no saved
        // chart saw no configuration yet and read no list).
        this.setState({}, () => {
            if (!this.mounted || !this.listsCharts()) return;
            void this.savedCharts.load();
            this.savedCharts.replay();
        });
    }

    // ----- bound and calculated pens -----

    private boundPens(): BoundPenDef[] {
        const raw = this.props.props.boundPens;
        if (raw !== this.boundCache.raw) {
            this.boundCache = { raw, pens: parseBoundPens(raw) };
        }
        return this.boundCache.pens;
    }

    private notesCache: { key: unknown[]; value: ShownNotes } = { key: [], value: shownNotes(false, { historian: [], own: [], bound: [] }, []) };

    private annotationsCache: { raw: unknown; notes: Note[] } = { raw: undefined, notes: [] };

    /** The binding's annotations shown over the chart's range (at most `MAX_BOUND_NOTES`, `boundNotesIn`). */
    private boundNotes(): { notes: Note[]; truncated: boolean } {
        const raw = this.props.props.annotations;
        if (raw !== this.annotationsCache.raw) this.annotationsCache = { raw, notes: parseAnnotations(raw) };
        const { chart } = this.state;
        return boundNotesIn(this.annotationsCache.notes, chart.start, chart.end);
    }

    /**
     * The notes on screen, the one set the plot, the note flags and the notes list are made from:
     * the historians', the chart's own and a binding's annotations, none while Notes is off (the
     * notes themselves kept). The same object while none of them changed.
     */
    private shownNotes(): ShownNotes {
        const s = this.state;
        const bound = this.boundNotes().notes;
        const key = [s.showNotes, s.hnotes, s.chart.notes, bound, s.chart.pens];
        if (key.every((k, i) => k === this.notesCache.key[i])) return this.notesCache.value;
        const value = shownNotes(s.showNotes, { historian: s.hnotes, own: s.chart.notes, bound }, s.chart.pens);
        this.notesCache = { key, value };
        return value;
    }

    /** The data per pen and per comparison, worked out again only when an input changed (chart/penData.ts). */
    private dataCache = new PenDataCache();

    /** Data per pen id: tag pens from the gateway, bound pens from props, calculated here. */
    private penData(): Record<string, PenResult> {
        const s = this.state;
        return this.dataCache.penData({ chart: s.chart, facts: this.facts(), data: this.settled().data, barData: s.barData,
            coverWanted: this.coverWanted(s.chart) });
    }

    private settledCache: { from?: Record<string, PenResult>; data: Record<string, PenResult>; previews: Record<string, PenData> } =
        { data: {}, previews: {} };

    /**
     * The history as the chart takes it: each pen's data without the provisional slices drawn over it
     * (series.settledAll), and those slices apart (series.previews), which only the drawing takes.
     */
    private settled(): { data: Record<string, PenResult>; previews: Record<string, PenData> } {
        const from = this.state.data;
        if (this.settledCache.from !== from) {
            this.settledCache = { from, data: settledAll(from, this.settledCache.data), previews: previews(from) };
        }
        return this.settledCache;
    }

    private comparisonCache: { key: unknown[]; value: Comparison[] } = { key: [], value: [] };

    /** The chart's comparisons: its preset, the times typed, those the view binds (at most four). */
    private comparisons(chart = this.state.chart): Comparison[] {
        // (Chain View and Capsule Time read each period of their condition as a comparison of its own, and no other.)
        const plan = this.viewPlan();
        return plan ? plan.windows : this.ownComparisons(chart);
    }

    /** The comparisons the chart is set to, whether or not a view of a condition shows them now. */
    private ownComparisons(chart = this.state.chart): Comparison[] {
        const key = [chart.start, chart.compare, chart.compareShifts, this.state.bindingShifts, this.tz];
        if (key.every((k, i) => k === this.comparisonCache.key[i])) return this.comparisonCache.value;
        const value = comparisonsOf(chart, this.tz, this.state.bindingShifts);
        this.comparisonCache = { key, value };
        return value;
    }

    /**
     * The compareTo prop's times, as offsets from the chart's start now (as a time typed in
     * the dialog is): a live chart then keeps comparing with the same stretch as it moves. A
     * time that is not before the chart's start is left out, and said so.
     */
    private applyCompareTo(chart: ChartState) {
        const times = parseCompareTimes(this.props.props.compareTo);
        const shifts: number[] = [];
        const refused: string[] = [];
        for (const t of times) {
            const r = shiftTo(t, chart.start, this.tz);
            // (A binding that follows the moving chart answers a moment later: an offset within a
            // few seconds of one there is keeps that one, so its comparison is not read again.)
            if (r.ok) shifts.push(this.state.bindingShifts.find((x) => Math.abs(x - r.shift) < 5000) ?? r.shift);
            else refused.push(r.error);
        }
        if (JSON.stringify(shifts) !== JSON.stringify(this.state.bindingShifts)) this.setState({ bindingShifts: shifts });
        if (refused.length) this.toast(`A comparison from the view is left out. ${refused[0]}`);
    }

    /** The comparison curves per pen, one per comparison (chart/penData.ts). */
    private compareData(): Record<string, CompareCurve[]> {
        const s = this.state;
        return this.dataCache.compareData({ chart: s.chart, facts: this.facts(), comparisons: this.comparisons(), compare: s.compare,
            compareBars: s.compareBars });
    }

    private planCache: { key: unknown[]; value: ViewPlan | null } = { key: [], value: null };

    /** Chain View or Capsule Time of a condition, as planned now (chart/viewData.ts); null when neither is on, or its condition has no period. */
    private viewPlan(): ViewPlan | null {
        const s = this.state;
        const asked = s.chart.view;
        if (!asked) return null;
        const caps = this.penData()[asked.cond]?.capsules;
        const colors = s.chart.capsuleColors;
        const maxSpan = longestSpan(this.maxRange);
        const key = [asked, caps, Math.round(this.plotWidth()), this.tz, s.viewWindow, colors, maxSpan];
        if (key.every((k, i) => k === this.planCache.key[i])) return this.planCache.value;
        // (A reference period longer than the configuration's maximum range is not read: the Pens tab says why.)
        const view = readableRefs(asked, maxSpan);
        // (An open period ends where its data does: the scale moves as live values come, not with the clock.)
        const first = caps?.length ? viewPlan(view, caps, 0, this.plotWidth(), this.tz, null, colors) : null;
        const value = first && s.viewWindow ? viewPlan(view, caps!, 0, this.plotWidth(), this.tz, clampWindow(first.scale, s.viewWindow), colors) : first;
        this.planCache = { key, value };
        return value;
    }

    private shownCache: { key: unknown[]; value: ChartState } = { key: [], value: null as unknown as ChartState };

    /**
     * The chart as drawn: the chart itself, or in a view the part of the view's axis shown, with its
     * pinned traces and brushes laid on it (every time on it is along x).
     */
    private shownChart(plan = this.viewPlan()): ChartState {
        const c = this.state.chart;
        if (!plan) return c;
        const key = [c, plan, this.state.viewWindow];
        if (key.every((k, i) => k === this.shownCache.key[i])) return this.shownCache.value;
        const w = clampWindow(plan.scale, this.state.viewWindow) ?? { x0: plan.scale.min, x1: plan.scale.max };
        const value: ChartState = { ...c, start: w.x0, end: w.x1, live: false, expr: undefined, traces: viewTraces(c.traces, plan.scale),
            brushes: viewBrushes(c.brushes, plan.scale) };
        this.shownCache = { key, value };
        return value;
    }

    /** The end a range-bound pen should cover now (ChartOutput.coverWanted). */
    private coverWanted(chart: ChartState): number {
        return this.output.coverWanted(chart.live, chart.end);
    }

    // ----- pen descriptions -----

    private factsCache: { key: unknown[]; value: PenFacts | null } = { key: [], value: null };

    /** What the chart knows of its pens beyond their settings (chart/penFacts.ts), made again when what it comes from changed. */
    private facts(): PenFacts {
        const s = this.state;
        const key = [s.tagInfo, s.tagLimits, this.boundPens(), this.tz, s.config?.stateColors];
        if (this.factsCache.value && key.every((k, i) => k === this.factsCache.key[i])) return this.factsCache.value;
        const value = new PenFacts({ tagInfo: s.tagInfo, tagLimits: s.tagLimits, bound: this.boundPens(), tz: this.tz,
            stateColors: s.config?.stateColors ?? [] });
        this.factsCache = { key, value };
        return value;
    }

    /**
     * A numeric pen's limits as drawn, or null when it shows none. On a range reaching back more than
     * an hour, the levels read from a tag are its setpoints now, marked current.
     */
    private penLimits(p: PenState): ResolvedLimits | null {
        const f = this.facts();
        const r = f.limitsApply(p) ? f.limitsSet(p) : null;
        return r && markCurrent(r, p.kind === 'tag', this.rangeCoversPast());
    }

    /** The chart's range holds samples from more than an hour ago (live or not): see coversPast. */
    private rangeCoversPast(): boolean {
        const c = this.state.chart;
        const now = Date.now();
        // (A live chart's range ends now: only its span counts.)
        return coversPast(c.live ? now - (c.end - c.start) : c.start, now);
    }

    /** Tags whose limits are wanted now: those pens follow, and the tag pen whose settings are open (its Limits section says what the tag offers). */
    private limitPaths(chart: ChartState): string[] {
        const d = this.state.dialog;
        const open = d && d.kind === 'pen' ? d.id : null;
        return chart.pens.filter((p) => p.kind === 'tag' && p.path && (this.facts().followsTagLimits(p) || p.id === open)).map((p) => p.path!);
    }

    private penSource(p: PenState): string {
        if (p.kind === 'tag') return p.path ?? '';
        if (p.kind === 'bound') return `Bound: ${p.ref}`;
        // (Its inputs by the names its expression calls them.)
        return `${p.kind === 'cond' ? 'Condition' : 'Calculated'}: ${exprLabel(p.expr ?? '')}`;
    }

    // ----- tag info, history, live -----

    /** Tag info and limits: their reads and the order of their answers, written into this state. */
    private tags = new TagInfoLoader({
        request: (op, payload) => this.request(op, payload),
        state: () => this.state,
        update: (fn) => this.setState((s) => fn(s) as Pick<State, keyof TagInfoState> | null),
        mounted: () => this.mounted
    });

    /**
     * Reads what the chart does not know yet about its tag pens: each tag's info, and the limits of
     * the tags in limitPaths. With `fresh` (paths whose limits are followed), those tags' limits are
     * read again from the tags.
     */
    private refreshTagInfo(chart: ChartState, fresh?: string[]): void {
        if (fresh) void this.tags.readAgain(fresh);
        else void this.tags.read(chart.pens.filter((p) => p.kind === 'tag' && p.path).map((p) => p.path!), this.limitPaths(chart));
    }

    /**
     * Tags whose pens show limits from them are read again, from the tag itself: alarm setpoints and
     * the engineering range are configuration that rarely changes, or a setpoint bound to an
     * operator's tag. Every 15 seconds keeps them close behind the tag at the cost of one small batch
     * read per chart, and only while such a pen is on screen (see followsTagLimits; the gateway reads
     * fresh at most every 5 s).
     */
    private refreshLimits = (paths?: string[]) => {
        const chart = this.state.chart;
        if (!this.mounted || this.state.phase !== 'ready' || document.hidden) return;
        const list = paths ?? chart.pens.filter((p) => this.facts().followsTagLimits(p)).map((p) => p.path!);
        if (list.length) this.refreshTagInfo(chart, [...new Set(list)]);
    };

    /** Tag pens whose data is needed: visible ones, and inputs of visible calculated pens. */
    private neededTagPens(chart: ChartState): PenState[] {
        const needed = this.neededPens(chart);
        return chart.pens.filter((p) => p.kind === 'tag' && needed.has(p.id));
    }

    /** Every pen whose data is needed (penDependencies: the one rule for reads and exports). */
    private neededPens(chart: ChartState): Set<string> {
        return penDependencies(chart.pens, this.alsoRead(chart));
    }

    /**
     * Pens read whether they are visible or not: the condition a Chain View or Capsule Time shows,
     * and while the editor of a calculated pen or a condition is open every pen, so its result
     * shows over hidden inputs too (and over the hidden pen it edits).
     */
    private alsoRead(chart: ChartState): string[] {
        if (this.state.dialog?.kind === 'calc') return chart.pens.map((p) => p.id);
        return chart.view ? [chart.view.cond] : [];
    }

    /**
     * The tag pens the chart reads: ordinary history (and each comparison's) for those not drawn
     * as bars per period, bars for those that are (penReads).
     */
    private readPens(chart: ChartState): { history: PenState[]; bars: PenState[] } {
        const r = penReads(chart.pens, (p) => this.facts().barsKey(p) !== null, this.alsoRead(chart));
        const tags = chart.pens.filter((p) => p.kind === 'tag' && !!p.path);
        return { history: tags.filter((p) => r.history.has(p.id)), bars: tags.filter((p) => r.bars.has(p.id)) };
    }

    /** One count for this load's history, comparison and bar reads (see LoadCount). */
    private loadCount = new LoadCount();

    /** Bars per period and each comparison's bars: read and kept by the bars loader, written into this state. */
    private bars = new BarsLoader({
        request: (op, payload) => this.request(op, payload),
        now: () => Date.now(),
        view: () => this.loaderView(),
        state: () => this.state,
        update: (fn) => this.setState((s) => fn(s) as Pick<State, keyof BarsState> | null),
        mounted: () => this.mounted,
        toast: (text) => this.toast(text)
    }, this.loadCount);

    /** What the chart said when its history could not be read: taken away once a read comes through. */
    private historyNotice: Notice | null = null;

    /** History, comparisons and live values: read and kept by the loader, written into this state. */
    private loader = new HistoryLoader({
        request: (op, payload) => this.request(op, payload),
        view: () => this.loaderView(),
        state: () => this.state,
        update: (fn, done, advanceLiveEdge) => {
            const now = advanceLiveEdge ? this.now() : null;
            this.setState((s) => {
                const patch = fn(s) as Pick<State, keyof LoaderState> | null;
                // Draw the new samples and move the time window in the same update.
                return patch && now !== null && s.chart.live ? { ...patch, chart: this.tickChart(s.chart, now) } : patch;
            }, done);
        },
        generation: () => this.gens.asked,
        mounted: () => this.mounted,
        penName: (id) => {
            const p = this.state.chart.pens.find((x) => x.id === id);
            return p ? this.facts().name(p) : id;
        },
        toast: (text) => this.toast(text),
        failed: (text) => {
            const notice: Notice = { kind: 'error', text };
            this.historyNotice = notice;
            this.setState({ notice });
        },
        recovered: () => this.setState((s) => (s.notice && s.notice === this.historyNotice ? { notice: null } : null)),
        afterRead: () => this.overlays.afterRead(),
        covered: (end) => this.overlays.covered(end)
    }, this.loadCount);

    /** The plot's width in pixels (before the first layout, the component's less the axes). */
    private plotWidth(): number {
        return this.optionCache.geometry?.plotWidth ?? Math.max(200, this.state.size.w - 120);
    }

    /** What the loader reads for: the range, the tag pens it needs and how wide the plot is. */
    private loaderView(): LoaderView & BarsView {
        const chart = this.state.chart;
        const reads = this.readPens(chart);
        const plan = this.viewPlan();
        return {
            chart: { start: chart.start, end: chart.end, live: chart.live },
            pens: reads.history.map((p) => ({ id: p.id, path: p.path!, discrete: this.facts().discrete(p),
                // (A read's provisional slices only for a pen they are drawn for: previewOf.)
                ...(this.drawsPreview(p, plan) ? {} : { noQuick: true }),
                ...(['points', 'bar'].includes(this.facts().style(p)) ? { marks: true } : {}) })),
            bars: reads.bars.map((p) => ({ id: p.id, path: p.path!, spec: this.facts().barsKey(p)!,
                every: p.bars!.every, unit: p.bars!.unit, value: p.bars!.value })),
            width: this.plotWidth(),
            liveDelivery: this.props.props.liveDelivery,
            comparisons: this.comparisons(chart),
            maxRange: this.maxRange,
            tz: this.tz
        };
    }

    private scheduleQuery(force: boolean) {
        this.loader.schedule(force);
    }

    private scheduleBars(force: boolean) {
        this.bars.schedule(force);
    }

    private syncLive() {
        this.loader.syncLive();
    }

    /**
     * The chart generations (chart/editor.ts): `asked` changes whenever another chart is asked for,
     * and replies for an older one are dropped; `shown` once another chart is on screen, and the
     * editors and dialogs opened on the one before close.
     */
    private gens = new ChartGenerations();

    /** Alarms and notes over the pens: read and kept by their loader, written into this state. */
    private overlays = new OverlayLoader({
        request: (op, payload) => this.request(op, payload),
        view: () => this.overlayView(),
        state: () => this.state,
        update: (fn) => this.setState((s) => fn(s) as Pick<State, keyof OverlayState> | null),
        generation: () => this.gens.asked,
        mounted: () => this.mounted,
        pathName: (path) => this.pathName(path)
    });

    /** What the overlay loader reads for. */
    private overlayView(): OverlayView {
        const chart = this.state.chart;
        return {
            chart: { start: chart.start, end: chart.end, live: chart.live, alarms: chart.alarms },
            alarmPaths: this.neededTagPens(chart).map((p) => p.path!),
            alarmsAvailable: !!this.state.config?.alarms,
            // (Hidden pens too: hiding a pen's line does not hide what was noted on it.)
            notePaths: [...new Set(chart.pens.filter((p) => p.kind === 'tag' && !!p.path).map((p) => p.path!))],
            notesOn: this.state.showNotes && !!this.state.config?.exists,
            maxRange: this.maxRange
        };
    }

    /** The chart has reported its size once. */
    private sized = false;
    private futureTicker = 0;

    /** The document shown or hidden: shown again, a daily open that is due goes now (SavedCharts.daily). */
    private onVisibility = (): void => {
        if (this.mounted && document.visibilityState === 'visible') this.savedCharts.daily();
    };
    /** The fixed range whose history was read once more after its end (finalReadDue). */
    private finalHistory: { start: number; end: number } | null = null;
    private limitsTicker = 0;

    private pathName(path: string): string {
        const pen = this.state.chart.pens.find((p) => p.path && p.path.toLowerCase() === path.toLowerCase());
        return pen ? this.shortLabel(pen) : path;
    }

    /** Tag pens a note can be put on: their tags' historians keep it. */
    private notePens(): NotePen[] {
        return this.state.chart.pens.filter((p) => p.kind === 'tag' && p.path)
            .map((p) => ({ id: p.id, name: fullLabel(this.labelOf(p.id)), color: p.color, path: p.path! }));
    }

    /** The note dialog's submit and removal (NoteDialogs.ts). */
    private noteDialogs = new NoteDialogs({
        state: () => this.state,
        update: (patch) => this.setState(patch as Pick<State, keyof NoteDialogState>),
        generation: () => this.gens.shown,
        mounted: () => this.mounted,
        canNote: () => this.canNote(),
        notePens: () => this.notePens(),
        overlays: this.overlays
    });

    private syncTicker() {
        const chart = this.state.chart;
        const every = chart.live
            ? Math.round(Math.max(1000, Math.min(60_000, (chart.end - chart.start) / Math.max(200, this.state.size.w)))) : 0;
        // Timers are made again only when what drives them changes, not on every tick
        // (a timer cleared each tick would never fire if its period is the longer one).
        if (every !== this.tickerEvery) {
            window.clearInterval(this.ticker);
            this.ticker = 0;
            this.tickerEvery = every;
            if (every) {
                this.ticker = window.setInterval(() => {
                    if (!this.mounted || !this.state.chart.live) return;
                    const now = Date.now();
                    this.setState((s) => ({ chart: this.tickChart(s.chart, now) }));
                }, every);
            }
        }
        // Alarms and notes on their own clocks: the chart ticker may run only once a minute.
        this.overlays.syncTimers();
    }

    private tickerEvery = 0;

    // ----- URL and outputs -----

    /** props.output: the range bindings read, sampled while live and held for an export (ChartOutput.ts). */
    private output = new ChartOutput({
        // (Not in the Designer, which would save it into the view: see inDesigner.)
        writable: () => this.mounted && !this.isDesigner(),
        now: () => {
            const { chart, saved } = this.state;
            // (A view's capsules are within the chart's range: bindings read no earlier for them; its reference
            // periods may be long before it, as far back as the earliest.)
            const plan = this.viewPlan();
            const refs = plan?.view.mode === 'capsule' ? plan.view.refs ?? [] : [];
            const shifts = plan ? refs.map((r) => Math.max(0, chart.start - r.start)) : this.comparisons().map((c) => c.shift);
            return { start: chart.start, end: chart.end, live: chart.live, shifts,
                chartId: saved?.id ?? '', title: saved?.title ?? '', changed: saved ? !sameChart(chart, saved.state) : chart.pens.length > 0 };
        },
        write: (out) => this.props.store.props.write('output', out),
        setTimer: (fn, ms) => window.setTimeout(fn, ms),
        clearTimer: (id) => window.clearTimeout(id)
    });

    // ----- chart state changes -----

    private setChart(next: ChartState, opts: { history?: boolean; keepExpr?: boolean; rememberOrigin?: boolean } = {}) {
        if (next === this.state.chart) return;
        const cur = this.state.chart;
        const rangeChanged = cur.start !== next.start || cur.end !== next.end || cur.live !== next.live;
        // Moved or zoomed by hand: no longer "Today so far", just the range on screen.
        if (next.expr && rangeChanged && !opts.keepExpr) next = { ...next, expr: undefined };
        // (The range it stands for in its sync group: the group's whole range while it shows a cut of it.)
        const was = this.sync.fullOf(cur);
        this.setState((s) => ({
            chart: next,
            history: opts.history !== false && rangeChanged ? pushHistory(s.history, was, opts.rememberOrigin) : s.history
        }));
    }

    private updatePens(fn: (pens: PenState[]) => PenState[]) {
        const pens = fn(this.state.chart.pens);
        // (A view of a condition removed ends with it.)
        const next = keptView({ ...this.state.chart, pens });
        this.setChart(next, { history: false });
        this.refreshTagInfo(next);
    }

    private onCopyLink = async () => {
        const link = this.address.link();
        if (!link) return this.toast('Cannot link this saved chart. No matching chart page is configured and this chart cannot use URL state.');
        const s = this.state;
        const what = this.address.urlShared() ? (s.saved ? `It opens "${s.saved.title}" as saved: another chart on this page keeps this chart's urlKey.`
            : 'It opens this page; another chart on this page keeps this chart\'s urlKey, so the link does not carry this chart.')
            : !s.saved ? 'It opens this chart as it is now, without saving it.'
            : sameInAddress(s.chart, s.saved.state) ? `It opens "${s.saved.title}" for whoever may open it.`
                : sameChart(s.chart, s.saved.state) ? `It opens "${s.saved.title}" with your x-traces, range brushes and their columns.`
                : `It opens "${s.saved.title}" with your unsaved changes on top.`;
        try {
            await navigator.clipboard.writeText(link);
            this.toast(`Link copied. ${what}`);
        } catch {
            // No clipboard (an insecure page): show it to copy by hand.
            window.prompt('Copy this link', link);
        }
    };

    /** A Charts row's Copy link to chart: a link that opens that saved chart as saved, for whoever may open it. */
    private copyChartLink = async (c: { id: string; title: string }) => {
        const link = this.address.savedLink(c.id);
        if (!link) return this.toast('Cannot link this saved chart. No matching chart page is configured and this chart cannot use URL state.');
        try {
            await navigator.clipboard.writeText(link);
            this.toast(`Link copied. It opens "${c.title}" for whoever may open it.`);
        } catch {
            window.prompt('Copy this link', link);
        }
    };

    /** A short message at the bottom of the chart; with an action (Undo), a button in it, and longer. */
    private toast(text: string, action?: ToastAction) {
        // (The newest toast's own time: the same text shown again is not cleared by the first one's.)
        const shown = ++this.toastCount;
        this.setState({ toast: text, toastAction: action ?? null });
        window.setTimeout(() => {
            if (this.mounted && this.toastCount === shown) this.setState({ toast: null, toastAction: null });
        }, action ? 8000 : 3500);
    }
    private toastCount = 0;

    /** Whether the chart has as many pens as the configuration allows (and says so). */
    private atPenLimit(): boolean {
        const max = penLimit(this.state.config);
        if (this.state.chart.pens.length < max) {
            // (A pen is on its way: a layout the chart then picks by itself is announced, see announceAutoStack.)
            this.penAddedAt = Date.now();
            return false;
        }
        this.toast(`A chart here has at most ${max} pens.`);
        return true;
    }

    private toggleTag = (node: TagNode) => {
        const path = node.path;
        const existing = this.state.chart.pens.find((p) => p.kind === 'tag' && p.path?.toLowerCase() === path.toLowerCase());
        if (existing) {
            this.updatePens((pens) => pens.filter((p) => p !== existing));
            return;
        }
        if (this.atPenLimit()) return;
        // (What the tree read; a tag info read on its way, or already in, says the same or newer.)
        if (node.info) this.tags.learned(path, node.info);
        this.updatePens((pens) => [...pens, {
            id: newPenId(pens), kind: 'tag', path, color: nextColor(pens), visible: true, axis: 'auto',
            line: node.info?.discrete ? 'step' : 'linear'
        }]);
    };

    /** A tag dragged from the tag tree onto the chart: added there (a tag already on it stays). */
    private onDropTag = (e: React.DragEvent<HTMLDivElement>) => {
        const path = e.dataTransfer.getData('application/x-pcu-tag');
        this.setState({ dropping: false });
        if (!path || this.props.props.readOnly) return;
        e.preventDefault();
        const on = this.state.chart.pens.some((p) => p.kind === 'tag' && p.path?.toLowerCase() === path.toLowerCase());
        if (!on) this.toggleTag({ path, name: path.split('/').pop() ?? path, folder: false, hasChildren: false });
    };

    /**
     * A bound pen whose binding answered after the chart started, marked visible, joins the
     * page's own chart (not a saved chart or a link, which list their pens themselves).
     * Pens seen before are left as the user has them.
     */
    private addLateBoundPens() {
        // Before start-up the page's chart is built again once the configuration (and its
        // pen limit) is known.
        if (this.state.phase !== 'ready') return;
        const fresh = this.boundPens().filter((b) => !this.knownBound.has(b.id));
        fresh.forEach((b) => this.knownBound.add(b.id));
        if (this.state.saved || this.address.routeId || this.address.fromLink) return;
        const room = Math.max(0, penLimit(this.state.config) - this.state.chart.pens.length);
        // Within the pen limit; the rest stay in the side panel to add by hand.
        const add = fresh.filter((b) => b.visible && !this.state.chart.pens.some((p) => p.kind === 'bound' && p.ref === b.id))
            .slice(0, room);
        if (!add.length) return;
        this.setState((s) => {
            const pens = [...s.chart.pens];
            for (const b of add) {
                pens.push({ id: newPenId(pens), kind: 'bound', ref: b.id, color: b.color || nextColor(pens), visible: true,
                    axis: 'auto', line: b.discrete ? 'step' : 'linear' });
            }
            return { chart: { ...s.chart, pens } };
        });
    }

    /** The ids of the pens a calculated pen or a condition reads. */
    private calcInputs(pen: PenState): string[] {
        return inputIds(pen);
    }

    /** A list that opens takes the focus once, so Escape and Tab work from there (a stable ref: not on every render). */
    private focusOnOpen = (el: HTMLElement | null) => { el?.focus(); };

    /** Points out a pen already on the chart: its legend entry flashes. */
    private revealPen(pen: PenState | undefined) {
        if (!pen) return;
        this.setState({ flashPen: pen.id });
        window.setTimeout(() => { if (this.mounted && this.state.flashPen === pen.id) this.setState({ flashPen: null }); }, 1400);
    }

    private toggleBound = (id: string) => {
        const existing = this.state.chart.pens.find((p) => p.kind === 'bound' && p.ref === id);
        if (existing) {
            this.updatePens((pens) => pens.filter((p) => p !== existing));
            return;
        }
        if (this.atPenLimit()) return;
        const def = this.boundPens().find((b) => b.id === id);
        this.updatePens((pens) => [...pens, {
            id: newPenId(pens), kind: 'bound', ref: id, color: def?.color || nextColor(pens), visible: true, axis: 'auto',
            line: def?.discrete ? 'step' : 'linear'
        }]);
    };

    /** A new path keeps the pen id. Retire its old reads before showing that id under the new path. */
    private changeSource(pen: PenState, change: SourceChange) {
        if ('ref' in change) {
            this.updatePens((pens) => withSource(pens, pen, change));
            return;
        }
        this.loader.reset();
        this.bars.reset();
        this.overlays.reset();
        // Keep the other pens on screen. componentDidUpdate reads the new chart and follows it live.
        const without = <T,>(values: Record<string, T>) => {
            const kept = { ...values };
            delete kept[pen.id];
            return kept;
        };
        this.setState((s) => ({
            chart: { ...s.chart, pens: withSource(s.chart.pens, pen, change) },
            data: without(s.data), barData: without(s.barData), loads: without(s.loads), answered: without(s.answered ?? {}),
            compare: Object.fromEntries(Object.entries(s.compare).map(([k, c]) => [k, { ...c, pens: without(c.pens) }])),
            compareBars: Object.fromEntries(Object.entries(s.compareBars).map(([k, c]) => [k, without(c)]))
        }), () => this.refreshTagInfo(this.state.chart));
    }

    private changePen = (id: string, patch: Partial<PenState>) => {
        this.updatePens((pens) => {
            // (A pen a level of its limits starts to follow is hidden: the chart would show it twice.)
            const before = limitPenIds(pens.find((p) => p.id === id) ?? {});
            const newly = patch.limits !== undefined ? limitPenIds({ limits: patch.limits }).filter((x) => !before.includes(x)) : [];
            return pens.map((p) => (p.id === id ? { ...p, ...patch } : newly.includes(p.id) && p.visible ? { ...p, visible: false } : p));
        });
    };

    /**
     * The chart's pens a level of a pen's limits may follow, with each one's last value; one of another unit, shown as bars per period
     * or a step lane, a condition or the pen itself marked so (the editor names it, never offers it, and a drop of it says why:
     * LimitsEditor.notFollowed).
     */
    private limitPens(of: PenState): LimitPen[] {
        const f = this.facts();
        const unit = f.shownUnit(of);
        // (A pen shown as bars per period or as a step lane is named, never offered: a count or a sum per hour, or a
        // state, is no level of a value.)
        return this.state.chart.pens.map((x) => {
            if (x.id === of.id || x.kind === 'cond') {
                return { id: x.id, name: fullLabel(this.labelOf(x.id)), color: x.color, unit: f.shownUnit(x), notLevel: x.id === of.id ? 'self' as const : 'condition' as const };
            }
            const d = this.state.data[x.id]?.data;
            let latest: number | undefined;
            for (let i = (d?.v.length ?? 0) - 1; i >= 0 && latest === undefined; i--) if (typeof d!.v[i] === 'number') latest = d!.v[i] as number;
            return { id: x.id, name: fullLabel(this.labelOf(x.id)), color: x.color, unit: f.shownUnit(x), ...(latest !== undefined ? { latest } : {}),
                ...(unitsAgree(unit, f.shownUnit(x)) ? {} : { otherUnit: true }),
                ...(f.barsKey(x) ? { notLevel: 'bars' as const } : f.discrete(x) ? { notLevel: 'lane' as const } : {}) };
        });
    }

    private movePen = (id: string, dir: -1 | 1) => {
        this.updatePens((pens) => {
            const i = pens.findIndex((p) => p.id === id);
            const j = i + dir;
            if (i < 0 || j < 0 || j >= pens.length) return pens;
            const out = pens.slice();
            [out[i], out[j]] = [out[j], out[i]];
            return out;
        });
    };

    /** A calculated pen or condition as drafted in its editor, as a pen of the chart. */
    private draftPen(kind: 'calc' | 'cond', editId: string | null, v: DerivedDraft): PenState {
        const pens = this.state.chart.pens;
        const was = editId ? pens.find((p) => p.id === editId) : undefined;
        return { ...(was ?? { color: nextColor(pens), visible: true, axis: 'auto', line: kind === 'cond' ? 'step' : 'linear' }),
            id: was?.id ?? newPenId(pens, kind === 'cond' ? 'k' : 'c'), kind, expr: v.expr, name: v.name.trim() || undefined,
            unit: kind === 'calc' ? v.unit.trim() || undefined : undefined, inputs: v.inputs,
            ...(kind === 'cond' ? { minMs: v.minMs || undefined, bridgeMs: v.bridgeMs || undefined } : {}) } as PenState;
    }

    /** What a draft gives over the chart's data now, for its editor: a reading, or why it cannot be worked out. */
    private checkDraft(kind: 'calc' | 'cond', editId: string | null, v: DerivedDraft): DraftCheck {
        const chart = this.state.chart;
        // (Without an input it would hold for all time: a condition true from 1970 to 9999 is no period.)
        if (kind === 'cond' && !/\{[^{}]+\}/.test(v.expr)) return { ok: false, error: 'A condition needs at least one input in its expression, such as {Status} = "Running".' };
        const pen = this.draftPen(kind, editId, v);
        const pens = [...chart.pens.filter((p) => p.id !== pen.id), pen];
        const data = this.penData();
        let r: PenResult | undefined;
        try {
            // (Over the range on screen, as the chart holds it: a constant from its start to its end, and
            // only the periods of a condition that touch it.)
            r = evaluateCalcs(pens, data, this.facts(), { only: new Set([pen.id]), from: chart.start, span: { start: chart.start, end: chart.end },
                ...heldTo(chart, Date.now()), maxValues: 2_000_000 })[pen.id];
        } catch (e) {
            return { ok: false, error: errorText(e) };
        }
        if (!r) return { ok: false, error: 'It cannot be worked out.' };
        if (r.error) return { ok: false, error: r.error.message };
        const d = r.data;
        if (!d) return { ok: false, error: 'No data yet.' };
        const rough = v.inputs.some((i) => data[i.pen]?.data?.mode === 'agg') ? 'from aggregated data, zoom in for raw' : undefined;
        if (kind === 'cond') {
            const caps = r.capsules ?? [];
            const inside = caps.reduce((n, c) => n + (Math.min(c.end, chart.end) - Math.max(c.start, chart.start)), 0);
            const share = chart.end > chart.start ? Math.round((100 * Math.max(0, inside)) / (chart.end - chart.start)) : 0;
            return { ok: true, note: rough, text: caps.length
                ? `${caps.length} ${caps.length === 1 ? 'period' : 'periods'} in this range, true ${share}% of the time${caps.some((c) => c.open) ? ', the last still open' : ''}`
                : 'Never true in this range.' };
        }
        // (The points in the range on screen: data held from a wider read may reach past it.)
        let last = -1;
        let count = 0;
        for (let i = d.t.length - 1; i >= 0; i--) {
            if (d.t[i] < chart.start || d.t[i] > chart.end) continue;
            count++;
            if (last < 0 && d.q?.[i] !== 3 && d.v[i] !== null) last = i;
        }
        if (last < 0) return { ok: true, note: rough, text: 'No value in this range.' };
        const value = d.v[last];
        const shown = typeof value === 'number' ? formatNumber(value, pen.format) : String(value);
        return { ok: true, note: rough, text: `${shown}${pen.unit ? ` ${pen.unit}` : ''} at ${formatLong(d.t[last], this.tz)}, ${count} ${count === 1 ? 'point' : 'points'}` };
    }

    /** The unit a draft's expression gives from its inputs' units. */
    private draftUnit = (v: DerivedDraft): string => {
        try {
            const chart = this.state.chart;
            return exprUnit(v.expr, (name) => {
                const inp = v.inputs.find((i) => i.name.toLowerCase() === name.toLowerCase());
                const p = inp && chart.pens.find((x) => x.id === inp.pen);
                return p ? this.facts().unit(p) : undefined;
            });
        } catch {
            return '';
        }
    };

    private submitDerived = (v: DerivedDraft) => {
        const d = this.state.dialog;
        // (Refused when opened on another chart than the one on screen: its draft names that chart's pens.)
        if (!d || d.kind !== 'calc' || !editorOn(d, this.gens.shown)) return;
        const pen = this.draftPen(d.penKind, d.editId, v);
        if (d.editId) {
            this.updatePens((pens) => pens.map((p) => (p.id === d.editId ? pen : p)));
        } else {
            if (this.atPenLimit()) return;
            // The number format of its first input (a delta of 0.0 m³/h reads the same way), not for a
            // rate: a derivative is far smaller than its pen and needs its own decimals.
            const src = this.state.chart.pens.find((p) => p.id === v.inputs[0]?.pen);
            const format = d.penKind === 'calc' && src && !this.facts().discrete(src) && !/derivative\s*\(/i.test(v.expr)
                ? this.facts().format(src) || undefined : undefined;
            this.updatePens((pens) => [...pens, { ...pen, id: newPenId(pens, d.penKind === 'cond' ? 'k' : 'c'), color: nextColor(pens), format }]);
        }
        // Back to the pen's settings it was opened from; a new pen shows in the Pens tab.
        if (d.back) this.setState({ dialog: d.back });
        else this.setState({ dialog: null, tab: 'pens', panelOpen: true });
    };

    /** Opens a pen's settings (the pen is pointed out on the chart while they are open). */
    private openPenEditor = (id: string) => {
        this.setState({ dialog: { kind: 'pen', id, gen: this.gens.shown }, dialogError: null, pointPen: null });
    };

    /** A pen picked or put back in the Pens tab (Ctrl or Cmd one, Shift a range). */
    private onPick = (id: string, gesture: PickGesture, order: string[]) => {
        this.setState((s) => ({ pick: pickPen(s.pick, id, gesture, order) }));
    };

    /** Select on, or off with every pen put back. */
    private onPicking = (on: boolean) => {
        if (on) this.setState({ picking: true });
        else this.setState({ picking: false, pick: NO_PICK });
    };

    private onPickAll = (all: boolean) => {
        this.setState((s) => ({ pick: all ? { ids: s.chart.pens.map((x) => x.id), anchor: null } : NO_PICK }));
    };

    /** The picked pens' settings together (two at least). */
    private editPicked = () => {
        const ids = keptPick(this.state.pick, this.state.chart.pens.map((x) => x.id)).ids;
        if (ids.length < 2 || this.props.props.readOnly) return;
        this.setState({ dialog: { kind: 'pens', ids, gen: this.gens.shown }, dialogError: null, pointPen: null });
    };

    /** One setting of the multi-edit set on every picked pen it applies to, in one change of the chart. */
    private changePicked<F extends MultiField>(ids: string[], rows: PenRow[], field: F, value: MultiValues[F]) {
        const pens = this.state.chart.pens;
        const next = applyToPicked(pens, rows, ids, field, value);
        if (next !== pens) this.updatePens(() => next);
    }

    /** A pen's own settings from its row in the Pens tab: the pens picked go back. */
    private editFromList = (id: string) => {
        if (this.state.pick.ids.length || this.state.picking) this.setState({ pick: NO_PICK, picking: false });
        this.openPenEditor(id);
    };

    /** The previous or next pen's settings, in the legend's order. */
    private stepPenEditor = (dir: -1 | 1) => {
        const d = this.state.dialog;
        if (d?.kind !== 'pen') return;
        const next = stepPen(this.state.chart.pens.map((x) => x.id), d.id, dir);
        if (next && editorOn(d, this.gens.shown)) this.setState({ dialog: { kind: 'pen', id: next, gen: d.gen } });
    };

    private closeEditor = () => {
        const d = this.state.dialog;
        const back = d && (d.kind === 'calc' || d.kind === 'compare') ? d.back : undefined;
        // (Nothing stays pointed out: the focus going back to the legend or the Pens tab is no pointing.)
        this.setState({ dialog: back ?? null, dialogBusy: false, dialogError: null, pointPen: null });
    };

    // ----- sync group and URL key -----

    /** The page this chart is on: sync groups and URL keys are per page (embedded views included). */
    private pageScope(): object {
        const page = (this.props.store as unknown as { view?: { page?: object } }).view?.page;
        return page ?? NO_PAGE;
    }

    /** The chart's sync group and the Time Range it follows (SyncLink.ts). */
    private sync = new SyncLink({
        props: () => this.props.props,
        pageScope: () => this.pageScope(),
        mounted: () => this.mounted,
        ready: () => this.state.phase === 'ready',
        state: () => this.state,
        update: (fn) => this.setState((s) => fn(s) as Pick<State, keyof SyncState> | null),
        now: () => this.now(),
        maxRange: () => this.maxRange,
        tz: () => this.tz,
        pick: (start, end, live, expr) => this.onRange(start, end, live, expr)
    });

    /**
     * What is brought forward: a pen or comparison pointed at in the legend, else a comparison
     * tapped there (it stays until tapped again: touch has no pointer to take away), if it is
     * still on the chart.
     */
    private emphasis(comparisons: Comparison[]): string | null {
        const s = this.state;
        const e = s.pointPen ?? (s.cmpPinned !== null ? compareEmphasis(s.cmpPinned) : null);
        const cmp = emphasisedCompare(e);
        // (By its index, which a reference period's is past the capsules': MAX_PICKED on.)
        return cmp !== null && !comparisons.some((c) => c.index === cmp) ? null : e;
    }

    /** A comparison pointed at in the legend's head (null: the pointer left it). */
    private pointCompare(index: number | null) {
        const next = index === null ? null : compareEmphasis(index);
        // (Against the state with every update still pending: a pointer-enter's can come later than a click's.)
        this.setState((st) => (st.pointPen === next ? null : { pointPen: next }));
    }

    /** The pointer is at a time on this chart (null: it left): the group's other charts show it too. */
    private onHover = (t: number | null) => {
        if (t !== this.state.hoverT) this.setState({ hoverT: t });
        // (The pointer on the plot points at no pen in the legend any more; a comparison tapped stays.)
        if (t !== null && this.state.pointPen !== null) this.setState({ pointPen: null });
        // (In a view the group is shown the real time there, if any.)
        const plan = this.viewPlan();
        this.sync.hover(plan && t !== null ? plan.scale.toTime(t) : t);
    };

    /** A view's zooms, for Back (chart/viewData.ts), and when the wheel last zoomed it. */
    private zoomBack: ZoomBack = NO_ZOOM_BACK;
    /** The view's axis and scale as last laid out, to move a zoom along when its capsules are laid out anew. */
    private laidOut: { view: string; axis: string; scale: TimeScale } | null = null;
    private wheelAt = 0;

    /** A view's axis zoomed or panned: the part of it shown, within it; a box or wheel zoom is one Back can take back. */
    private setViewWindow(x0: number, x1: number, zoom: 'box' | 'wheel' | null = null) {
        const plan = this.viewPlan();
        if (!plan) return;
        const next = clampWindow(plan.scale, { x0, x1 });
        if (zoom) {
            const now = Date.now();
            const was = this.state.viewWindow;
            this.zoomBack = pushZoom(this.zoomBack, viewAxisKey(plan), was, next, zoom === 'wheel' && now - this.wheelAt < 600);
            // (A notch that changes nothing starts no turn of the wheel: the next one is a zoom of its own.)
            const moved = was?.x0 !== next?.x0 || was?.x1 !== next?.x1;
            if (zoom === 'wheel' && moved) this.wheelAt = now;
            // (A box zoom ends any turn of the wheel: the next notch is a zoom of its own.)
            if (zoom === 'box') this.wheelAt = 0;
        }
        this.setState({ viewWindow: next });
    }

    /** Whether Back has a zoom of the view on screen to go back from. */
    private viewCanBack(plan: ViewPlan): boolean {
        return !!popZoom(this.zoomBack, viewAxisKey(plan));
    }

    // ----- time model handlers -----

    private now = () => Date.now();

    /** The tags of the charts listed for the Save dialog, worked out again only when the list changed. */
    private usedTagsMemo: { charts: ChartSummary[] | null; tags: string[] } | null = null;

    private usedTagsOf(charts: ChartSummary[] | null): string[] {
        if (!this.usedTagsMemo || this.usedTagsMemo.charts !== charts) {
            this.usedTagsMemo = { charts, tags: usedTags(charts ?? []) };
        }
        return this.usedTagsMemo.tags;
    }

    private onRange = (start: number, end: number, live: boolean, expr?: RangeExpr): ChartState => {
        const next = { ...pickRange(this.state.chart, start, end, live, this.now(), this.maxRange), expr };
        this.setChart(next, { keepExpr: true });
        this.sync.clipTo(next, { start, end, live, expr });
        return next;
    };

    /** The clock moved: a live range follows it, a calendar-bound one keeps its start there (in a bound Time Range's zone). */
    private tickChart(c: ChartState, now: number): ChartState {
        return followClock(c, now, this.sync.exprZone(), this.maxRange);
    }
    private onShift = (direction: -1 | 1) => this.setChart(shiftHalf(this.state.chart, direction, this.now()));
    private onZoomOut = () => this.setChart(zoomOut(this.state.chart, this.now(), this.maxRange));
    private onLiveToggle = (live: boolean) => this.setChart(setLive(this.state.chart, live, this.now()));

    private onBack = () => {
        const plan = this.viewPlan();
        if (plan) {
            // (In a view, its own zooms: never the chart's range underneath.)
            const p = popZoom(this.zoomBack, viewAxisKey(plan));
            if (!p) return;
            this.zoomBack = p.back;
            this.setState({ viewWindow: p.window });
            return;
        }
        const p = popHistory(this.state.history);
        if (!p) return;
        // (As it is now, with its expression and zone; within this chart's maximum range, the group
        // gets the range whole.)
        const r = restore(this.state.chart, p.range, this.now(), this.maxRange, this.sync.ownZone());
        this.sync.restored(r.chart, r.full);
        this.setState({ chart: r.chart, history: p.history });
    };

    private cleanNavigation(): boolean {
        return this.props.props.display === 'clean' && this.props.props.cleanNavigation;
    }

    private onReset = () => {
        // (A view zoomed or panned: all of its axis again.)
        if (this.viewPlan() && this.state.viewWindow) {
            this.zoomBack = NO_ZOOM_BACK;
            this.setState({ viewWindow: null });
            return;
        }
        const clean = this.cleanNavigation();
        const home = (clean ? this.state.history.origin : null) ?? this.state.history.home ?? this.state.saved?.state ?? null;
        const chart = this.state.chart;
        if (home) {
            const r = restore(chart, home, this.now(), this.maxRange, this.sync.ownZone());
            this.sync.restored(r.chart, r.full);
            this.setState({ chart: { ...r.chart, axes: clean ? chart.axes : {} }, history: emptyHistory(this.state.history.home) });
            return;
        }
        const next = goToNow(chart, this.now());
        this.sync.clipTo(next, null);
        this.setState({ chart: { ...next, axes: {} }, history: emptyHistory(this.state.history.home) });
    };

    private onBoxZoom = (a: number, b: number) => {
        if (this.viewPlan()) {
            this.setViewWindow(Math.min(a, b), Math.max(a, b), 'box');
            return;
        }
        this.setChart(setRange(this.state.chart, a, b, this.now(), this.maxRange));
    };

    private onPan = (deltaMs: number, done: boolean) => {
        if (this.viewPlan()) {
            // (A view pans along its own axis, within it.)
            if (deltaMs !== 0) {
                const c = this.shownChart();
                this.setViewWindow(c.start + deltaMs, c.end + deltaMs);
            }
            return;
        }
        if (done && deltaMs !== 0 && !this.panStart) {
            this.setChart(pan(this.state.chart, deltaMs, this.now()), { rememberOrigin: this.cleanNavigation() });
            return;
        }
        if (!this.panStart) this.panStart = this.state.chart;
        if (deltaMs !== 0) {
            const cur = this.state.chart;
            const next = pan(cur, deltaMs, this.now());
            // Moved by hand: no longer "Last 8 hours" (as setChart has it), so not shared or written
            // back to a Time Range as that either.
            const moved = next.start !== cur.start || next.end !== cur.end || next.live !== cur.live;
            if (moved) this.setState({ chart: next.expr ? { ...next, expr: undefined } : next });
        }
        if (done) {
            const before = this.panStart;
            this.panStart = null;
            if (before && (before.start !== this.state.chart.start || before.live !== this.state.chart.live)) {
                const was = this.sync.fullOf(before);
                const rememberOrigin = this.cleanNavigation();
                this.setState((s) => ({ history: pushHistory(s.history, was, rememberOrigin) }));
            }
        }
    };

    private lockHintAt = 0;

    private onWheelZoom = (factor: number, anchor: number) => {
        if (this.viewPlan()) {
            // (The anchor is the pointer's share of the plot's width, 0 to 1.)
            const v = this.shownChart();
            const at = v.start + anchor * (v.end - v.start);
            this.setViewWindow(at - (at - v.start) * factor, at + (v.end - at) * factor, 'wheel');
            return;
        }
        const c = this.state.chart;
        if (c.spanLock) {
            // Locked: the wheel keeps the span, and says why it does nothing.
            if (Date.now() - this.lockHintAt > 4000) {
                this.lockHintAt = Date.now();
                this.toast('The span is locked: unlock it in the time picker to zoom. Shift-scroll moves the range.');
            }
            return;
        }
        const z = zoom(c, factor, anchor, this.now(), this.maxRange);
        // Whole seconds, or whole minutes on a range of hours: readable edges after a zoom.
        const step = z.end - z.start > 6 * HOUR ? 60_000 : 1000;
        this.setChart(z.live ? z : { ...z, start: Math.round(z.start / step) * step, end: Math.round(z.end / step) * step },
            { rememberOrigin: this.cleanNavigation() });
    };

    private axisScale(key: string): { min: number; max: number } | null {
        const a = this.optionCache.layout?.axes.find((x) => x.key === key);
        return a ? { min: a.min, max: a.max } : null;
    }

    private onAxisDrag = (key: string, total: number, height: number, at: number, move: boolean, done: boolean) => {
        const from = this.dragAxisStart[key] ?? this.axisScale(key);
        if (!from) return;
        this.dragAxisStart[key] = from;
        // Up stretches the scale around the point pressed, down compresses it; Shift moves it.
        const next = move ? dragAxis(from, total, height) : zoomAxis(from, Math.exp((total / Math.max(1, height)) * 2), at);
        if (total) this.setAxisScale(key, next);
        if (done) delete this.dragAxisStart[key];
    };

    private onAxisZoom = (key: string, factor: number, at: number) => {
        const cur = this.axisScale(key);
        if (cur) this.setAxisScale(key, zoomAxis(cur, factor, at));
    };

    private onAxisReset = (key: string) => this.setAxisScale(key, null);

    /** The axis a pen is drawn on as the pen editor shows it, if it is on one. */
    private penAxis(id: string): PenEditorProps['axis'] {
        // (None for a hidden pen: its unit's axis holds it, but it is drawn on none.)
        if (!this.state.chart.pens.find((p) => p.id === id)?.visible) return undefined;
        const a = this.optionCache.layout?.axes.find((x) => x.penIds.includes(id));
        if (!a) return undefined;
        const pens = this.state.chart.pens.filter((p) => a.penIds.includes(p.id) && p.visible).length;
        return { min: a.min, max: a.max, manual: a.manual, unit: a.unit, pens: Math.max(1, pens) };
    }

    /** One axis's manual scale set or taken away, that axis's only (withAxisScale). */
    private setAxisScale(key: string, scale: AxisScale | null) {
        const c = this.state.chart;
        this.setState({ chart: { ...c, axes: withAxisScale(c.axes, this.optionCache.layout?.axes ?? [], key, scale) } });
    }

    private onClickTime = (at: number, add: boolean, rect = -1) => {
        // (In a view, the real time there: in a cut, the start of the period after it.)
        const plan = this.viewPlan();
        const real = plan ? timeNear(plan.scale, at, 1) : at;
        if (real === null) return;
        const t = Math.round(real);
        if (this.state.noteMode) {
            // The note goes on a tag pen of the plot (or lane) clicked in, when it has one.
            const layout = this.optionCache.layout;
            const plots = layout?.plots ?? 0;
            const ids = !layout || rect < 0 ? [] : rect < plots
                ? layout.axes.filter((a) => a.plot === rect).flatMap((a) => a.penIds) : [layout.lanes[rect - plots]];
            const penId = this.canNote() ? this.notePens().find((np) => ids.includes(np.id))?.id : undefined;
            // (A new note at the second clicked: the dialog shows a time off a whole second to the millisecond.)
            this.setState({ noteMode: false });
            this.noteDialogs.openNew(Math.floor(t / 1000) * 1000, penId);
            return;
        }
        const c = this.state.chart;
        const traces = add || this.state.multiPin ? [...c.traces, t].slice(-10) : [t];
        this.setState({ chart: { ...c, traces }, phoneShows: 'trace' });
    };

    /** A range brush drawn: its edges on whole steps of the axis (snapBrush), the newest last. */
    private onBrush = (a: number, b: number) => {
        const c = this.state.chart;
        const g = this.optionCache.geometry;
        const plan = this.viewPlan();
        if (plan) {
            // (In a view, kept in real time: an edge in a cut moves to the period on the brush's side.)
            const real = brushTimes(plan.scale, a, b);
            if (!real) return;
            const brushes = withBrush(c.brushes, real);
            this.setState({ chart: { ...c, brushes }, phoneShows: 'brush', brushPin: brushes.length - 1 });
            return;
        }
        const perPx = g ? (c.end - c.start) / Math.max(1, g.plotWidth) : 0;
        const brushes = withBrush(c.brushes, snapBrush(a, b, perPx, { start: c.start, end: c.live ? Math.max(c.end, Date.now()) : c.end }));
        this.setState({ chart: { ...c, brushes }, phoneShows: 'brush', brushPin: brushes.length - 1 });
    };

    private onRemoveBrush = (index: number) => {
        const c = this.state.chart;
        const brushes = (c.brushes ?? []).filter((_, i) => i !== index);
        const { brushes: _gone, ...rest } = c;
        void _gone;
        this.setState((st) => ({ chart: brushes.length ? { ...c, brushes } : rest,
            brushPin: st.brushPin !== undefined && st.brushPin >= index ? Math.max(0, st.brushPin - 1) : st.brushPin }));
    };

    private onClearBrushes = () => {
        const { brushes, ...rest } = this.state.chart;
        void brushes;
        this.setState({ chart: rest, brushPin: undefined });
    };

    /** The brush table's columns picked (empty: back to the view's). */
    private onBrushColumns = (keys: StatKey[]) => {
        const { brushColumns, ...rest } = this.state.chart;
        void brushColumns;
        this.setState({ chart: keys.length ? { ...rest, brushColumns: keys } : rest });
    };

    /**
     * Where the brush table's height is kept for this chart, in this browser: by its saved chart,
     * else by the view and the component's place in it (an unsaved chart there). Not in the
     * address: a link opens the table at the recipient's height.
     */
    private brushHeightKey(savedId: string | null | undefined = this.state.saved?.id): string {
        if (savedId) return `pcu.brushTable:chart:${savedId}`;
        const store = this.props.store as { view?: { resourcePath?: string; mountPath?: string }; addressPath?: number[] } | undefined;
        const place = `${store?.view?.resourcePath ?? ''}|${store?.view?.mountPath ?? ''}|${(store?.addressPath ?? []).join('.')}`;
        return `pcu.brushTable:view:${place}|${this.props.props.urlKey}`;
    }

    /** The heights read from storage, by key (read once: render runs on every hover frame). */
    private brushHeights = new Map<string, number | null>();

    private brushTableHeight(): number | null {
        return this.state.brushDrag ?? this.brushTableHeightAt(this.brushHeightKey());
    }

    private brushTableHeightAt(key: string): number | null {
        if (!this.brushHeights.has(key)) {
            let h: number | null = null;
            try {
                const v = Number(window.localStorage.getItem(key));
                h = Number.isFinite(v) && v > 0 ? v : null;
            } catch {
                // (No storage, a private window: the table's own height.)
            }
            this.brushHeights.set(key, h);
        }
        return this.brushHeights.get(key) ?? null;
    }

    private storeBrushHeight(key: string, height: number | null) {
        this.brushHeights.set(key, height);
        try {
            if (height === null) window.localStorage.removeItem(key);
            else window.localStorage.setItem(key, String(height));
        } catch {
            // (No storage: the height holds while the page is open.)
        }
    }

    /**
     * The brush table's border dragged: `done` false while it moves (null: the drag was cancelled,
     * nothing kept); true once it ends, kept for the chart (null: the table's own height again).
     */
    private onBrushHeight = (height: number | null, done: boolean) => {
        if (!done) {
            this.setState({ brushDrag: height ?? undefined });
            return;
        }
        this.storeBrushHeight(this.brushHeightKey(), height);
        this.setState({ brushDrag: undefined });
    };

    /** Zooms to a brush with a tenth of its length on each side, so its edges show (and its data is read). */
    private onShowBrush = (index: number) => {
        // (In a view, the brush as it is laid on the view's axis.)
        const plan = this.viewPlan();
        const b = this.shownChart(plan).brushes?.[index];
        // (One the view does not show has no place on its axis to zoom to.)
        if (!b || b.end <= b.start || (plan && b.end <= plan.scale.min)) return;
        const m = Math.max(1000, (b.end - b.start) / 10);
        this.onBoxZoom(b.start - m, b.end + m);
    };

    /**
     * The brush table's groups: the visible pens in the legend's order and words, from the data the
     * chart holds (penRows says which are aggregated and how), with their comparisons.
     */
    /**
     * Whether a pen's rows and readings wait for the history read on its way: not a bound pen, nor one shown as bars
     * per period, which that read does not bring (their own read says what came of it).
     */
    private waitsForRead(p: PenState | undefined): boolean {
        return !!p && p.kind !== 'bound' && this.facts().barsKey(p) === null;
    }

    private brushGroups(pens: RenderPen[], rows: PenRow[]) {
        const plan = this.viewPlan();
        const chart = this.shownChart(plan);
        // (To the second: a brush reaching beyond now is worked out again once a second, not on every
        // hover frame. A view's x is no clock time: its lines end where their values are known.)
        const now = plan ? plan.scale.max : Math.floor(Date.now() / 1000) * 1000;
        // (While a read of the range on screen is on its way past what was loaded, the pens whose answer came in it
        // give their rows over what it covers so far; the others say they load, as their readings do, also before
        // any answer came, and over a part of the range that read asks the data held does not reach (a zoom into it reads nothing new). Not once the gateway
        // refused that read and none of it was made again since: none is made again for it by itself.)
        const reading = !plan && this.pendingRead() && !this.loader.refusedShown();
        const arrived = reading ? this.loader.arrivedEnds() : undefined;
        const cover = reading ? this.loader.arrivedCover() : undefined;
        const facts = new Map(this.state.chart.pens.map((p) => [p.id, p]));
        const list: BrushPen[] = pens.filter((x) => x.visible).map((x) => {
            const row = rows.find((r) => r.pen.id === x.id);
            return { id: x.id, name: row?.name ?? x.name, color: x.color, unit: x.unit, format: x.format, states: x.states, discrete: x.discrete,
                line: x.line, data: x.data, bars: !!x.data?.ends,
                loading: !!x.preview || (reading && this.waitsForRead(facts.get(x.id)) && !arrived?.has(x.id)), calculated: !!row?.calculated,
                apart: !this.waitsForRead(facts.get(x.id)) && !row?.calculated,
                fromAggregated: !!row?.calculated && !!row?.aggregated, error: row?.error, limits: x.limits?.levels, followsPens: !!x.limits?.fromPens,
                compare: (x.compare ?? []).map((c) => ({ label: c.label, color: curveColor(x.color, c), data: c.data, shift: c.shift })) };
        });
        // (A view: a brush is said in real times and the time in capsules it holds; the data drawn covers its axis.)
        const real = plan ? (b: { start: number; end: number }, index: number) => viewBrushReal(plan, b, this.state.chart.brushes?.[index]) : undefined;
        const held = plan ? { start: plan.scale.min, end: plan.scale.max } : heldSpan(cover ?? this.state.loaded, chart, now);
        return brushGroups({ brushes: chart.brushes ?? [], columns: shownColumns(chart.brushColumns, this.props.props.brushColumns), pens: list, held, now,
            ...(!plan && cover ? { partial: { readAt: cover.readAt }, apartHeld: heldSpan(this.state.loaded, chart, now) } : {}),
            ...(reading ? { asked: this.loader.askedRange() } : {}),
            tz: this.tz, ref: plan ? this.state.chart.end : chart.start, real, ...(plan ? { cuts: plan.scale.cuts } : {}) });
    }

    private canNote(): boolean {
        return !!this.state.user.canNote && !this.props.props.readOnly;
    }

    private noteHint(): string {
        if (this.props.props.readOnly) return 'Notes are read only here';
        if (!this.state.user.authenticated) return 'Sign in to store notes';
        return 'You may not store notes';
    }

    private onPlots = (layout: PlotLayout) => {
        const { onePlot, ...c } = this.state.chart;
        void onePlot;
        if (layout === 'single') {
            // (Picked by hand: kept with more than three units, see arrange.)
            this.setState({ chart: { ...c, stacked: false, onePlot: true } });
            return;
        }
        this.setState({ chart: { ...c, stacked: true, plotMode: layout === 'unit' ? undefined : layout } });
    };

    /**
     * A pen just added brought a fourth unit, and the chart went from one plot to a plot per unit
     * by itself: it says so, with Undo (one plot, kept).
     */
    private announceAutoStack() {
        const now = this.optionCache.autoStacked;
        const before = this.lastAutoStacked;
        this.lastAutoStacked = now;
        if (now !== 'many' || before === 'many' || Date.now() - this.penAddedAt > 10_000) return;
        this.penAddedAt = 0;
        this.toast('More than three units: shown a plot per unit.', { label: 'Undo', run: () => this.onPlots('single') });
    }

    /** Puts a pen in a plot of its own choosing: the chart's plots become "as set per pen" (see placePen). */
    private onPenPlot = (id: string, plot: number) => {
        const c = this.state.chart;
        const placed = placePen(c.pens, this.optionCache.layout ?? null, id, plot, c.axes, c.stacked ? c.plotMode ?? 'unit' : undefined);
        if ('refusal' in placed) {
            this.toast(placed.refusal);
            return;
        }
        this.setState({ chart: { ...c, pens: placed.pens, axes: placed.axes, stacked: true, plotMode: 'custom', onePlot: undefined } });
    };

    /** Turns Chain View or Capsule Time of a condition on, or off when it is the one on. */
    private onView = (mode: 'chain' | 'capsule' | null, cond?: string) => {
        const c = this.state.chart;
        const same = c.view && c.view.mode === mode && c.view.cond === cond;
        // (Of the same condition, its pick and reference periods go with it: a switch to Chain View and back keeps them.)
        const kept = c.view?.cond === cond ? c.view : undefined;
        const view = !mode || !cond || same ? undefined
            : { mode, cond, pick: kept?.pick ?? DEFAULT_PICK, ...(kept?.refs ? { refs: kept.refs } : {}) };
        this.setState({ chart: { ...c, view }, viewWindow: null });
    };

    /** The conditions the View menu and the chart settings offer a view of: those with a period starting in the range, and the one on. */
    private viewConditions(chart: ChartState): Array<{ id: string; name: string }> {
        const data = this.penData();
        return chart.pens.filter((x) => x.kind === 'cond' && (chart.view?.cond === x.id || viewable(data[x.id]?.capsules ?? []).length > 0))
            .map((x) => ({ id: x.id, name: fullLabel(this.labelOf(x.id)) }));
    }

    /** Capsule Time: a colour chosen for one capsule, or (null) its default again. */
    private onCapsuleColor = (start: number, color: string | null) => {
        const c = this.state.chart;
        const plan = this.viewPlan();
        const cap = plan?.caps.find((x) => x.start === start);
        if (!plan || !cap) return;
        this.setState({ chart: { ...c, capsuleColors: withCapsuleColor(c.capsuleColors, plan.among, cap, color, plan.caps) } });
    };

    private onRemoveTrace = (t: number) => {
        // (In a view, the trace drawn at x.)
        const plan = this.viewPlan();
        this.setState({ chart: { ...this.state.chart, traces: this.state.chart.traces.filter((x) => (plan ? plan.scale.toX(x) : x) !== t) } });
    };

    // ----- saved charts -----

    /** Saved charts and stars: their requests and the order of their answers, written into this state. */
    private savedCharts: SavedCharts = new SavedCharts({
        request: (op, payload) => this.request(op, payload),
        // (A chart opened in the Designer is no one's use of it.)
        countsOpens: () => !this.isDesigner(),
        visible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
        state: () => this.state,
        update: (fn) => this.setState((s) => fn(s) as Pick<State, keyof SavedState> | null),
        generation: () => this.gens.asked,
        mounted: () => this.mounted,
        configName: () => this.state.config?.name ?? this.props.props.configuration,
        chartState: (raw, now) => this.atNow(normalizeState(raw, now), now),
        toast: (text) => this.toast(text),
        lost: (id, status, reload) => this.savedDialogs.lost(id, status, reload),
        storage: () => {
            try {
                return window.sessionStorage;
            } catch {
                return null;
            }
        }
    });

    private onWindowFocus = () => this.savedCharts.focused();

    /** What Save and the dialogs about saved charts do on screen, each dialog kept to the chart it was opened on. */
    private savedDialogs: SavedChartDialogs = new SavedChartDialogs({
        state: () => this.state,
        update: (patch) => this.setState(patch as Pick<State, keyof DialogState>),
        generation: () => this.gens.shown,
        askedGeneration: () => this.gens.asked,
        configGeneration: () => this.configLink.generation,
        mounted: () => this.mounted,
        savedCharts: this.savedCharts,
        adapted: (state) => this.adapted(state, 'saved'),
        suggestedTitle: () => this.suggestedTitle(),
        navigate: (id, push) => this.address.navigate(id, push),
        scheduleUrl: () => this.address.scheduleUrl(),
        toast: (text, action) => this.toast(text, action),
        fire: (event, payload) => this.props.componentEvents.fireComponentEvent(event, payload),
        focusIntent: (id) => this.focusIntent(id),
        listsCharts: () => this.listsCharts(),
        readOnly: () => !!this.props.props.readOnly
    });

    /**
     * Whether the chart reads the saved charts' list (and sends star clicks again after a reload):
     * not in a clean display, which shows no list and no stars. A tile still opens its own saved
     * chart, and checks it is still there when the window comes back.
     */
    private listsCharts(): boolean {
        return !!this.state.config?.savesCharts && this.props.props.display !== 'clean';
    }

    /**
     * A saved chart as kept: whole (no limit cuts it), its range kept relative to now worked out
     * again and a live one ending now. What opens of it is cut to the limits then (adapted).
     */
    private atNow(s: ChartState, now: number): ChartState {
        return adaptChart(s, { maxPens: Infinity, maxRange: Infinity, tz: this.tz }, now).state;
    }

    /** The chart generation of a saved chart being opened (its answer on its way), else null. */
    private opening: number | null = null;

    private async openChart(id: string, push: boolean, override: ChartState | null = null): Promise<void> {
        const now = Date.now();
        // (Asked for: the chart on screen stays, with its editors, until the answer comes.)
        const gen = this.gens.ask();
        this.opening = gen;
        const r = await this.savedCharts.open(id);
        if (this.opening === gen) this.opening = null;
        if (!r) return;
        this.shownChanged();
        if (!('chart' in r)) {
            // Nothing of a chart the user may not read stays on screen, not even a state carried
            // in the link next to its id. Only an answer that says why (no access, removed, not
            // found) takes that state out of the address: one that did not come (busy, timed out,
            // not connected) leaves the link as it is, to open again.
            const chart = this.initialChart(now);
            const why = openRefused(r, this.state.user.authenticated, chart.pens.length ? 'new' : 'empty');
            this.address.refused(chart, why.clearLink);
            this.setState({ notice: { kind: 'error', text: why.text }, saved: null, chart, history: emptyHistory(chart), data: {}, compare: {}, compareBars: {}, loaded: null, loads: {},
                alarms: [] });
            this.afterChartChange(chart, false);
            return;
        }
        const saved = r.chart;
        // (A link's state, or the saved chart's, cut to what the configuration allows now.)
        const cut = this.adapted(override ?? saved.state, override ? 'link' : 'saved');
        const chart = cut.chart;
        const notice: Notice | null = r.damaged
            ? { kind: 'error', text: 'The saved state of this chart could not be read, so it opens empty.' } : cut.notice;
        this.setState({ saved, chart, history: emptyHistory(saved.state), notice, data: {}, compare: {}, compareBars: {}, loaded: null, loads: {},
            alarms: [] });
        this.address.navigate(saved.id, push);
        this.afterChartChange(chart);
    }

    private afterChartChange(chart: ChartState, url = true) {
        // (Pens picked on the chart before are not this chart's.)
        if (this.state.pick.ids.length || this.state.picking) this.setState({ pick: NO_PICK, picking: false });
        // Series still streaming for the chart that was on screen are dropped from here on.
        this.loader.reset();
        this.bars.reset();
        this.applyCompareTo(chart);
        this.refreshTagInfo(chart);
        this.scheduleQuery(true);
        this.scheduleBars(true);
        this.syncLive();
        this.syncTicker();
        if (url) this.address.scheduleUrl();
        this.output.schedule();
    }

    /** A new chart; with `nav` false the address is left as it is (browser Back restored it). */
    private newChart(push: boolean, nav = true) {
        this.newGeneration();
        this.address.fromLink = false;
        const chart = this.initialChart(Date.now());
        this.setState({ saved: null, chart, history: emptyHistory(chart), notice: null, data: {}, compare: {}, compareBars: {}, loaded: null, loads: {},
            alarms: [], alarmError: null, alarmsTruncated: false });
        if (nav) this.address.navigate(null, push);
        else this.address.routeId = null;
        this.afterChartChange(chart, nav);
    }

    /**
     * The saved chart whose Share button takes the keyboard focus once it has drawn (focusIntent):
     * read from the session once (undefined until then), null when there is none.
     */
    private pendingFocus: string | null | undefined = undefined;

    /**
     * Where the keyboard focus goes once a saved chart has drawn: Share (Save is gone then). Kept in
     * the session too, for when saving a new chart opens its page and the component starts again.
     */
    private focusIntent(chartId: string) {
        this.pendingFocus = chartId;
        try { window.sessionStorage.setItem('pcu-focus-share', chartId); } catch { /* private mode */ }
    }

    private applyFocusIntent() {
        if (this.pendingFocus === undefined) {
            // (Once, from the session: a component started again by the page a new chart opens.)
            try { this.pendingFocus = window.sessionStorage.getItem('pcu-focus-share'); } catch { this.pendingFocus = null; }
        }
        const id = this.pendingFocus;
        if (!id || this.state.saved?.id !== id) return;
        const root = this.wrapEl?.closest('.pcu');
        // Share; on a phone, where Share is first in the chart menu, that menu's button.
        const el = ['pcu-share', 'pcu-chart-menu'].map((id) => root?.querySelector<HTMLButtonElement>(`button[data-testid="${id}"]`))
            .find((b) => b && !b.disabled && b.offsetParent !== null);
        if (!el) return;
        this.pendingFocus = null;
        try { window.sessionStorage.removeItem('pcu-focus-share'); } catch { /* private mode */ }
        // (Unless the user has already moved on to a field of their own.)
        const a = document.activeElement;
        if (!a || a === document.body || (root!.contains(a) && a.tagName === 'BUTTON')) el.focus();
    }

    private wrapEl: HTMLElement | null = null;
    private setWrap = (el: HTMLElement | null) => { this.wrapEl = el; };

    // ----- export -----

    private onExport = async (kind: 'csv' | 'xlsx') => {
        const chart = this.state.chart;
        const title = this.state.saved?.title ?? '';
        const now = Date.now();
        // (The one range the file and the bindings are read for.)
        const range = this.output.capture(chart.live ? now : Math.min(chart.end, now));
        const visible = chart.pens.filter((p) => p.visible);
        if (!visible.length) {
            this.toast('Add pens before exporting.');
            return;
        }
        // (The one dependency set the export reads, waits and calculates for; not the pens limits follow, which
        // the file does not hold.)
        const needed = penDependencies(chart.pens, this.alsoRead(chart), { limits: false });
        const tags = chart.pens.filter((p) => p.kind === 'tag' && needed.has(p.id)).map((p) => ({ id: p.id, path: p.path! }));
        // (The chart's facts as the export starts: its columns are named and its calculations made
        // over these, whatever chart is opened meanwhile.)
        const facts = this.facts();
        this.setState({ exporting: 'Exporting…' });
        try {
            const msg = await exportChart({
                kind,
                pens: chart.pens,
                visible,
                needed,
                tags,
                // (Columns named by the tag's whole path, or the name set on the chart.)
                column: (p) => ({ name: p.kind === 'tag' && !p.name && p.path ? p.path : this.labelOf(p.id).text, unit: facts.unit(p),
                    source: this.penSource(p) }),
                // (Over the range in the file, as the chart works them out: a condition held to its end
                // or now, a constant across it.)
                calculate: (pens, inputs, opts) => evaluateCalcs(pens, inputs, facts, { from: chart.start,
                    span: { start: chart.start, end: chart.live ? now : Math.min(chart.end, now) }, ...heldTo(chart, now), ...opts }),
                range,
                info: { title, timeZone: this.tz, exportedAt: now,
                    exportedBy: this.state.user.displayName || this.state.user.userName },
                maxPoints: this.state.config?.maxExportPoints ?? null,
                request: (op, payload) => this.request(op, payload)
            }, {
                output: this.output,
                bound: () => this.boundPens(),
                mounted: () => this.mounted,
                onSwitch: (stop) => {
                    this.exportStops.add(stop);
                    return () => this.exportStops.delete(stop);
                },
                waiting: () => this.setState({ exporting: 'Waiting for bound pen data…' }),
                sleep: (ms) => new Promise((r) => window.setTimeout(r, ms)),
                progress: (text) => this.mounted && this.setState({ exporting: text }),
                save: download
            });
            if (msg !== null && this.mounted) {
                this.setState({ exporting: null });
                this.toast(`Exported ${msg}`);
            }
        } catch (e) {
            if (this.mounted && (e instanceof NothingStored || e instanceof ExportCancelled)) {
                this.setState({ exporting: null });
                this.toast(e.message);
            } else if (this.mounted) {
                this.setState({ exporting: null, notice: { kind: 'error', text: e instanceof ExportTooLarge
                    ? `Export too large. ${e.message}` : `Export failed: ${errorText(e)}` } });
            }
        }
    };

    // ----- rendering -----

    /** Whether a read's provisional slices are drawn for the pen: a visible tag pen's line (no step lane, bars per period or view). */
    private drawsPreview(p: PenState, plan: ViewPlan | null): boolean {
        return !plan && p.visible && p.kind === 'tag' && !this.facts().discrete(p) && !this.facts().barsKey(p);
    }

    /** The provisional slices drawn for the pen, by one rule for the chart, the Pens tab and the brush (drawsPreview). */
    private previewOf(p: PenState, plan: ViewPlan | null): PenData | undefined {
        return this.drawsPreview(p, plan) ? this.settled().previews[p.id] : undefined;
    }

    private renderPens(data: Record<string, PenResult>, plan: ViewPlan | null): RenderPen[] {
        const chart = this.state.chart;
        const preview = (p: PenState) => this.previewOf(p, plan);
        return chart.pens.map((p) => ({
            id: p.id,
            name: fullLabel(this.labelOf(p.id)),
            unit: this.facts().shownUnit(p),
            format: this.facts().format(p) || undefined,
            color: p.color,
            dash: penDash(chart.pens, p),
            ...(p.width !== undefined ? { width: p.width } : {}),
            visible: p.visible,
            discrete: this.facts().discrete(p),
            line: p.line,
            style: this.facts().style(p),
            data: data[p.id]?.data,
            ...(preview(p) ? { preview: preview(p) } : {}),
            compare: this.compareData()[p.id],
            states: this.facts().states(p),
            stateColors: this.facts().stateColors(p),
            limits: this.penLimits(p) ?? undefined,
            ...(p.kind === 'cond' ? { condition: { capsules: data[p.id]?.capsules ?? NO_CAPSULES } } : {})
        }));
    }

    /** Each pen's data as a view draws it, kept while what it is made from is the same (sameRenderPens compares data by identity). */
    private viewPenCache = new Map<string, { key: unknown[]; pen: Pick<RenderPen, 'data' | 'compare' | 'condition'> }>();

    /** The pens as drawn: on time, or laid on a view's axis (chart/viewData.ts). */
    private drawnPens(data: Record<string, PenResult>, plan: ViewPlan | null): RenderPen[] {
        return this.withLimitPens(this.penOnView(data, plan));
    }

    /** A pen's values as a level's steps, made once per data and the time they are known to (sameRenderPens compares them by identity). */
    private limitSteps = new WeakMap<PenData, { to: number | undefined; steps: LimitSteps }>();

    /**
     * The levels that follow a pen laid on the pens' limits, from that pen as drawn (on time, or laid on
     * a view's axis as the pen itself is): a numeric pen of the chart, shown or hidden. None from a pen whose
     * answer of the read on its way has not come (its data is of the range before, as its readings say
     * loading): no value is judged against an earlier setpoint.
     */
    private withLimitPens(pens: RenderPen[]): RenderPen[] {
        if (!pens.some((p) => p.limits?.fromPens)) return pens;
        const byId = new Map(pens.map((p) => [p.id, p]));
        const real = new Map(this.state.chart.pens.map((x) => [x.id, x]));
        const pending = this.pendingRead();
        const arrived = pending ? this.loader.arrivedEnds() : undefined;
        // (Off a live chart and a view's axis, a pen but a bound one is known up to when it was read, as its readings say: a
        // level that follows it ends there too, so nothing later is judged against it.)
        const timed = !this.state.chart.live && !this.viewPlan();
        const asOf = this.state.loaded?.asOf;
        const of = (id: string): LevelPen | undefined => {
            const q = byId.get(id);
            if (!q?.data || q.discrete || q.condition || q.data.ends || q.preview) return undefined;
            if (pending && this.waitsForRead(real.get(id)) && !arrived?.has(id)) return undefined;
            // (A bound pen reads on past it, planned values too, as its readings do.)
            const to = timed && real.get(id)?.kind !== 'bound' ? readTo(q.data, asOf) : undefined;
            let kept = this.limitSteps.get(q.data);
            if (!kept || kept.to !== to) {
                kept = { to, steps: stepsOf(q.data, to) };
                this.limitSteps.set(q.data, kept);
            }
            return { name: q.name, steps: kept.steps, rough: q.data.mode === 'agg' || !!q.data.reduced };
        };
        // (A pen of another unit gives no level: limits.unitsAgree.)
        return pens.map((p) => (p.limits?.fromPens
            ? { ...p, limits: withPenLevels(p.limits, (id) => (unitsAgree(p.unit, byId.get(id)?.unit) ? of(id) : undefined)) } : p));
    }

    private penOnView(data: Record<string, PenResult>, plan: ViewPlan | null): RenderPen[] {
        const pens = this.renderPens(data, plan);
        if (!plan) {
            this.viewPenCache.clear();
            return pens;
        }
        const real = new Map(this.state.chart.pens.map((x) => [x.id, x]));
        const periodBars = (id: string) => { const x = real.get(id); return !!x && this.facts().barsKey(x) !== null; };
        return pens.map((p) => {
            const key = [p.data, p.compare, p.condition, p.style, plan, data[p.id], periodBars(p.id)];
            const kept = this.viewPenCache.get(p.id);
            if (kept && key.every((k, i) => k === kept.key[i])) return { ...p, ...kept.pen };
            const [drawn] = viewPens([p], plan, data, periodBars);
            const pen = { data: drawn.data, compare: drawn.compare, condition: drawn.condition };
            this.viewPenCache.set(p.id, { key, pen });
            return { ...p, ...pen };
        });
    }

    /** Option, axis layout and geometry (chart/chartModel.ts), made again only when what they show changed. */
    private chartModel(pens: RenderPen[], data: Record<string, PenResult>, plan: ViewPlan | null = null) {
        const chart = this.shownChart(plan);
        const drawn = this.shownNotes().drawn;
        // (The pens as drawn are part of the key, by content: their limits, read again from a tag, and
        // their data, bars per period too, change without any other input changing.)
        const key = [chart, data, this.compareData(), this.state.size.w, this.state.size.h, this.state.alarms, drawn,
            this.state.tagInfo, this.props.props.boundPens, this.tz, this.state.loaded, this.props.props.display, this.inkFollower.ink, plan];
        if (key.every((k, i) => k === this.optionCache.key[i]) && sameRenderPens(pens, this.optionCache.pens)) {
            return this.optionCache;
        }
        // (A view: its notes and alarms laid on its axis, its own ticks and cuts.)
        const notes = plan ? viewNotes(drawn, plan.scale) : drawn;
        const alarms = plan ? viewAlarms(this.state.alarms, plan.scale, Date.now()) : this.state.alarms;
        const width = Math.max(40, this.plotWidth());
        const scale = plan ? { ticks: scaleTicks(plan.scale, chart.start, chart.end, width, this.tz, Date.now()), cuts: plan.scale.cuts } : undefined;
        const model = chartModel({
            chart, pens, width: this.state.size.w, height: this.state.size.h, tile: this.props.props.display === 'clean', notes,
            alarms, readAt: this.state.loaded?.asOf, tz: this.tz, now: Date.now(), label: (id) => this.labelOf(id),
            measure: this.measureLane, ink: this.inkFollower.ink, ...(scale ? { scale } : {})
        });
        this.optionCache = { key, pens, ...model };
        return this.optionCache;
    }

    /**
     * The colours the canvas is drawn with: the component's `--pcu-*` properties as its theme, style,
     * style classes and the page's stylesheets set them (chart/ink.ts); drawn again only when one changed.
     */
    private inkFollower = new InkFollower(() => this.area?.closest('.pcu') as HTMLElement | null, () => {
        if (this.mounted) this.forceUpdate();
    });

    /** A step lane header's text widths: its key and its label (bold), 10 px. */
    private measureLane = { text: textMeasurer('10px sans-serif'), bold: textMeasurer('600 10px sans-serif') };

    /** The Pens tab's rows (chart/penRows.ts). */
    private penRows(data: Record<string, PenResult>, layout: AxisLayout | null): PenRow[] {
        const chart = this.state.chart;
        const plan = this.viewPlan();
        const previews = Object.fromEntries(chart.pens.filter((p) => this.previewOf(p, plan)).map((p) => [p.id, true]));
        return penRows({ chart, data, previews, layout, tz: this.tz, now: Date.now(), facts: this.facts(),
            name: (pen) => fullLabel(this.labelOf(pen.id)), source: (pen) => this.penSource(pen), calcInputs: (pen) => this.calcInputs(pen) });
    }

    /** Flags for the notes on screen, at the top of the plot of each note's pen (chart/flags.ts). */
    private noteFlags(g: Geometry | null, layout: AxisLayout | null): NoteFlag[] {
        if (!g || !layout) return [];
        const plan = this.viewPlan();
        const c = this.shownChart(plan);
        const drawn = this.shownNotes().drawn;
        const real = plan ? new Map(drawn.map((n) => [n.id, n])) : null;
        return noteFlags({ notes: plan ? viewNotes(drawn, plan.scale) : drawn, chart: c, geometry: g, layout, tz: this.tz,
            ...(real ? { real: (id: string) => real.get(id) } : {}),
            label: (pen) => this.shortLabel(pen), editable: (id) => this.canNote() && this.changeableNote(id) !== undefined,
            source: (id) => this.noteSource(id) });
    }

    /** The historian notes shown, by their keys (kept while the notes shown are the same). */
    private keyedNotes: { notes: HistorianNote[]; byKey: Map<string, HistorianNote> } | null = null;

    /** The historian note shown by this key. */
    private shownNote(id: string): HistorianNote | undefined {
        const notes = this.shownNotes().historian;
        if (this.keyedNotes?.notes !== notes) this.keyedNotes = { notes, byKey: notesByKey(notes) };
        return this.keyedNotes.byKey.get(id);
    }

    /** The historian note shown by this key, if it can be changed here (noteFixed). */
    private changeableNote(id: string): HistorianNote | undefined {
        const n = this.shownNote(id);
        return n && !noteFixed(n) ? n : undefined;
    }

    /** Where a note that cannot be changed here comes from, and so where to change it. */
    private noteSource(id: string): string {
        if (id.startsWith('bound')) return 'From the view (a binding): change it where the binding reads it.';
        const n = this.shownNote(id);
        if (n) return noteFixed(n) ?? (this.state.user.authenticated ? 'From the historian: your role may not change notes here.' : 'From the historian: sign in to change notes.');
        return 'Kept with this chart.';
    }

    private openNoteById = (id: string) => {
        const n = this.changeableNote(id);
        if (n) this.noteDialogs.openEdit(n);
    };

    /** Zooms to a period with some room on both sides; one still going stays live to now. */
    private showPeriod(a: number, b: number, active = false) {
        const pad = Math.max(60_000, (b - a) * 0.5);
        this.setState({ alarmList: false });
        if (active) {
            this.setChart(pickRange(this.state.chart, a - pad, this.now(), true, this.now(), this.maxRange));
            return;
        }
        this.setChart(setRange(this.state.chart, a - pad, b + pad, this.now(), this.maxRange));
    }

    /**
     * Whether a history read for the range on screen is still on its way and the data at hand does
     * not cover it (another range, or far coarser): values read now would be the old range's.
     */
    private pendingRead(): boolean {
        const { loading, loaded, chart } = this.state;
        // (Data that does not cover the range is never a reading for it, also in the moment
        // before its read starts.)
        if (!this.readPens(chart).history.length) return false;
        if (!loaded) return true;
        // (A range ending later than its read was read up to the time of the read: the rest is still
        // to come, not a read on its way.)
        const wanted = Math.min(chart.end, loaded.asOf ?? chart.end);
        if (chart.start < loaded.start || (!chart.live && wanted > loaded.end + 1)) return true;
        return loading > 0 && loaded.aggregated && (chart.end - chart.start) * 4 < loaded.end - loaded.start;
    }

    /** The legend's pens, in the Pens tab's order (step lanes last; a hidden pen keeps its place): chart/legend.ts. */
    private legendPens(pens: RenderPen[], data: Record<string, PenResult>, clean: boolean): LegendPen[] {
        return legendPens({
            pens, chart: this.state.chart, data, clean, layout: this.optionCache.layout, pending: this.pendingRead(), flashPen: this.state.flashPen,
            label: (id) => this.labelOf(id),
            friendlyName: (st) => this.facts().info(st)?.friendlyName,
            infoError: (st) => {
                const info = st.kind === 'tag' && st.path ? this.state.tagInfo[st.path.toLowerCase()] : undefined;
                return info && 'error' in info ? info.error : undefined;
            },
            barsShown: (st) => this.facts().barsKey(st) !== null,
            source: (st) => this.penSource(st),
            loads: this.state.loads, showTimes: this.state.loadTimes && !clean,
            inputsOf: (id) => {
                const pen = this.state.chart.pens.find((x) => x.id === id);
                return pen ? inputIds(pen) : [];
            }
        });
    }

    /** View > Load times: the legend says each pen's last read's times, kept in this browser. */
    private setLoadTimes = (on: boolean) => {
        this.setState({ loadTimes: on });
        try {
            if (on) window.localStorage.setItem(LOAD_TIMES_KEY, '1');
            else window.localStorage.removeItem(LOAD_TIMES_KEY);
        } catch {
            // (A browser that keeps nothing: on for this page only.)
        }
    };

    /** Alt-click in the legend: only this pen; again on the only one shown: every pen. */
    private soloPen = (id: string) => {
        const pens = this.state.chart.pens;
        const alone = pens.every((x) => (x.id === id ? x.visible : !x.visible));
        this.updatePens((ps) => ps.map((x) => ({ ...x, visible: alone ? true : x.id === id })));
    };

    /** The legend's head, right of the prefix: comparisons, the alarm count, errors (LegendHead). */
    private legendHead(pens: RenderPen[], windows: Comparison[], clean: boolean, t: Translate): React.ReactNode {
        // Measure the translated preset without changing the comparison used for data and export.
        const comparisons = windows.map((c) => c.source === 'preset' ? { ...c, label: t(c.label) } : c);
        const s = this.state;
        const chart = s.chart;
        const visible = pens.some((x) => x.visible);
        const what = (c: Comparison) => c.source === 'capsule' && c.range ? t('The capsule from {0}, from its start', formatLong(c.range.start - c.shift, this.tz))
            : c.source === 'preset' ? t('The same pens {0}', c.label) : t('The same pens from {0}', formatLong(chart.start - c.shift, this.tz));
        // As many comparisons as the head has room for beside the shared folders (and the alarm
        // count); the rest in "+N", whose tooltip names them. The head never runs off the legend.
        const width = (s.areaSize.w || s.size.w) - (clean ? 12 : 16);
        const prefix = clean ? '' : this.penLabels().prefix;
        const shown = visible ? headComparisons(comparisons, width, prefix ? this.measureHead(prefix) : 0, !!(chart.alarms && s.config?.alarms), this.measureHead) : 0;
        // A comparison whose earlier bars could not be read for some pens says so beside it.
        const failed = compareErrors(visible ? comparisons : [], chart.pens, s.compareBars, (p) => this.facts().barsKey(p), (p) => this.shortLabel(p));
        const alarms = s.alarmError && chart.alarms ? { error: s.alarmError }
            : chart.alarms && s.config?.alarms ? {
                list: s.alarms, truncated: s.alarmsTruncated, open: s.alarmList, toggle: () => this.setState({ alarmList: !this.state.alarmList }),
                penOf: (a: AlarmEvent) => {
                    const pen = alarmPen(a, chart.pens);
                    return pen ? this.shortLabel(pen) : a.path;
                },
                show: (a: number, b: number, active: boolean) => this.showPeriod(a, b, active)
            } : null;
        const notes = s.notesError && s.showNotes && !clean ? { error: s.notesError } : (s.notesTruncated || this.boundNotes().truncated) && s.showNotes && !clean ? 'truncated' as const : null;
        const head = { comparisons: visible ? comparisons : [], compareErrors: failed, alarms, notes };
        if (!headShows(head)) return null;
        return <LegendHead {...head} shown={shown} what={what} tz={this.tz} focusRef={this.focusOnOpen}
            focus={{ on: emphasisedCompare(this.emphasis(comparisons)), pinned: s.cmpPinned, point: (i) => this.pointCompare(i),
                tap: (k) => this.setState((st) => ({ cmpPinned: st.cmpPinned === k ? null : k })) }}
            compareListOpen={s.cmpList} toggleCompareList={() => this.setState({ cmpList: !this.state.cmpList })} />;
    }

    /** Rows the folded legend shows, by the component's height (spec: 3, 2 or 1; clean 2 or 1; phone 3). */
    private legendRows(mode: LegendMode): number {
        const h = this.state.rootSize.h || this.state.size.h + 120;
        if (mode === 'phone') return 3;
        if (mode === 'clean') return h >= 340 ? 2 : 1;
        return h >= 560 ? 3 : h >= 340 ? 2 : 1;
    }

    /** What the trace and the readout need to know beyond the pens to say their readings (chart/readings.ts). */
    private readingContext(): ReadingContext {
        const plan = this.viewPlan();
        const chart = this.shownChart(plan);
        const pens = new Map(chart.pens.map((p) => [p.id, p]));
        // (Once for every reading the context makes: the range shown is read once.)
        const arrived = this.loader.arrivedEnds();
        return {
            tz: this.tz,
            chart: { start: chart.start, end: chart.end, live: chart.live },
            // (A view's x is no clock time: its lines end where their values are known, live ones too.)
            now: plan ? Number.MAX_SAFE_INTEGER : Date.now(),
            readAsOf: plan ? undefined : this.state.loaded?.asOf,
            ...(plan ? { timeOf: (x: number) => plan.scale.toTime(x), liveData: this.state.chart.live } : {}),
            lastReadEnd: this.loader.lastReadEnd,
            perPx: (chart.end - chart.start) / Math.max(1, this.optionCache.geometry?.plotWidth ?? this.state.size.w),
            pending: this.pendingRead(),
            arrived: (id) => arrived?.get(id),
            pen: (id) => {
                const p = pens.get(id);
                return p && { bound: p.kind === 'bound', bars: p.bars, unit: this.facts().unit(p), waits: this.waitsForRead(p) };
            }
        };
    }

    /** The x-trace at a time, its boxes named as the legend names the pens. */
    private traceAt(t: number, pinned: boolean, pens: RenderPen[], layout: AxisLayout, g: Geometry): TraceView {
        const view = traceView(t, pinned, pens, layout, g, this.readingContext(), {
            label: (id) => {
                const label = this.labelOf(id);
                return { name: fitLabel(label, 170, this.measureTrace).text, short: shortestLabel(label), full: label.full };
            },
            phone: this.isPhone()
        });
        // (In a view, the time there in real time, the cut it is in, or the time since each start.)
        const plan = this.viewPlan();
        if (!plan) return view;
        const header = scaleTimeText(plan.scale, t, this.tz);
        return { ...view, header, short: header };
    }

    /** The legend's height as last drawn: a phone's readout takes the same, so the plot does not jump. */
    private legendH = 0;

    /**
     * On a phone, a pinned trace's values in the legend's place: the pens in legend order, each
     * with its label and its reading at the trace's time.
     */
    private renderReadout(pens: RenderPen[]) {
        // (In a view the traces and the pens' data are along its x, the part of it shown: as the desktop's.)
        const plan = this.viewPlan();
        const chart = this.shownChart(plan);
        // (The pin is kept in real time, so a view laid out anew keeps it on the same trace.)
        const pin = this.state.readoutPin;
        const at = readoutTrace(chart.traces, chart.start, chart.end, plan && pin !== undefined ? plan.scale.toX(pin) ?? undefined : pin);
        const keep = (x: number | undefined) => (plan && x !== undefined ? plan.scale.toTime(x) ?? undefined : x);
        if (!at) return null;
        const rows = readoutRows(this.legendPens(pens, this.penData(), false), pens, at.t, this.readingContext());
        return (
            // (The same words for the time as the x-trace's badge on a desktop: "Fri 27 Nov 2026 18:14:43".)
            <Readout time={plan ? scaleTimeText(plan.scale, at.t, this.tz) : formatLong(at.t, this.tz)}
                index={at.index} count={at.count} rows={rows} width={this.state.areaSize.w || this.state.size.w}
                // (Its rows scroll within: the legend's room, at least the time and two rows.)
                height={this.legendH > 0 ? Math.max(100, this.legendH) : Math.round((this.state.areaSize.h || this.state.size.h) * 0.42)}
                onPrev={() => this.setState({ readoutPin: keep(at.step(-1)) })} onNext={() => this.setState({ readoutPin: keep(at.step(1)) })}
                onClose={() => this.onRemoveTrace(at.t)} />
        );
    }

    render() {
        // Perspective re-renders the component when its translation resources change (i18nStale).
        const t = translator((term) => i18n(this.props.store, term));
        const p = this.props.props;
        const s = this.state;
        const emit = this.props.emit({ classes: themeClasses(p.theme) });
        if (s.phase === 'failed') {
            return (
                <div {...emit} data-testid="pcu-root">
                    <div className="pcu-empty pcu-error" role="alert">{t('PowerChart Ultra could not start: {0}', s.failure ?? '')}</div>
                </div>
            );
        }
        const real = s.chart;
        const data = this.penData();
        const plan = this.viewPlan();
        // (The chart as drawn: in a view, the part of its axis shown, every time on it along x.)
        const chart = this.shownChart(plan);
        const pens = this.drawnPens(data, plan);
        const model = this.chartModel(pens, data, plan);
        const g = model.geometry;
        const layout = model.layout;
        const changed = s.saved ? !sameChart(real, s.saved.state) : real.pens.length > 0;
        const actions = chartActions(s.user, s.saved ? { id: s.saved.id, canEdit: s.saved.canEdit, canShare: s.saved.canShare } : null,
            changed, p.readOnly);
        if (!s.config?.savesCharts) {
            actions.save = false;
            actions.saveCopy = false;
            actions.saveHint = s.config?.problem ?? 'Saving is off: this configuration has no database connection.';
        }
        const traces = g && layout ? chart.traces.map((t) => this.traceAt(t, true, pens, layout, g)) : [];
        // (No hover readout right on a pinned trace: it would only repeat its boxes.)
        // The pointer on this chart, or on another chart of its sync group at a time this one shows.
        // (Another chart's pointer is a real time: in a view, where it falls on the view's axis, if it is shown.)
        const groupT = s.groupHoverT !== null && plan ? plan.scale.toX(s.groupHoverT) : s.groupHoverT;
        const hoverT = s.hoverT ?? (groupT !== null && groupT >= chart.start && groupT <= chart.end ? groupT : null);
        const onPinned = g !== null && hoverT !== null && chart.traces.some((t) =>
            Math.abs(xOf(g, t, chart.start, chart.end) - xOf(g, hoverT, chart.start, chart.end)) < 4);
        const hover = g && layout && hoverT !== null && !onPinned ? this.traceAt(hoverT, false, pens, layout, g) : null;
        const visible = pens.filter((x) => x.visible);
        const comparisons = this.comparisons();
        const own = this.ownComparisons(real);
        // A value held from before the range counts: the line runs across the chart.
        const anyData = visible.some((x) => (x.data && hasDataIn(x.data, chart.start, chart.end))
            || (x.compare ?? []).some((c) => c.data.t.length > 0));
        // (A tag pen waits for its first answer, data or an error, however the chart started.)
        const unread = visible.some((x) => !x.data && !data[x.id]?.error && chart.pens.find((c) => c.id === x.id)?.kind === 'tag');
        const bindingPending = visible.some((x) => data[x.id]?.awaitingBinding);
        const noData = noDataShown({ ready: s.phase === 'ready', pens: chart.pens.length, visible: visible.length, anyData, unread,
            loading: bindingPending || s.loading > 0, loaded: s.loaded, start: chart.start, end: chart.live ? Date.now() : chart.end, live: chart.live });
        const onPaths = new Set(chart.pens.filter((x) => x.kind === 'tag').map((x) => (x.path ?? '').toLowerCase()));
        const onBound = new Set(chart.pens.filter((x) => x.kind === 'bound').map((x) => x.ref ?? ''));
        const penRows = this.penRows(data, layout);
        const shown = this.shownNotes();
        const rowsOfNotes = noteRows({ chart: real, historian: shown.historian, own: shown.own, bound: shown.bound,
            penOf: (n) => notePen(n, real.pens), label: (pen) => this.shortLabel(pen) });
        const boundRows: BoundRow[] = this.boundPens().map((b) => ({ id: b.id, name: b.name, unit: b.unit, points: b.rows.t.length, skipped: b.skipped }));
        // (Read only, a chart that can never be saved is named by its pens.)
        const title = s.saved?.title ?? (p.readOnly && this.suggestedTitle() ? this.suggestedTitle() : t('Unsaved chart'));
        // (From the component's own width: the canvas's width depends on whether the panel overlays it,
        // so judging by it flipped between the two on every frame.)
        const narrow = s.panelOpen && (s.rootSize.w ? s.rootSize.w - p.panel.width < 520 : s.size.w < 520);
        const clean = p.display === 'clean';
        const phone = this.isPhone();
        const toolbarNarrow = (s.rootSize.w || s.size.w) < 640;
        const labels = this.penLabels();
        // (Range brushes: their table under the chart, a phone's in the legend's place. None on a clean display.)
        const groups = !clean && chart.brushes?.length ? this.brushGroups(pens, penRows) : [];
        // (On a phone a pinned trace's values, or a range brush's statistics, take the legend's place,
        // and with it the pens' spinners: the toolbar then shows "Loading".)
        const phoneReadout = phone ? this.renderReadout(pens) : null;
        const legendAway = phone && (groups.length > 0 || !!phoneReadout);
        // (A range prop bound to a Time Range component: the tile follows it, which says the range.)
        const followsRange = Object.keys(p.range ?? {}).length > 0;
        const box = editorBox(s.rootSize.w || s.size.w, p.panel.width);
        const editor = clean ? null : this.renderEditor(box, penRows, layout?.plots ?? 1);
        const editingPen = s.dialog?.kind === 'pen' && editor ? s.dialog.id : null;
        // (Several pens' settings open: the legend marks each of them.)
        const editingPens = s.dialog?.kind === 'pens' && editor ? s.dialog.ids : editingPen;
        // (Shown cut to the configuration's maximum range: the label says the range shown, and why.)
        const limited = this.sync.limited(real);
        const takeover = !!editor && box.placement === 'takeover';
        const toast = s.toast && (
            <div className={`pcu-toast${s.toastAction ? ' pcu-toast--action' : ''}${takeover ? ' pcu-toast--bottom' : ''}`} role="status"
                data-testid="pcu-toast" style={takeover ? undefined : { top: (g?.plots[0]?.top ?? 0) + 8 }}>{s.toast}
                {s.toastAction && <button type="button" className="pcu-toast__action" data-testid="pcu-toast-action"
                    onClick={() => { const a = s.toastAction; this.setState({ toast: null, toastAction: null }); a?.run(); }}>{t(s.toastAction.label)}</button>}
            </div>
        );
        const content = (
            <div {...emit} data-testid="pcu-root" data-live={real.live ? 'true' : 'false'} data-chart-id={p.chartId}
                data-display={p.display} data-start={formatInput(real.start, this.tz)} data-end={formatInput(real.end, this.tz)}
                data-span={real.end - real.start} data-sync-group={p.syncGroup || undefined}
                data-view={plan ? plan.view.mode : undefined} data-capsules={plan ? plan.caps.length : undefined}
                data-url={this.address.urlOn() ? 'own' : this.address.urlShared() ? 'shared' : 'off'} data-hover={hover ? 'true' : 'false'}
                // (A comparison pointed at goes when the mouse is anywhere else, also when its key's
                // pointer-leave was missed; one tapped stays.)
                onPointerMove={(e) => {
                    if (e.pointerType !== 'mouse' || (e.target as Element).closest?.('.pcu-legend__compare')) return;
                    this.setState((st) => (emphasisedCompare(st.pointPen) === null ? null : { pointPen: null }));
                }}
                onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    if (!s.dialog && s.panelOpen && s.tab === 'pens' && (s.picking || s.pick.ids.length)) {
                        e.stopPropagation();
                        this.onPicking(false);
                        return;
                    }
                    if (s.noteMode) this.setState({ noteMode: false });
                    if (s.alarmList) this.setState({ alarmList: false });
                    if (s.cmpList) this.setState({ cmpList: false });
                }}
                // (The list of comparisons closes on a tap anywhere else, the chart included.)
                onPointerDownCapture={(e) => {
                    if (s.cmpList && !(e.target as Element).closest?.('.pcu-cmplist, .pcu-legend__compare--more')) this.setState({ cmpList: false });
                }}>
                {/* (While an editor is open the toolbar waits: the editor is modal for the keyboard.) */}
                {!clean && <div className="pcu-toolbar-slot" {...(editor && box.placement !== 'takeover' ? { inert: '' } : {})}><Toolbar title={title} saved={!!s.saved} changed={changed && !!s.saved} owner={s.saved && !s.saved.mine ? s.saved.owner : null}
                    visibility={s.saved?.visibility ?? null} roles={s.saved?.roles} actions={actions} readOnly={p.readOnly}
                    starred={!!s.saved?.starred} stars={s.saved?.stars ?? null} canStar={!!s.user.canStar}
                    starStatus={s.saved ? s.starStatus[s.saved.id] : undefined}
                    onStar={() => { if (s.saved) this.savedCharts.star(s.saved.id, !s.saved.starred, 'title'); }}
                    start={real.start} end={real.end} live={real.live} expr={limited ? undefined : real.expr} limited={limited}
                    spanLock={real.spanLock} quickRanges={p.quickRanges}
                    plots={real.stacked ? (real.plotMode ?? 'unit') : 'single'} plotCount={layout?.plots ?? 1}
                    autoStacked={this.optionCache?.autoStacked}
                    compare={real.compare} compareChip={compareChip(own)} compareCount={own.length}
                    otherCount={own.filter((c) => c.source !== 'preset').length}
                    conditions={this.viewConditions(real)}
                    view={real.view ? { mode: real.view.mode, cond: real.view.cond } : null} onView={this.onView}
                    onOtherTimes={() => this.setState({ dialog: { kind: 'compare', gen: this.gens.shown }, dialogError: null })}
                    onSettings={() => this.setState({ dialog: { kind: 'settings', gen: this.gens.shown }, dialogError: null })}
                    onNoCompare={() => this.setState({ chart: { ...real, compare: null, compareShifts: undefined, view: real.view?.mode === 'capsule' ? undefined : real.view }, viewWindow: null })}
                    markers={real.markers} band={real.band} alarms={real.alarms} notes={s.showNotes}
                    alarmsAvailable={!!s.config?.alarms} dragTool={s.dragTool} noteMode={s.noteMode}
                    canNote={this.canNote()} noteHint={this.noteHint()} canBack={this.viewPlan() ? this.viewCanBack(this.viewPlan()!) : s.history.stack.length > 0}
                    tz={this.tz} exprTz={this.sync.exprZone()} maxRange={this.maxRange} loading={bindingPending || s.loading > 0 || Object.values(s.loads).some((l) => l.loading)} loadingSeen={legendAway} panelOpen={s.panelOpen}
                    // (The toolbar spans the component: its width, not the chart's, which an open editor narrows.)
                    exporting={!!s.exporting} narrow={toolbarNarrow} medium={(s.rootSize.w || s.size.w) < 1000}
                    tight={(s.rootSize.w || s.size.w) < 760}
                    onRange={this.onRange} onShift={this.onShift} onZoomOut={this.onZoomOut} onLive={this.onLiveToggle}
                    onSpanLock={(on) => this.setState({ chart: { ...real, spanLock: on } })}
                    onBack={this.onBack} onReset={this.onReset} onDragTool={(tool) => this.setState({ dragTool: tool })}
                    onPlots={this.onPlots}
                    onCompare={(c) => this.setState({ chart: { ...real, compare: c, view: undefined }, viewWindow: null })}
                    onMarkers={(m: MarkerMode) => this.setState({ chart: { ...real, markers: m } })}
                    onBand={(on) => this.setState({ chart: { ...real, band: on } })}
                    onAlarms={(on) => this.setState({ chart: { ...real, alarms: on } })}
                    multiPin={s.multiPin} onMultiPin={(on) => this.setState({ multiPin: on })}
                    loadTimes={s.loadTimes} onLoadTimes={this.setLoadTimes}
                    onNotes={(on) => this.setState({ showNotes: on }, () => this.overlays.notesAgain())}
                    onNoteMode={(on) => this.setState({ noteMode: on })}
                    onExport={this.onExport} onPanel={() => this.setState({ panelOpen: !s.panelOpen })} onCopyLink={this.onCopyLink} onHint={(text) => this.toast(text)}
                    onNew={() => this.newChart(true)} onSave={() => this.savedDialogs.save()}
                    onSaveCopy={() => this.savedDialogs.openSave('copy')}
                    onRename={() => this.savedDialogs.openSave('rename')}
                    onShare={() => this.savedDialogs.openSave('share')}
                    onRevert={() => this.savedDialogs.openRevert()} onDelete={() => this.savedDialogs.openDelete()}
                    onUsage={s.saved ? () => s.saved && this.savedDialogs.openUsage(s.saved.id, s.saved.title) : undefined} /></div>}
                {editor && box.placement === 'takeover' && editor}
                {s.notice && !clean && (
                    <div className={`pcu-notice pcu-notice--${s.notice.kind}`} role={s.notice.kind === 'error' ? 'alert' : 'status'} data-testid="pcu-notice">
                        <span>{s.notice.text}</span>
                        <button type="button" className="pcu-icon" aria-label={t('Dismiss')} onClick={() => this.setState({ notice: null })}>×</button>
                    </div>
                )}
                {this.isDesigner() && this.address.urlShared() && (
                    <div className="pcu-notice pcu-notice--error" role="alert" data-testid="pcu-urlkey-warning">
                        <span>{t('Another chart on this page has urlKey "{0}" too, so this chart stays out of the URL: its ' +
                            'state is not kept in links or over a reload. Give it its own urlKey, or set urlState to false.', p.urlKey)}</span>
                    </div>
                )}
                {s.exporting && !clean && <div className="pcu-notice pcu-notice--info" role="status" data-testid="pcu-exporting">{s.exporting}</div>}
                {/* (Narrow but no phone: the panel under the chart, which shrinks above it and keeps its time axis and legend in view.) */}
                {/* (A tablet's editor goes under the chart too, which keeps its width and plots above it.) */}
                <div className={`pcu-main${narrow ? ` pcu-main--narrow${phone ? '' : ' pcu-main--split'}` : editor && box.placement === 'below' ? ' pcu-main--split' : ''}`}>
                    {editor && box.placement !== 'takeover' && editor}
                    {s.panelOpen && s.phase === 'ready' && !clean && (
                        <SidePanel tab={s.tab} width={narrow ? Math.min(s.size.w, 340) : p.panel.width} readOnly={p.readOnly} dragScope={this.dragScope}
                            onPaths={onPaths} onBound={onBound} pens={penRows} bound={boundRows} notes={rowsOfNotes} tz={this.tz}
                            notesError={s.showNotes ? s.notesError : null} canNote={this.canNote()} plotCount={layout?.plots ?? 1}
                            charts={s.config?.savesCharts ? s.charts : []} chartsError={s.config?.savesCharts ? s.chartsError
                                : (s.config?.problem ?? 'Saving is off: this configuration has no database connection.')}
                            currentChartId={s.saved?.id ?? null} generation={this.configLink.treeGeneration}
                            favourites={s.config?.savesCharts ? s.favourites : []} canStar={!!s.user.canStar} favouritesProblem={s.favouritesProblem}
                            chartsTruncated={!!s.config?.savesCharts && s.chartsTruncated}
                            usageProblem={s.config?.savesCharts ? s.usageProblem : null} chartTags={s.config?.chartTags ?? NO_TAGS} isAdmin={!!s.user.isAdmin}
                            countingSince={s.countingSince ?? null} cleanUp={s.cleanUp ?? null} unused={s.unused ?? null}
                            onUnused={(on) => void this.savedCharts.loadUnused(!on)}
                            deleted={s.deleted ?? null}
                            onDeleted={s.config?.savesCharts && s.user.authenticated ? (on) => void this.savedCharts.loadDeleted(!on) : undefined}
                            onMoreDeleted={() => void this.savedCharts.loadMoreDeleted()}
                            onRestore={(c) => void this.savedCharts.restore(c)}
                            onDeleteChart={(c, unused) => this.savedDialogs.openDeleteListed({ id: c.id, title: c.title, revision: c.revision ?? 0 }, c.mine ? null : c.owner,
                                // (A chart of the clean-up list, from whichever list it is deleted: its read and what it lost go with it.)
                                s.unused && (unused || s.unused.items?.some((x) => x.id === c.id))
                                    ? { opensLostSince: s.unused.opensLostSince ?? null, listedAt: s.unused.listedAt ?? null } : null)}
                            onUsage={(c) => this.savedDialogs.openUsage(c.id, c.title)}
                            onRenameChart={(c) => this.savedDialogs.openSaveListed('rename', { ...c, revision: c.revision ?? 0 })}
                            onShareChart={(c) => this.savedDialogs.openSaveListed('share', { ...c, revision: c.revision ?? 0 })}
                            onCopyChartLink={this.copyChartLink}
                            peopleKey={s.config?.savesCharts ? peopleStorageKey(s.config.name ?? '', s.user) : null}
                            starStatus={s.starStatus}
                            onStar={(id, on) => this.savedCharts.star(id, on)}
                            onClearRemoved={(ids) => ids.forEach((id) => this.savedCharts.star(id, false, 'clear'))}
                            hideTagsWithoutHistory={p.hideTagsWithoutHistory}
                            browse={(path) => this.request<TagListing>('browse', path ? { path } : {})}
                            search={(query) => this.request<{ items: TagNode[]; complete: boolean }>('search', { query })}
                            onTab={(tab) => { this.setState({ tab }); if (tab === 'charts') void this.savedCharts.load(); }}
                            onToggleTag={this.toggleTag} onToggleBound={this.toggleBound}
                            signedIn={s.user.authenticated}
                            onRevealTag={(path) => this.revealPen(real.pens.find((x) => x.path?.toLowerCase() === path.toLowerCase()))}
                            onRevealBound={(id) => this.revealPen(real.pens.find((x) => x.kind === 'bound' && x.ref === id))}
                            onAddDerived={(penKind) => this.setState({ dialog: { kind: 'calc', penKind, editId: null, gen: this.gens.shown } })}
                            view={real.view ?? null} maxRefSpan={longestSpan(this.maxRange)} viewCapsules={real.view ? viewable(this.penData()[real.view.cond]?.capsules ?? []) : undefined}
                            onView={this.onView} onPick={(pick) => real.view && this.setState({ chart: { ...real, view: { ...real.view, pick } } })}
                            onRefs={(refs) => {
                                if (!real.view) return;
                                const { refs: _old, ...rest } = real.view;
                                void _old;
                                this.setState({ chart: { ...real, view: refs.length ? { ...rest, refs } : rest } });
                            }}
                            capsuleColors={this.viewPlan() ? capsuleColorRows(this.viewPlan()!, real.capsuleColors) : undefined} onCapsuleColor={this.onCapsuleColor}
                            penColors={real.pens.filter((x) => x.kind !== 'cond' && x.visible).map((x) => x.color)}
                            onPenEdit={this.editFromList} editingPen={s.dialog?.kind === 'pen' ? s.dialog.id : null}
                            penPick={s.pick} picking={s.picking && !p.readOnly} onPickPen={this.onPick} onPicking={this.onPicking}
                            onPickAll={this.onPickAll} onEditPicked={this.editPicked}
                            // (Beside a calculation's editor the pens stay in view: a row dragged into its expression is an input.)
                            hidden={!!editor && !(s.dialog?.kind === 'calc' && box.placement === 'dock')}
                            onPenChange={this.changePen} onPenRemove={(id) => this.updatePens((ps) => ps.filter((x) => x.id !== id))}
                            onPenPlot={this.onPenPlot}
                            onNoteOpen={this.openNoteById}
                            onNoteRemove={(id) => this.setState({ chart: { ...real, notes: real.notes.filter((n) => n.id !== id) } })}
                            onOpenChart={(id) => { this.openChart(id, true); if (narrow) this.setState({ panelOpen: false }); }}
                            onRefreshCharts={() => this.savedCharts.refresh()} onClose={() => this.setState({ panelOpen: false })} />
                    )}
                    <div className="pcu-plot-area" ref={this.setArea}>
                        {/* (A strip of its own above the chart: on the chart it covered the flags a note is placed by.) */}
                        {s.noteMode && <div className="pcu-notebar" data-testid="pcu-note-hint" role="status">
                            <span>{t('Tap or click the chart where the note goes.')}</span>
                            <button type="button" className="pcu-btn" data-testid="pcu-note-cancel" onClick={() => this.setState({ noteMode: false })}>{t('Cancel')}</button></div>}
                        {/* (A phone's toolbar has no drag tools: while the range brush is picked, a strip says so and ends it.) */}
                        {!clean && !s.noteMode && s.dragTool === 'brush' && toolbarNarrow && <div className="pcu-notebar" data-testid="pcu-brush-hint" role="status">
                            <span>{t('Drag across the chart to measure a range.')}</span>
                            <button type="button" className="pcu-btn" data-testid="pcu-brush-done" onClick={() => this.setState({ dragTool: 'zoom' })}>{t('Done')}</button></div>}
                        <div ref={this.setWrap} className={`pcu-canvas-wrap${s.noteMode ? ' pcu-canvas-wrap--note' : ''}${s.dropping ? ' pcu-canvas-wrap--drop' : ''}`}
                            onDragOver={(e) => {
                                if (clean || p.readOnly || !e.dataTransfer.types.includes('application/x-pcu-tag')) return;
                                e.preventDefault();
                                e.dataTransfer.dropEffect = 'copy';
                                if (!s.dropping) this.setState({ dropping: true });
                            }}
                            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) this.setState({ dropping: false }); }}
                            onDrop={this.onDropTag}>
                            <ChartCanvas option={model.option} geometry={g} start={chart.start} end={chart.end} tool={s.dragTool}
                                brushes={clean ? undefined : chart.brushes} onBrush={this.onBrush} onRemoveBrush={this.onRemoveBrush}
                                traces={traces} hover={hover} locked={clean && !p.cleanNavigation} cleanNavigation={clean && p.cleanNavigation} live={chart.live} phone={phone} emphasis={this.emphasis(comparisons) ?? editingPen}
                                penOrder={pens.map((x) => x.id)} flags={this.noteFlags(g, layout)} onFlag={this.openNoteById}
                                onSize={(w, h) => {
                                    if (w === s.size.w && h === s.size.h) return;
                                    // A phone or a narrow screen opens on the chart: the panel, which would cover
                                    // half of it there (a drawer below about 900 px), starts closed.
                                    const first = !this.sized;
                                    this.sized = true;
                                    const room = Math.min(window.innerWidth, s.rootSize.w || window.innerWidth);
                                    this.setState((st) => ({ size: { w, h }, panelOpen: first && room < PANEL_DOCKS ? false : st.panelOpen }));
                                }}
                                onHover={this.onHover} onClickTime={this.onClickTime} onBoxZoom={this.onBoxZoom}
                                onPan={this.onPan} onWheelZoom={this.onWheelZoom} onAxisDrag={this.onAxisDrag} onAxisZoom={this.onAxisZoom}
                                onAxisReset={this.onAxisReset} onBack={this.onBack} onRemoveTrace={this.onRemoveTrace} />
                            {clean && real.pens.length > 0 && (!followsRange || (p.cleanNavigation && s.history.origin)) && (
                                <div className="pcu-tile-range">
                                    {p.cleanNavigation && s.history.origin && (
                                        <button type="button" className="pcu-btn pcu-tile-reset" data-testid="pcu-clean-reset"
                                            title={t('Restore the time range before exploring this chart')} onClick={this.onReset}>{t('Reset range')}</button>
                                    )}
                                    {!followsRange && <span className="pcu-range-tag" data-testid="pcu-range-tag">
                                        {t(rangeLabel(real.start, real.end, real.live, this.tz, Date.now(), limited ? undefined : real.expr, p.quickRanges,
                                            this.sync.exprZone()))}
                                        {limited ? ', ' + t('limited by configuration') : ''}
                                    </span>}
                                </div>
                            )}
                            {chart.pens.length === 0 && s.phase === 'ready' && (
                                <div className="pcu-empty" data-testid="pcu-empty">
                                    {t(p.readOnly ? 'No pens on this chart.' : 'Add tags from the side panel to start a trend.')}
                                    {!p.readOnly && !s.panelOpen && (
                                        <button type="button" className="pcu-btn" onClick={() => this.setState({ panelOpen: true, tab: 'tags' })}>{t('Open the tag browser')}</button>
                                    )}
                                </div>
                            )}
                            {noData && (
                                <div className="pcu-empty" data-testid="pcu-nodata">{t('No data in this range.')}</div>
                            )}
                            {s.phase === 'starting' && <div className="pcu-empty" data-testid="pcu-starting">{t('Loading…')}</div>}
                            {/* (At the top of the plots: never over the time axis, the trace's time or the legend.) */}
                            {!takeover && toast}
                        </div>
                        {groups.length > 0 && !phone && (
                            (() => {
                                // (At most about a third of the component's height unless dragged, the rest
                                // scrolling, as Ignition's Power Chart has it; dragged, the chart keeps 120 px.)
                                // (The plot area holds the legend and a note strip too; the canvas keeps its 160 px.)
                                const areaH = s.areaSize.h || s.size.h;
                                const maxDrag = Math.max(64, areaH - 160 - this.legendH - (s.noteMode ? 40 : 0));
                                const maxHeight = Math.max(64, Math.min(maxDrag, Math.round((s.rootSize.h || areaH) / 3)));
                                const chosen = this.brushTableHeight();
                                return <BrushTable groups={groups} columns={shownColumns(chart.brushColumns, p.brushColumns)}
                                    onColumns={this.onBrushColumns} height={chosen === null ? null : Math.max(64, Math.min(maxDrag, chosen))}
                                    maxHeight={maxHeight} minHeight={64} maxDrag={maxDrag} onHeight={this.onBrushHeight}
                                    onRemove={this.onRemoveBrush} onClear={this.onClearBrushes} onShow={this.onShowBrush} />;
                            })()
                        )}
                        {(() => {
                            // On a phone a pinned trace's values, or a range brush's statistics (the one added
                            // last), take the legend's place.
                            const readout = phoneReadout;
                            if (phone && groups.length && (!readout || s.phoneShows !== 'trace')) {
                                const index = Math.min(groups.length - 1, s.brushPin ?? groups.length - 1);
                                return <BrushReadout groups={groups} columns={shownColumns(chart.brushColumns, p.brushColumns)} index={index} onRemove={this.onRemoveBrush} onClear={this.onClearBrushes}
                                    onShow={this.onShowBrush}
                                    height={this.legendH > 0 ? Math.max(140, this.legendH) : Math.round((s.areaSize.h || s.size.h) * 0.42)}
                                    onStep={(d) => this.setState({ brushPin: (index + d + groups.length) % groups.length })} />;
                            }
                            if (readout) return readout;
                            const error = clean && s.notice?.kind === 'error' ? s.notice.text : null;
                            // (A tile without its legend still says why its chart is not there: deleted, no access.)
                            if (clean && !p.legend) {
                                return error ? <div className="pcu-legend pcu-legend--clean" data-testid="pcu-legend">
                                    <div className="pcu-legend__head"><span className="pcu-legend__error" title={error}>⚠ {error}</span></div>
                                </div> : null;
                            }
                            const mode: LegendMode = clean ? 'clean' : phone ? 'phone' : 'full';
                            const legendPens = this.legendPens(pens, data, clean);
                            const head = this.legendHead(pens, plan ? headWindows(plan) : comparisons, clean, t);
                            // (A tile of only step lanes has no legend: each lane's header names it.)
                            if (!legendPens.length && !head && !error && !(mode !== 'clean' && labels.prefix)) return null;
                            const areaW = s.areaSize.w || s.size.w;
                            const rootH = s.rootSize.h || s.size.h;
                            return (
                                <Legend pens={legendPens} prefix={labels.prefix} mode={mode} rows={this.legendRows(mode)}
                                    width={areaW - (mode === 'clean' ? 12 : 16)} expandMax={Math.round(rootH * 0.5) - 30}
                                    popMax={Math.round(rootH * 0.7)} head={head} error={error}
                                    onToggle={(id) => this.changePen(id, { visible: !chart.pens.find((x) => x.id === id)?.visible })}
                                    onSolo={this.soloPen} editing={editingPens} onHeight={(h) => { this.legendH = h; }}
                                    onEdit={p.readOnly || clean ? undefined : this.openPenEditor}
                                    // (The pen whose settings are open is pointed out by the editor, not by this.)
                                    onPoint={(id) => { if (id !== s.pointPen) this.setState({ pointPen: id }); }} />
                            );
                        })()}
                    </div>
                </div>
                {/* (Over an editor that takes the whole component, at its bottom.) */}
                {takeover && toast}
                {this.renderDialog(t)}
            </div>
        );
        return <Translation.Provider value={t}>{content}</Translation.Provider>;
    }

    /** A first title for a new chart: its first pens' names. */
    private suggestedTitle(): string {
        const names = this.state.chart.pens.filter((p) => p.visible).map((p) => this.facts().name(p));
        if (!names.length) return '';
        return names.length <= 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} more`;
    }

    /**
     * Adds a comparison from an earlier start, kept as its offset from the chart's start now.
     * Returns why it cannot be added, or null.
     */
    private addComparison = (t: number): string | null => {
        const chart = this.state.chart;
        const r = shiftTo(t, chart.start, this.tz);
        if (!r.ok) return r.error;
        const list = this.ownComparisons();
        if (list.some((c) => Math.abs(c.shift - r.shift) < MIN_COMPARE_SHIFT)) return 'The chart is compared with that period already.';
        if (list.length >= MAX_COMPARISONS) return `At most ${MAX_COMPARISONS} comparisons at once: remove one first.`;
        this.setState({ chart: { ...chart, view: undefined, compareShifts: [...(chart.compareShifts ?? []), r.shift].sort((a, b) => a - b) }, viewWindow: null });
        return null;
    };

    private removeComparison = (c: Comparison) => {
        const chart = this.state.chart;
        if (c.source === 'preset') {
            this.setState({ chart: { ...chart, compare: null } });
        } else if (c.source === 'custom') {
            const rest = (chart.compareShifts ?? []).filter((x) => Math.abs(x - c.shift) >= MIN_COMPARE_SHIFT);
            this.setState({ chart: { ...chart, compareShifts: rest.length ? rest : undefined } });
        }
    };

    /** The open editor: a pen's settings, chart settings, a calculated pen or comparisons. */
    private renderEditor(box: ReturnType<typeof editorBox>, rows: PenRow[], plotCount: number): React.ReactElement | null {
        const s = this.state;
        const d = s.dialog;
        if (!isEditor(d) || s.phase !== 'ready' || !editorOn(d, this.gens.shown)) return null;
        const chart = s.chart;
        const close = this.closeEditor;
        const own = this.ownComparisons(chart);
        // (What it does lands only on the chart it was opened on.)
        const live = () => this.state.dialog === d && editorOn(d, this.gens.shown);
        if (d.kind === 'pen') {
            const i = chart.pens.findIndex((x) => x.id === d.id);
            const row = rows.find((r) => r.pen.id === d.id);
            if (i < 0 || !row || this.props.props.readOnly) return null;
            const pen = chart.pens[i];
            return <PenEditor row={row} pens={chart.pens} bindings={this.boundPens()}
                checkPath={(path) => this.tags.checkPath(path)} onSource={(change) => live() && this.changeSource(pen, change)}
                index={i} count={chart.pens.length} plotCount={plotCount} tz={this.tz} box={box}
                newPlotRefusal={newPlotRefusal(chart.pens, this.optionCache.layout, pen.id)}
                limitSource={this.facts().limitSource(pen)} limits={this.facts().limitsSet(pen)} limitsInPast={this.rangeCoversPast()}
                limitPens={this.limitPens(pen)} dragScope={this.dragScope}
                limitsNotApplied={this.facts().limitsApply(pen) ? undefined
                    : `Bars of a ${pen.bars?.value === 'count' ? 'count' : 'sum'} per period are not in the pen's units, so its limits are not drawn on them or named in the x-trace. They are kept, and apply again with another value per period or another style.`}
                onLimitsShown={() => pen.kind === 'tag' && pen.path && this.refreshLimits([pen.path])}
                onDiscarded={(text) => this.mounted && this.toast(text)}
                axis={this.penAxis(pen.id)} onAxisScale={(scale) => {
                    const key = this.optionCache.layout?.axes.find((a) => a.penIds.includes(pen.id))?.key;
                    if (live() && key !== undefined) this.setAxisScale(key, scale);
                }}
                onChange={(patch) => live() && this.changePen(d.id, patch)} onPlot={(plot) => live() && this.onPenPlot(d.id, plot)}
                onMove={(dir) => live() && this.movePen(d.id, dir)} onStep={this.stepPenEditor} onClose={close}
                onRemove={() => { if (!live()) return; this.updatePens((ps) => ps.filter((x) => x.id !== d.id)); this.setState({ dialog: null, pointPen: null }); }}
                onEditExpression={() => live() && this.setState({ dialog: { kind: 'calc', penKind: pen.kind === 'cond' ? 'cond' : 'calc', editId: d.id, back: d, gen: d.gen } })} />;
        }
        if (d.kind === 'pens') {
            const picked = rows.filter((r) => d.ids.includes(r.pen.id));
            if (picked.length < 2 || this.props.props.readOnly) return null;
            return <MultiPenEditor rows={picked} box={box} onClose={close}
                onChange={(field, value) => live() && this.changePicked(d.ids, rows, field, value)} />;
        }
        if (d.kind === 'settings') {
            return <ChartSettings box={box} plots={chart.stacked ? (chart.plotMode ?? 'unit') : 'single'} autoStacked={this.optionCache?.autoStacked}
                markers={chart.markers} band={chart.band} notes={s.showNotes} alarms={chart.alarms} alarmsAvailable={!!s.config?.alarms}
                multiPin={s.multiPin} compare={chart.compare} compareCount={own.length}
                loadTimes={s.loadTimes} onLoadTimes={this.setLoadTimes}
                otherCount={own.filter((c) => c.source !== 'preset').length}
                conditions={this.viewConditions(chart)}
                view={chart.view ? { mode: chart.view.mode, cond: chart.view.cond } : null} onView={this.onView}
                onPlots={this.onPlots}
                onMarkers={(m) => this.setState({ chart: { ...this.state.chart, markers: m } })}
                onBand={(on) => this.setState({ chart: { ...this.state.chart, band: on } })}
                onAlarms={(on) => this.setState({ chart: { ...this.state.chart, alarms: on } })}
                onNotes={(on) => this.setState({ showNotes: on }, () => this.overlays.notesAgain())}
                onMultiPin={(on) => this.setState({ multiPin: on })}
                onCompare={(c) => this.setState({ chart: c ? { ...this.state.chart, compare: c, view: undefined }
                    : { ...this.state.chart, compare: null, compareShifts: undefined } })}
                onOtherTimes={() => this.setState({ dialog: { kind: 'compare', back: d, gen: d.gen } })} onClose={close} />;
        }
        if (d.kind === 'compare') {
            return <CompareDialog start={chart.start} end={chart.end} live={chart.live} tz={this.tz} comparisons={own} box={box}
                backLabel={d.back ? 'Settings' : undefined}
                onAdd={this.addComparison} onRemove={this.removeComparison} onClear={() => this.setState({ chart: { ...chart, compare: null, compareShifts: undefined } })}
                onClose={close} />;
        }
        // (Named as in the legend, with the path the name stands for.)
        const editId = d.editId;
        const self = editId ?? '\u0000new';
        const pens = chart.pens.filter((p) => p.id !== editId).map((p) => ({ id: p.id, name: fullLabel(this.labelOf(p.id)), color: p.color,
            unit: this.facts().unit(p) || undefined, kind: p.kind, visible: p.visible,
            source: derived(p) ? `${p.kind === 'cond' ? 'Condition' : 'Calculated'}: ${exprLabel(p.expr ?? '')}` : this.penSource(p),
            cycles: !!editId && wouldCycle(chart.pens, self, p.id) }));
        const edit = editId ? chart.pens.find((p) => p.id === editId) : undefined;
        const penKind = d.penKind;
        return <DerivedEditor kind={penKind} pens={pens} editing={!!edit} box={box} backLabel={d.back ? 'Pen' : undefined}
            nameFor={(id, taken) => {
                const p = chart.pens.find((x) => x.id === id);
                return p ? inputName(p, taken, fullLabel(this.labelOf(p.id))) : id;
            }}
            check={(v) => this.checkDraft(penKind, editId, v)} dataKey={this.penData()} unitOf={this.draftUnit}
            onToggleVisible={(id) => { if (!live()) return; const p = this.state.chart.pens.find((x) => x.id === id); if (p) this.changePen(id, { visible: !p.visible }); }}
            onSubmit={this.submitDerived} onClose={close}
            // (A new key for another pen or another chart: the editor starts from that pen's expression.)
            key={`${d.gen}:${penKind}:${editId ?? 'new'}`}
            initial={{ name: edit?.name ?? '', unit: edit?.unit ?? '', expr: edit?.expr ?? '', inputs: edit?.inputs ?? [],
                minMs: edit?.minMs ?? 0, bridgeMs: edit?.bridgeMs ?? 0 }} />;
    }

    private renderDialog(t: Translate) {
        const s = this.state;
        const d = s.dialog;
        if (!d || isEditor(d)) return null;
        const close = () => this.setState({ dialog: null, dialogBusy: false, dialogError: null });
        if (d.kind === 'saveListed') {
            // (A Charts row's Rename or Share: about that chart, not the one on screen, so no link to copy here.)
            return <SaveDialog mode={d.mode} initial={d.initial} canShare={s.user.canShare}
                tagRules={{ offered: s.config?.chartTags ?? NO_TAGS, usersCreate: s.config?.usersCreateTags !== false }} usedTags={this.usedTagsOf(s.charts)}
                roleSuggestions={[...new Set([...(s.shareRoles?.roles ?? []), ...s.user.roles])]} rolesProblem={s.shareRoles?.problem} busy={s.dialogBusy} error={s.dialogError}
                onSubmit={(v) => void this.savedDialogs.submitSaveListed(v)} onClose={close} />;
        }
        if (d.kind === 'save') {
            return <SaveDialog mode={d.mode} initial={d.initial} onCopyLink={this.onCopyLink} canShare={s.user.canShare}
                tagRules={{ offered: s.config?.chartTags ?? NO_TAGS, usersCreate: s.config?.usersCreateTags !== false }} usedTags={this.usedTagsOf(s.charts)}
                roleSuggestions={[...new Set([...(s.shareRoles?.roles ?? []), ...s.user.roles])]} rolesProblem={s.shareRoles?.problem} busy={s.dialogBusy} error={s.dialogError} onSubmit={(v) => void this.savedDialogs.submitSave(v)} onClose={close} />;
        }
        // (From the clean-up list while the gateway lost opens: the chart may have been opened, said plainly.)
        const lostWarning = (since: number | null | undefined) => since
            ? t('Some opens since {0} could not be counted; this chart may have been opened.', formatBoxTime(since, this.tz, Date.now()))
            : undefined;
        const deleteText = (title: string, owner?: string | null) => owner
            ? t('Delete "{0}" by {1}? Links to it will say it was deleted. It can be restored from Recently deleted in the Charts tab for {2} days.', title, owner, RESTORE_DAYS)
            : t('Delete "{0}"? Links to it will say it was deleted. It can be restored from Recently deleted in the Charts tab for {1} days.', title, RESTORE_DAYS);
        if (d.kind === 'delete') {
            return <ConfirmDialog title={t('Delete chart')} text={deleteText(d.asked.chart.title)}
                warning={lostWarning(d.opensLostSince)}
                ok={t('Delete')} busy={s.dialogBusy} error={s.dialogError} onOk={() => void this.savedDialogs.submitDelete()} onClose={close} />;
        }
        if (d.kind === 'deleteListed') {
            return <ConfirmDialog title={t('Delete chart')} text={deleteText(d.target.title, d.owner)}
                warning={lostWarning(d.opensLostSince)}
                ok={t('Delete')} busy={s.dialogBusy} error={s.dialogError} onOk={() => void this.savedDialogs.submitDeleteListed()} onClose={close} />;
        }
        if (d.kind === 'usage') {
            return <UsageDialog title={d.title} usage={d.usage} error={d.error} tz={this.tz} now={Date.now()} onClose={close} />;
        }
        if (d.kind === 'revert') {
            return <ConfirmDialog title={t('Revert to saved')} text={t('Discard the changes since "{0}" was saved?', d.asked.chart.title)}
                ok={t('Discard changes')} busy={false} error={null} onOk={() => this.savedDialogs.revert()} onClose={close} />;
        }
        const notePens = this.canNote() ? this.notePens() : [];
        const editPen = d.edit ? notePen(d.edit, this.state.chart.pens) : undefined;
        // (A historian note that can no longer be stored there is never kept with the chart instead.)
        const stuck = d.edit && !(editPen && notePens.some((x) => x.id === editPen.id));
        return <NoteDialogView t={d.edit?.time ?? d.t} endTime={d.edit?.endTime ?? null} text={d.edit?.text ?? ''} tz={this.tz}
            hint={stuck ? this.noteDialogs.unsaved() : notePens.length ? undefined : this.canNote() ? t('No tag pen to put it on: the note is kept with this chart.')
                : `${this.noteHint()} in the historian: this note is kept with this chart.`}
            pens={notePens} penId={editPen?.id ?? newNotePen(notePens, this.state.chart.pens, d.penId)} stuck={!!stuck}
            editing={!!d.edit} busy={s.dialogBusy} error={s.dialogError} onClose={close} onSubmit={(v) => void this.noteDialogs.submit(v)}
            onDelete={d.edit && !stuck ? () => void this.noteDialogs.remove(d.edit!) : undefined} />;
    }
}

export class PowerChartUltraMeta implements ComponentMeta {
    getComponentType(): string {
        return COMPONENT_TYPE;
    }

    getViewComponent(): PComponent {
        return PowerChartUltra as unknown as PComponent;
    }

    getDefaultSize(): Size2d {
        return { width: 900, height: 520 };
    }

    getPropsReducer(tree: PropertyTree): PowerChartProps {
        return readProps(tree);
    }

    createDelegate(component: AbstractUIElementStore): PowerChartDelegate {
        return new PowerChartDelegate(component);
    }
}
