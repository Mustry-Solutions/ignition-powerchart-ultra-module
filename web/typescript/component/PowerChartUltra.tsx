import * as React from 'react';
import {
    AbstractUIElementStore, Component, ComponentMeta, ComponentProps, PComponent, PropertyTree, Size2d
} from '@inductiveautomation/perspective-client';
import { chartActions, lostChart, LOST_STATUSES, openChartGone, openFailure, UserInfo } from '../chart/actions';
import { compareTooCoarse, Loaded, needsQuery, noDataShown, planFor } from '../chart/aggregation';
import { Axis, AxisLayout, dragAxis, zoomAxis } from '../chart/axes';
import { boundCovers, BoundPenDef, parseBoundPens, parseTime } from '../chart/boundPens';
import { calculate, CalcError, evaluationOrder, parse, references } from '../chart/calc';
import {
    COMPARE_DASHES, comparedAt, compareChip, compareColor, CompareCurve, compareEmphasis, compareTraceTag, Comparison, comparisonsOf, compareValueText, emphasisedCompare, foldComparisons, parseCompareTimes, shiftForward, shiftTo
} from '../chart/compare';
import { browserTimeZone, formatBoxTime, formatInput, formatLong, formatShort, formatValue, shortDateParts, validTimeZone } from '../chart/format';
import { distinctStates, parseStateColors, STATE_PALETTE, stateColor } from '../chart/discrete';
import { penGroup, showGroups } from '../chart/penGroups';
import { arrange, Geometry, TILE_MIN_PLOT, xOf, yOf } from '../chart/layout';
import { barCut, barCutWords, barPeriodWords, barQualifier, barTraceWord, barUnit, barValueChoice, capTraceY, periodWords } from '../chart/bars';
import {
    applyStar, Favourite, readWishes, STAR_WISHES_KEY, StarOutcome, StarQueue, StarReply, StarStatus, StarWish, wishesFor, withoutWish, withWish
} from '../chart/favourites';
import { exprLabel, fitLabel, fullLabel, labelModel, PenLabel, shortestLabel, textMeasurer } from '../chart/names';
import { AlarmEvent, alarmColor, buildOption, RenderPen } from '../chart/options';
import {
    breachWords, inheritsLevels, LIMIT_INK, LIMIT_NAMES, limitBreach, LimitLevel, limitsApply, limitsOf, LimitSource, markCurrent, coversPast,
    ResolvedLimits, resolveLimits
} from '../chart/limits';
import { ReplyOrder } from '../chart/replyOrder';
import { appendLive, BAD, emptyData, GAP, hasDataIn, indexAtOrBefore, mergePoints, PenData, PenResult, readSeries, Sample, sampleAt, sliceBracketed, typicalStep, sliceData, Value, windowOf, withLiveTail } from '../chart/series';
import {
    ChartState, defaultState, HOUR, MarkerMode, MAX_COMPARISONS, newPenId, nextColor, normalizeState, Note, penDash,
    PenState, PenStyle, sameChart
} from '../chart/state';
import {
    emptyHistory, goToNow, pan, parseSpan, pickRange, popHistory, pushHistory, RangeHistory, restore, setLive, setRange,
    shiftHalf, zoom, zoomOut
} from '../chart/timeModel';
import { followClock, RangeExpr, rangeLabel, resolveRange, spanWords } from '../chart/timeRange';
import { boxLines, layoutLabels, TRACE_BOX_H, TRACE_BOX_H2 } from '../chart/traceLayout';
import { decodeState, encodeState, linkHash, stateOf, withStateInHash } from '../chart/urlState';
import {
    Clip, clipOf, clipShown, followTime, fullTime, joinPlan, RangeSource, rangeSources, SharedTime, SyncMember, syncGroups, timeKey, tracesKey
} from '../chart/sync';
import { UrlKeyClaimant, urlKeys } from '../chart/urlKeys';
import { ChartCanvas, NoteFlag, TraceView } from './ChartCanvas';
import { Legend, LegendMode, LegendPen, Readout, ReadoutRow, Swatch } from './Legend';
import { CalcDialog, CalcValues, CompareDialog, ConfirmDialog, NoteDialog, NotePen, SaveDialog, SaveMode, SaveValues } from './Dialogs';
import { ExportTooLarge, runExport } from './exporter';
import { GatewayError, PowerChartDelegate } from './gateway';
import { PowerChartProps, readProps } from './props';
import { BoundRow, ChartSummary, NoteRow, PenRow, plural, SidePanel, Tab, TagNode, TagNodeInfo } from './SidePanel';
import { PlotLayout, Toolbar } from './Toolbar';
import { ChartSettings } from './ChartSettings';
import { PenEditor } from './PenEditor';
import { editorBox, stepPen } from '../chart/editor';

// Must match PowerChartUltraModule.COMPONENT_ID on the Java side.
export const COMPONENT_TYPE = 'mustrysolutions.powerchartultra.chart';

interface ConfigInfo {
    name: string;
    exists: boolean;
    savesCharts: boolean;
    problem?: string;
    /** The configuration's limits; null: no limit. */
    maxPens: number | null;
    maxRangeMs: number | null;
    maxExportPoints: number | null;
    alarms: boolean;
    /** State colours for every chart of the configuration, as "Cleaning = #2f6fb0" lines. */
    stateColors?: string[];
}

interface Me extends UserInfo {
    /** May add, change and remove notes on the pens' tags (historian annotations). */
    canNote?: boolean;
    /** Every role of the user's user source, to share with. */
    sourceRoles?: string[];
    /** May star charts: signed in, with a chart database. */
    canStar?: boolean;
    userName: string;
    displayName: string;
    roles: string[];
}

interface SavedChart {
    id: string;
    title: string;
    folder: string;
    visibility: 'private' | 'everyone' | 'roles';
    roles: string[];
    owner: string;
    mine: boolean;
    canEdit: boolean;
    canShare: boolean;
    revision: number;
    /** The session user starred it. */
    starred: boolean;
    /** How many people starred it: a shared chart only, else null. */
    stars: number | null;
    state: ChartState;
}

/** A pen's reading at a time, as the trace boxes and the phone readout say it. */
interface Reading {
    s: Sample | null;
    text: string;
    muted: boolean;
    held: boolean;
    /** Before the value: what it is (a bar: "sum of 08:00 to 09:00"). */
    word?: string;
    /**
     * What a phone's readout says on a line under the value, as touch has no tooltip: a bar's
     * aggregation, period and whether the period reaches beyond the view.
     */
    detail?: string;
    note: string;
    color: string;
    y?: number;
    /** Beyond a limit: its mark (▲ above, ▼ below), level name, colour and the words for a tooltip. */
    limit?: { mark: string; name: string; color: string; words: string };
}

/**
 * Below this width (px) the side panel starts closed: it would be a drawer over the chart, or leave
 * the chart too little room beside it.
 */
const PANEL_DOCKS = 900;

/** What is known about a reading, in one bracket: " (uncertain, interpolated)". */
const marks = (list: Array<string | false | null | undefined>): string => {
    const m = list.filter((x): x is string => !!x);
    return m.length ? ` (${m.join(', ')})` : '';
};

/** An editor: a sheet beside the chart (the whole component on a phone), not a dialog over it. */
type Editor =
    | { kind: 'pen'; id: string }
    | { kind: 'settings' }
    // (Opened from another editor: closing it goes back there.)
    | { kind: 'calc'; editId: string | null; back?: Editor }
    | { kind: 'compare'; back?: Editor };

type Dialog =
    | Editor
    | { kind: 'save'; mode: SaveMode }
    | { kind: 'delete' }
    | { kind: 'revert' }
    | { kind: 'note'; t: number; edit?: HistorianNote; penId?: string };

const EDITORS = new Set<Dialog['kind']>(['pen', 'settings', 'calc', 'compare']);
const isEditor = (d: Dialog | null): d is Editor => !!d && EDITORS.has(d.kind);

/** A note in the historian (an annotation on a pen's tag), as the gateway reads it. */
export interface HistorianNote {
    id: string;
    path: string;
    type: string;
    time: number;
    endTime?: number;
    text: string;
}

/** One comparison's read of the earlier history. */
interface CompareRead {
    /** The comparison's key. */
    key: string;
    /** What it was read for (see compareKeyOf). */
    readKey: string;
    seq: number;
    shift: number;
    cover: { start: number; end: number; aggregated: boolean; width: number };
    buffer: Record<string, PenData>;
    errors: string[];
}

/** A tag's limits as read for the chart: the levels its alarms give, its engineering range, whether it has more alarms than were read. */
interface TagLimitsRead {
    levels: TagNodeInfo['limits'];
    eng?: { low: number; high: number };
    truncated?: boolean;
}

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
    /** Tag pens' earlier data per comparison (by its key), then per pen. */
    compare: Record<string, Record<string, PenData>>;
    /** The compareTo prop's times as offsets from the chart's start when they were applied. */
    bindingShifts: number[];
    loading: number;
    loaded: Loaded | null;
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
    panMode: boolean;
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
    /** Per chart, a star change on its way to the gateway or refused by it (said at the star). */
    starStatus: Record<string, StarStatus>;
    exporting: string | null;
    /** Notes from the pens' historians in the visible range. */
    hnotes: HistorianNote[];
    /** Why notes could not be read, per pen path or for all. */
    notesError: string | null;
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
    /** A comparison tapped (or clicked) in the legend's head: forward until tapped again. */
    cmpPinned: number | null;
    /** On a phone, the pinned trace the readout shows (else the newest). */
    readoutPin?: number;
    /** The component's own size and its plot area's (the legend's width and rows follow them). */
    rootSize: { w: number; h: number };
    areaSize: { w: number; h: number };
    /** A click adds a trace instead of moving it (the View menu; Alt-click does it at any time). */
    multiPin: boolean;
}

const ANON: Me = { authenticated: false, canSave: false, canShare: false, isAdmin: false, userName: '', displayName: '', roles: [] };
const DEFAULT_MAX_RANGE = 366 * 24 * HOUR;
/** The scope of sync groups and URL keys for a chart that cannot say which page it is on. */
const NO_PAGE = {};

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

/** Base of this project's pages in the address bar, such as /data/perspective/client/demo. */
function projectBase(): string | null {
    const m = /^(.*\/data\/perspective\/client\/[^/]+)/.exec(window.location.pathname);
    return m ? m[1] : null;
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
    private querySeq = 0;
    private queryTimer = 0;
    private urlTimer = 0;
    private urlPending = false;
    private urlAt = 0;
    private outputTimer = 0;
    private ticker = 0;
    private liveKey = '';
    private queryKey = '';
    private mounted = false;
    private boundCache: { raw: unknown; pens: BoundPenDef[] } = { raw: undefined, pens: [] };
    private calcCache: { key: unknown[]; result: Record<string, PenResult> } = { key: [], result: {} };
    /** The layout the chart last picked by itself, and when a pen was last added (see announceAutoStack). */
    private lastAutoStacked: 'narrow' | 'many' | undefined;
    private penAddedAt = 0;
    private optionCache: { key: unknown[]; option: Record<string, unknown> | null; layout: AxisLayout | null;
        geometry: Geometry | null; autoStacked?: 'narrow' | 'many' } = { key: [], option: null, layout: null, geometry: null };
    private dragAxisStart: Record<string, { min: number; max: number }> = {};
    private panStart: ChartState | null = null;

    constructor(props: ComponentProps<PowerChartProps>) {
        super(props);
        const now = Date.now();
        this.state = {
            phase: 'starting', failure: null, user: ANON, config: null, chart: this.initialChart(now), saved: null,
            notice: null, toast: null, data: {}, barData: {}, compare: {}, bindingShifts: [], loading: 0, loaded: null, tagInfo: {}, tagLimits: {}, alarms: [],
            alarmError: null, alarmsTruncated: false, history: emptyHistory(), hoverT: null, groupHoverT: null, size: { w: 800, h: 400 },
            panelOpen: props.props.panel.open, tab: props.props.readOnly ? 'pens' : 'tags', panMode: false, noteMode: false,
            dialog: null, dialogBusy: false, dialogError: null, charts: null, chartsError: null, favourites: null, favouritesProblem: null, starStatus: {}, exporting: null,
            hnotes: [], notesError: null, showNotes: true, dropping: false, alarmList: false, cmpList: false, flashPen: null, pointPen: null, cmpPinned: null, multiPin: false,
            rootSize: { w: 0, h: 0 }, areaSize: { w: 0, h: 0 }
        };
    }

    // ----- lifecycle -----

    componentDidMount(): void {
        this.mounted = true;
        // A range that ends later than now (Today, This week) is read again every 30 seconds, so
        // its latest values grow with the day without following the clock as Live does.
        this.futureTicker = window.setInterval(() => {
            const c = this.state.chart;
            // Bars per period: the newest period grows, read again every 30 seconds while it does.
            if (this.mounted && (c.live || c.end > Date.now()) && Date.now() - this.barsAt >= 30_000) this.scheduleBars(true);
            if (!this.mounted || c.live || c.end <= Date.now() || this.state.loading > 0) return;
            if (Date.now() - (this.state.loaded?.asOf ?? 0) >= 30_000) this.scheduleQuery(true);
        }, 5_000);
        // Limits read from a tag follow it: its alarm setpoints and engineering range are read
        // again every 15 seconds while a pen shows them (see refreshLimits).
        this.limitsTicker = window.setInterval(() => this.refreshLimits(), 15_000);
        // Back in the window: whether the saved chart on screen is still there (one read, at most
        // every 30 seconds; no polling while the user is elsewhere).
        window.addEventListener('focus', this.onWindowFocus);
        const d = this.props.store.delegate;
        if (d instanceof PowerChartDelegate) {
            this.delegate = d;
            this.unsubscribe.push(d.onLive((s, g, r, f) => this.onLive(s, g, r, f)), d.onSeries((seq, key, s) => this.onSeries(seq, key, s)));
        }
        window.addEventListener('hashchange', this.onHashChange);
        window.addEventListener('popstate', this.onPopState);
        window.addEventListener('pagehide', this.flushUrl);
        this.claimUrl();
        this.start();
    }

    /**
     * Browser Back or Forward to an address this component made (New, Open, Save): the chart
     * of that address comes back on screen, its access checked again.
     */
    private onPopState = () => {
        // (A chart out of the URL never changed the address, so going back through it is not its own.)
        if (!this.mounted || this.state.phase !== 'ready' || this.isDesigner() || this.urlShared()) return;
        const id = this.chartIdOfPath(window.location.pathname);
        if (id === undefined) return; // not an address of this project
        const encoded = this.urlOn() ? stateOf(window.location.hash, this.props.props.urlKey) : undefined;
        const shown = this.state.saved?.id ?? this.routeId ?? null;
        // Nothing to do when the address shows what is on screen already.
        if (id === shown && (encoded ?? null) === this.lastHash) return;
        const d = encoded ? decodeState(encoded, Date.now()) : null;
        this.lastHash = encoded ?? null;
        if (id) {
            // A saved chart, again with its access checked: with the link's state, or as saved.
            this.routeId = id;
            this.openChart(id, false, d && d.ok ? d.state : null);
        } else {
            this.newChart(false, false);
            if (d && d.ok) {
                this.fromLink = true;
                this.setState({ chart: d.state, history: emptyHistory(d.state) });
                this.afterChartChange(d.state, false);
            }
        }
    };

    /** The saved chart id of one of this chart's page addresses, null for the new-chart page. */
    private chartIdOfPath(pathname: string): string | null | undefined {
        const base = projectBase();
        if (!base || !pathname.startsWith(base)) return undefined;
        const rest = pathname.slice(base.length);
        const norm = (x: string) => (x.startsWith('/') ? x : `/${x}`);
        const p = this.props.props;
        if (p.chartUrl && p.chartUrl.includes('{chartId}')) {
            const [pre, post] = norm(p.chartUrl).split('{chartId}');
            if (rest.startsWith(pre) && rest.endsWith(post) && rest.length > pre.length + post.length) {
                try {
                    return decodeURIComponent(rest.slice(pre.length, rest.length - post.length));
                } catch {
                    return undefined; // a damaged address
                }
            }
        }
        // Any other address of the project where this chart still stands (its new-chart page,
        // or a landing page showing the same view) has no saved chart.
        return null;
    }

    /** A link pasted into the same tab only changes the hash: apply its chart. */
    private onHashChange = () => {
        if (!this.mounted || this.state.phase !== 'ready' || !this.urlOn() || this.isDesigner()) return;
        const encoded = stateOf(window.location.hash, this.props.props.urlKey);
        if (!encoded || encoded === this.lastHash) return;
        const d = decodeState(encoded, Date.now());
        if (!d.ok) {
            this.setState({ notice: { kind: 'error', text: d.reason === 'newer'
                ? 'This link was made by a newer version of PowerChart Ultra and cannot be opened here.'
                : 'The chart in this link could not be read.' } });
            return;
        }
        this.lastHash = encoded;
        this.fromLink = true;
        // On a saved chart's page the state applies only once its access is checked again.
        const chartId = this.state.saved?.id ?? this.routeId;
        if (chartId) {
            this.openChart(chartId, false, d.state);
            return;
        }
        this.chartGen++;
        const linked = this.withExpr(d.state, Date.now());
        this.setState({ chart: linked, history: emptyHistory(linked), data: {}, compare: {}, loaded: null, notice: null });
        this.afterChartChange(linked);
    };

    private lastHash: string | null = null;
    /** Bound pen ids seen so far: one that appears later and is marked visible joins the chart. */
    private knownBound = new Set<string>();
    /** The chart on screen came from a link's state, which lists its pens itself. */
    private fromLink = false;
    /**
     * The saved chart id of the address on screen. Perspective can keep the bound chartId
     * of an earlier page after the component changed the address (New, Delete), so the
     * component keeps its own.
     */
    private routeId: string | null = null;
    /** The default chart shown after a denied link: not written to the address. */
    private urlHold: ChartState | null = null;

    // ----- sizes and labels for the legend -----

    private areaObserver: ResizeObserver | null = null;
    private area: HTMLDivElement | null = null;

    /** The plot area, observed: the legend's width and rows follow it and the component's size. */
    private setArea = (el: HTMLDivElement | null) => {
        if (el === this.area) return;
        this.areaObserver?.disconnect();
        this.area = el;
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
            boundName: p.kind === 'bound' ? bound.find((b) => b.id === p.ref)?.name : undefined })), (ref) => this.resolvePen(chart.pens, ref)?.id);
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
        window.removeEventListener('focus', this.onWindowFocus);
        this.leaveGroup();
        this.releaseUrl();
        window.removeEventListener('hashchange', this.onHashChange);
        window.removeEventListener('popstate', this.onPopState);
        window.removeEventListener('pagehide', this.flushUrl);
        this.unsubscribe.forEach((u) => u());
        window.clearTimeout(this.queryTimer);
        window.clearTimeout(this.urlTimer);
        window.clearTimeout(this.outputTimer);
        window.clearInterval(this.ticker);
        window.clearInterval(this.alarmTicker);
        window.clearInterval(this.notesTicker);
        window.clearInterval(this.futureTicker);
        window.clearInterval(this.limitsTicker);
        window.clearTimeout(this.barsTimer);
        this.areaObserver?.disconnect();
        if (this.liveRetry) clearTimeout(this.liveRetry);
        if (this.liveKey) {
            this.request('live', { gen: this.nextLiveGen(), pens: [] }).catch(() => undefined);
        }
    }

    /**
     * The saved chart the page asks for. Perspective keeps a page parameter when the chart
     * itself changed the address (after Delete or New the address says /trends while the
     * parameter still holds the old id): a parameter the address does not show is stale.
     * An address on the saved-chart route (chartUrl) names its chart itself: for a chart that is
     * given a saved chart and keeps the address, that id counts, also when a new page load first
     * hands over an earlier page's parameter.
     */
    private requestedChartId(): string {
        const id = this.props.props.chartId;
        if (!id || this.isDesigner()) return id;
        const inPath = this.urlShared() ? null : this.chartIdOfPath(window.location.pathname);
        if (inPath) return inPath;
        const own = this.chartPath(id);
        const fresh = this.chartPath(null);
        return own && fresh && window.location.pathname !== own && window.location.pathname === fresh ? '' : id;
    }

    componentDidUpdate(prev: ComponentProps<PowerChartProps>, prevState: State): void {
        this.applyFocusIntent();
        this.announceAutoStack();
        const p = this.props.props;
        if (prev.props.chartId !== p.chartId) {
            this.routeId = this.requestedChartId() || null;
            // (While starting, start() opens the chart asked for once it is ready, see there.)
        }
        if (prev.props.chartId !== p.chartId && this.state.phase === 'ready') {
            const id = this.requestedChartId();
            if (id) this.openChart(id, false);
            else if (this.state.saved) this.newChart(false);
        }
        if (prev.props.configuration !== p.configuration && this.state.phase === 'ready') {
            // What was read about tags under the old configuration is dropped, replies on their way too:
            // the new one may allow other tags and historians.
            this.tagOrder.reset();
            this.tagAsking.clear();
            this.setState({ tagInfo: {}, tagLimits: {} }, () => this.start());
            return;
        }
        if (prev.props.boundPens !== p.boundPens) this.addLateBoundPens();
        // (A tag pen's settings opened: its Limits section says what the tag's alarms give, so they are read.)
        const pd = this.state.dialog;
        const qd = prevState.dialog;
        if (pd && pd.kind === 'pen' && this.state.phase === 'ready' && !(qd && qd.kind === 'pen' && qd.id === pd.id)) {
            this.refreshTagInfo(this.state.chart);
        }
        if (prev.props.urlKey !== p.urlKey || prev.props.urlState !== p.urlState) this.claimUrl();
        this.followRange();
        if (this.state.phase !== 'ready') return;
        if (prevState.phase !== 'ready' || prev.props.syncGroup !== p.syncGroup) this.joinGroup();
        else this.shareWithGroup();
        if (prevState.phase === 'ready') this.reflectRange(prevState.chart);
        const chart = this.state.chart;
        if (JSON.stringify(prev.props.compareTo ?? null) !== JSON.stringify(p.compareTo ?? null)) this.applyCompareTo(chart);
        const keys = new Set(this.comparisons().map((c) => c.key));
        if (Object.keys(this.state.compare).some((k) => !keys.has(k))) {
            // Earlier values of a comparison that was removed are not shown under another one's label.
            this.setState((st) => ({ compare: Object.fromEntries(Object.entries(st.compare).filter(([k]) => keys.has(k))) }));
        }
        if (prevState.chart.alarms !== chart.alarms) {
            // The overlay reads alarms only: no history read for it.
            this.refreshAlarms();
            this.syncTicker();
            this.syncNotesTicker();
        }
        if (prevState.chart.live && !chart.live) {
            // Live values stop: what is on screen stays as it is (it reached the frozen end
            // through live values, which a history read could not yet have), and going live
            // again reads the gap.
            this.liveBreaks++;
            const l = this.state.loaded;
            this.frozenEnd = Math.min(chart.end, Date.now());
            if (l) {
                const frozen = { ...l, live: false, coveredUntil: Math.max(l.coveredUntil ?? l.end, this.frozenEnd) };
                // Seen by the query check below at once, before the state update lands.
                this.loadedNow = frozen;
                this.setState({ loaded: frozen });
            }
            if (this.inFlight) this.inFlight = { ...this.inFlight, live: false, coveredUntil: this.frozenEnd };
        }
        if (prevState.chart !== chart || prevState.size.w !== this.state.size.w) {
            this.scheduleQuery(false);
            this.scheduleBars(false);
            this.syncLive();
            this.syncTicker();
            this.syncNotesTicker();
            this.scheduleUrl();
            this.scheduleOutput();
        }
        if (prevState.saved !== this.state.saved) {
            this.scheduleOutput();
            this.scheduleUrl();
        }
        if (prevState.bindingShifts !== this.state.bindingShifts && prevState.chart === chart) {
            // The view's comparisons changed: read them, and tell bound pens how far back to read.
            this.scheduleQuery(false);
            this.scheduleOutput();
        }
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
        // (Before the configuration is read: the usual year; a configuration without a limit: none.)
        const c = this.state.config;
        return !c ? DEFAULT_MAX_RANGE : c.maxRangeMs ?? Infinity;
    }

    private isDesigner(): boolean {
        try {
            return !!(this.props.store as unknown as { view: { page: { parent: { isDesigner: boolean } } } }).view.page.parent.isDesigner;
        } catch {
            return false;
        }
    }

    /** The chart from props.initial: tag pens and span. */
    private initialChart(now: number, maxPens = this.state?.config?.maxPens ?? Infinity): ChartState {
        const init = this.props.props.initial;
        const spanMs = parseSpan(init.span);
        const base = defaultState(now, Number.isFinite(spanMs) ? spanMs : 8 * HOUR);
        const pens: PenState[] = [];
        for (const ip of init.pens) {
            if (!ip || typeof ip.path !== 'string' || !ip.path) continue;
            const limits = limitsOf(ip.limits);
            pens.push({ id: newPenId(pens), kind: 'tag', path: ip.path, name: ip.name || undefined, unit: ip.unit || undefined,
                format: ip.format || undefined, color: ip.color || nextColor(pens), visible: true, axis: 'auto', line: 'linear',
                ...(limits && !limits.off ? { limits } : {}) });
        }
        // Bound pens marked visible start on the chart, within the pen limit (and ones whose
        // binding answers later join it then, see componentDidUpdate).
        const max = maxPens;
        for (const b of this.boundPens()) {
            this.knownBound.add(b.id);
            if (b.visible && pens.length < max) {
                pens.push({ id: newPenId(pens), kind: 'bound', ref: b.id, color: b.color || nextColor(pens), visible: true,
                    axis: 'auto', line: b.discrete ? 'step' : 'linear' });
            }
        }
        return { ...base, pens, live: init.live, stacked: init.stacked };
    }

    private async start(): Promise<void> {
        let maxPens = Infinity;
        try {
            const init = await this.request<{ user: Me; configuration: ConfigInfo }>('init');
            if (!this.mounted) return;
            const config = init.configuration;
            maxPens = config.maxPens ?? Infinity;
            const notice: Notice | null = !config.exists || config.problem
                ? { kind: 'error', text: config.problem ?? `No configuration named '${config.name}'.` } : null;
            this.setState({ user: init.user, config, notice });
        } catch (e) {
            if (!this.mounted) return;
            this.setState({ phase: 'failed', failure: errorText(e) });
            return;
        }
        const now = Date.now();
        // The page's own chart again, now that the pen limit is known (on the first start
        // only: a later configuration change keeps the chart on screen).
        let chart = this.state.phase === 'starting' ? this.initialChart(now, maxPens) : this.state.chart;
        let notice = this.state.notice;
        const hash = this.urlOn() && !this.isDesigner() ? stateOf(window.location.hash, this.props.props.urlKey) : undefined;
        let fromUrl: ChartState | null = null;
        if (hash) {
            const d = decodeState(hash, now);
            if (d.ok) {
                fromUrl = this.withExpr(d.state, now);
                this.fromLink = true;
            } else {
                notice = { kind: 'error', text: d.reason === 'newer'
                    ? 'This link was made by a newer version of PowerChart Ultra and cannot be opened here.'
                    : 'The chart in this link could not be read.' };
            }
        }
        const chartId = this.requestedChartId();
        this.routeId = chartId || null;
        if (chartId) {
            // A saved chart's page shows nothing of the link's state until access is confirmed.
            this.setState({ notice });
            await this.openChart(chartId, false, fromUrl);
            if (!this.mounted) return;
            this.setState({ phase: 'ready' });
        } else {
            this.setState({ phase: 'ready', chart: fromUrl ?? chart, notice, history: emptyHistory(fromUrl ?? chart) });
            chart = fromUrl ?? chart;
            this.applyCompareTo(chart);
            this.refreshTagInfo(chart);
            this.scheduleQuery(true);
            this.syncLive();
            this.syncTicker();
            this.syncNotesTicker();
            this.scheduleOutput();
        }
        // The page asked for another chart while this one started (its chartId changed then,
        // which componentDidUpdate leaves to here): that one opens instead.
        const asked = this.requestedChartId();
        if (asked !== chartId) {
            if (asked) this.openChart(asked, false);
            else this.newChart(false);
        }
        if (this.state.config?.savesCharts) {
            this.loadCharts();
        }
        // (Once the user and configuration from init are in the state: React applies them later.)
        this.setState({}, () => {
            if (this.mounted && this.state.config?.savesCharts) this.replayStars();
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

    private boundNotes(): Note[] {
        const raw = this.props.props.annotations;
        if (!Array.isArray(raw)) return [];
        const out: Note[] = [];
        raw.forEach((a, i) => {
            if (!a || typeof a !== 'object') return;
            const o = a as Record<string, unknown>;
            const t = parseTime(o.time);
            if (t === null) return;
            const t2 = parseTime(o.endTime);
            out.push({ id: `bound${i}`, t, t2: t2 !== null && t2 > t ? t2 : undefined, text: String(o.text ?? ''),
                color: typeof o.color === 'string' ? o.color : undefined });
        });
        return out;
    }

    private penDataCache: { key: unknown[]; value: Record<string, PenResult> } = { key: [], value: {} };
    /** Which range-bound pens are behind the range (part of the calculation cache key). */
    private boundBehind = '';

    /** Data per pen id: tag pens from the gateway, bound pens from props, calculated here. */
    private penData(): Record<string, PenResult> {
        const chart = this.state.chart;
        // Whether each range-bound pen is behind the visible range is part of what is shown.
        const wanted = this.coverWanted(chart) - 1000;
        const behind = this.boundPens().map((b) => (!b.covers ? 0 : b.covers.start > chart.start + 1000 || b.covers.end < chart.start ? 1
            : b.covers.end < wanted ? 2 : 0)).join('');
        this.boundBehind = behind;
        const key = [chart.pens, this.state.data, this.boundPens(), behind, this.state.barData];
        if (key.every((k, i) => k === this.penDataCache.key[i])) {
            return this.penDataCache.value;
        }
        const value = this.computePenData();
        this.penDataCache = { key, value };
        return value;
    }

    private computePenData(): Record<string, PenResult> {
        const chart = this.state.chart;
        const bound = this.boundPens();
        const out: Record<string, PenResult> = {};
        for (const p of chart.pens) {
            if (p.kind === 'tag') {
                // (Shown as one bar per period: the bars, once read for its setting; nothing until then.)
                const spec = this.barsKeyOf(p);
                const b = spec ? this.state.barData[p.id] : undefined;
                const r = spec ? (b && b.spec === spec ? b : {}) : this.state.data[p.id];
                if (r) out[p.id] = r;
            } else if (p.kind === 'bound') {
                const b = bound.find((x) => x.id === p.ref);
                // A binding that says its rows are for another range (it has not caught up with
                // a move yet) shows nothing for now rather than old readings.
                const behind = b?.covers && (b.covers.start > chart.start + 1000 || b.covers.end < chart.start);
                out[p.id] = !b ? { error: { code: 'notFound', message: `No bound pen '${p.ref}' in props.boundPens.` } }
                    : behind ? {} : { data: b.covers ? this.withinCover(b.data, b.covers.end, chart) : b.data };
            }
        }
        const calcs = chart.pens.filter((p) => p.kind === 'calc');
        if (!calcs.length) return out;
        const key = [chart.pens, this.state.data, bound, this.boundBehind];
        if (key.every((k, i) => k === this.calcCache.key[i])) {
            return { ...out, ...this.calcCache.result };
        }
        const result = this.evaluateCalcs(chart.pens, out);
        this.calcCache = { key, result };
        return { ...out, ...result };
    }

    private comparisonCache: { key: unknown[]; value: Comparison[] } = { key: [], value: [] };

    /** The chart's comparisons: its preset, the times typed, those the view binds (at most four). */
    private comparisons(chart = this.state.chart): Comparison[] {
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

    private compareCache: { key: unknown[]; value: Record<string, CompareCurve[]> } = { key: [], value: {} };

    /**
     * The comparison curves per pen, one per comparison: tag pens read that much earlier,
     * bound pens their own rows moved forward, calculated pens calculated over their inputs'
     * comparison curves. The same rules for every comparison.
     */
    private compareData(): Record<string, CompareCurve[]> {
        const chart = this.state.chart;
        const list = this.comparisons();
        const key = [chart.pens, list, this.state.compare, this.boundPens(), this.tz, chart.start, chart.end];
        if (key.every((k, i) => k === this.compareCache.key[i])) {
            return this.compareCache.value;
        }
        const value: Record<string, CompareCurve[]> = {};
        const bound = this.boundPens();
        for (const cmp of list) {
            const shift = cmp.shift;
            const read = this.state.compare[cmp.key] ?? {};
            const inputs: Record<string, PenResult> = {};
            for (const p of chart.pens) {
                if (p.kind === 'tag' && read[p.id]) {
                    inputs[p.id] = { data: read[p.id] };
                } else if (p.kind === 'bound') {
                    // Only the binding's rows of the earlier period: never today's rows moved
                    // into view. A binding that says it does not cover that period has none.
                    const b = bound.find((x) => x.id === p.ref);
                    const a = chart.start - shift;
                    const e = chart.end - shift;
                    // The part of the earlier period the binding covers (it may trail the newest
                    // part between output writes): drawn up to there, not held beyond it.
                    const coverEnd = b?.covers ? Math.min(e, b.covers.end) : e;
                    if (b && (!b.covers || b.covers.start <= a + 1000) && coverEnd > a) {
                        // The earlier period's rows, with the row before it (a step or a
                        // sparse line holds its value from there, as the chart itself draws
                        // it) and, for a line, the row after it (the values in between); no
                        // further than the binding covers.
                        const held = this.penDiscrete(p) || p.line === 'step';
                        const earlier = held ? sliceData(b.data, a, coverEnd, true) : sliceBracketed(b.data, a, coverEnd);
                        if (earlier.t.length) {
                            const moved = shiftForward(earlier, shift);
                            inputs[p.id] = { data: coverEnd < e ? { ...moved, heldUntil: coverEnd + shift } : moved };
                        }
                    }
                }
            }
            const calcs = chart.pens.some((p) => p.kind === 'calc') ? this.evaluateCalcs(chart.pens, inputs) : {};
            for (const [id, r] of Object.entries({ ...inputs, ...calcs })) {
                if (r.data) (value[id] ??= []).push({ index: cmp.index, label: cmp.label, tag: cmp.tag, data: r.data, shift: cmp.shift, source: cmp.source });
            }
        }
        this.compareCache = { key, value };
        return value;
    }

    /**
     * A range-bound pen's rows up to the end its binding covers, then a blank: its last value
     * is not held across time the binding has not answered for yet.
     */
    private withinCover(d: PenData, coverEnd: number, chart: ChartState): PenData {
        if (coverEnd >= this.coverWanted(chart) - 1000 || !d.t.length) return d;
        // (The row after stays, for the line up to the cover end; it is drawn only to there.)
        return { ...sliceBracketed(d, -Infinity, coverEnd), heldUntil: coverEnd };
    }

    /**
     * The end a range-bound pen should cover now: the end the chart last asked for (a live
     * chart tells its bindings only every twentieth of its span, so "now" would always look
     * uncovered), or a fixed range's end.
     */
    private coverWanted(chart: ChartState): number {
        return chart.live ? (this.lastOutput?.end ?? chart.end) : chart.end;
    }

    private evaluateCalcs(pens: PenState[], inputs: Record<string, PenResult>): Record<string, PenResult> {
        const result: Record<string, PenResult> = {};
        const calcs = pens.filter((p) => p.kind === 'calc');
        const resolveId = (ref: string): PenState | undefined => this.resolvePen(pens, ref);
        const refsOf = (id: string) => {
            const p = pens.find((x) => x.id === id);
            try {
                return p?.expr ? references(parse(p.expr)).map((r) => resolveId(r)?.id ?? r) : [];
            } catch {
                return [];
            }
        };
        const { order, cyclic } = evaluationOrder(calcs.map((c) => c.id), refsOf);
        cyclic.forEach((id) => { result[id] = { error: { code: 'invalid', message: 'This expression refers to itself.' } }; });
        for (const id of order) {
            const pen = pens.find((p) => p.id === id)!;
            try {
                // A result is only as long as its inputs reach: the earliest time an input's
                // values are held to ends it too.
                let cut = Infinity;
                const raw = calculate(pen.expr ?? '', (ref) => {
                    const target = resolveId(ref);
                    if (!target) {
                        const many = pens.filter((p) => this.penName(p).toLowerCase() === ref.toLowerCase()).length > 1;
                        throw new CalcError(many ? `{${ref}} names more than one pen: use its id, such as {${pens.find((p) => this.penName(p).toLowerCase() === ref.toLowerCase())!.id}}.`
                            : ref.startsWith('#') ? `The pen it used ({${ref.slice(1)}}) is no longer on this chart.`
                                : `No pen {${ref}} on this chart.`);
                    }
                    const r = result[target.id] ?? inputs[target.id];
                    if (!r || !r.data) throw new CalcError(r?.error ? `{${ref}}: ${r.error.message}` : `{${ref}} has no data yet.`);
                    if (r.data.heldUntil !== undefined) cut = Math.min(cut, r.data.heldUntil);
                    return r.data;
                });
                // (The row after the cut stays, for the value up to it; reading and drawing
                // stop at the cut.)
                const data = Number.isFinite(cut) ? { ...sliceBracketed(raw, -Infinity, cut), heldUntil: cut } : raw;
                result[id] = { data };
            } catch (e) {
                result[id] = { error: { code: 'invalid', message: errorText(e) } };
            }
        }
        return result;
    }

    // ----- pen descriptions -----

    private info(p: PenState): TagNodeInfo | undefined {
        if (p.kind !== 'tag' || !p.path) return undefined;
        const i = this.state.tagInfo[p.path.toLowerCase()];
        return i && !('error' in i) ? i : undefined;
    }

    private penName(p: PenState): string {
        if (p.name) return p.name;
        if (p.kind === 'tag') return this.info(p)?.friendlyName || (p.path ?? '').split('/').pop() || p.path || p.id;
        if (p.kind === 'bound') return this.boundPens().find((b) => b.id === p.ref)?.name ?? p.ref ?? p.id;
        return p.expr ?? p.id;
    }

    private penUnit(p: PenState): string {
        if (p.unit !== undefined) return p.unit;
        if (p.kind === 'tag') return this.info(p)?.unit ?? '';
        if (p.kind === 'bound') return this.boundPens().find((b) => b.id === p.ref)?.unit ?? '';
        return '';
    }

    /**
     * The unit of what the chart shows of a pen: its own, except for bars per period whose values
     * have none (a count, a rate added up; see barUnit).
     */
    private shownUnit(p: PenState): string {
        const unit = this.penUnit(p);
        return p.bars && this.barsKeyOf(p) ? barUnit(unit, p.bars.value) : unit;
    }

    private penFormat(p: PenState): string {
        if (p.format) return p.format;
        if (p.kind === 'tag') return this.info(p)?.format ?? '';
        if (p.kind === 'bound') return this.boundPens().find((b) => b.id === p.ref)?.format ?? '';
        return '';
    }

    private penDiscrete(p: PenState): boolean {
        if (p.discrete !== undefined) return p.discrete;
        if (p.kind === 'tag') return this.info(p)?.discrete ?? false;
        if (p.kind === 'bound') return this.boundPens().find((b) => b.id === p.ref)?.discrete ?? false;
        return false;
    }

    private penStates(p: PenState): Record<string, string> | undefined {
        if (p.kind === 'bound') {
            const s = this.boundPens().find((b) => b.id === p.ref)?.states;
            return s && Object.keys(s).length ? s : undefined;
        }
        if (p.kind === 'tag' && this.info(p)?.dataType.startsWith('Boolean')) return { 0: 'False', 1: 'True' };
        return undefined;
    }

    /** The limits a pen's source offers: its tag's alarm setpoints and engineering range, or its binding's. */
    private penLimitSource(p: PenState): LimitSource | undefined {
        if (p.kind === 'bound') return this.boundPens().find((b) => b.id === p.ref)?.limits;
        if (p.kind !== 'tag' || !p.path) return undefined;
        const raw = this.state.tagInfo[p.path.toLowerCase()];
        // (A tag that could not be read offers nothing; one whose limits are not read yet is still undefined.)
        if (raw && 'error' in raw) return { levels: {} };
        const read = this.state.tagLimits[p.path.toLowerCase()];
        if (!this.info(p) || !read) return undefined;
        const levels: LimitSource['levels'] = {};
        for (const [k, v] of Object.entries(read.levels ?? {})) {
            if (v && typeof v.value === 'number') levels[k as LimitLevel] = { value: v.value, from: `alarm ${v.alarm}` };
        }
        return { levels, ...(read.eng ? { eng: read.eng } : {}), ...(read.truncated ? { truncated: true } : {}) };
    }

    /** A numeric pen's limits as set, whether or not they apply to how it is drawn (see penLimits); null when off. */
    private penLimitsSet(p: PenState): ResolvedLimits | null {
        if (this.penDiscrete(p)) return null;
        return resolveLimits(p.limits, this.penLimitSource(p), p.kind === 'bound');
    }

    /** Whether a pen's limits apply to it as drawn: not to bars of a count or a sum per period (other units). */
    private limitsApplyTo(p: PenState): boolean {
        return limitsApply(this.penStyle(p), this.barsKeyOf(p) ? p.bars : undefined);
    }

    /**
     * A numeric pen's limits as drawn, or null when it shows none. On a range reaching back more than
     * an hour, the levels read from a tag are its setpoints now, marked current.
     */
    private penLimits(p: PenState): ResolvedLimits | null {
        const r = this.limitsApplyTo(p) ? this.penLimitsSet(p) : null;
        return r && markCurrent(r, p.kind === 'tag', this.rangeCoversPast());
    }

    /** The chart's range holds samples from more than an hour ago (live or not): see coversPast. */
    private rangeCoversPast(): boolean {
        const c = this.state.chart;
        const now = Date.now();
        // (A live chart's range ends now: only its span counts.)
        return coversPast(c.live ? now - (c.end - c.start) : c.start, now);
    }

    /**
     * Whether a pen shows limits that come from its tag, so they are read (and read again while it is
     * on screen): a visible numeric tag pen whose limits apply to it as drawn, with a level that takes
     * the tag's value.
     */
    private followsTagLimits(p: PenState): boolean {
        return p.kind === 'tag' && !!p.path && p.visible && inheritsLevels(p.limits) && !this.penDiscrete(p) && this.limitsApplyTo(p);
    }

    /** Tags whose limits are wanted now: those pens follow, and the tag pen whose settings are open (its Limits section says what the tag offers). */
    private limitPaths(chart: ChartState): string[] {
        const d = this.state.dialog;
        const open = d && d.kind === 'pen' ? d.id : null;
        return chart.pens.filter((p) => p.kind === 'tag' && p.path && (this.followsTagLimits(p) || p.id === open)).map((p) => p.path!);
    }

    private penSource(p: PenState): string {
        if (p.kind === 'tag') return p.path ?? '';
        if (p.kind === 'bound') return `Bound: ${p.ref}`;
        // Pens in the expression by their labels, as in the legend: not by their ids or a tag's tooltip.
        const chart = this.state.chart;
        return `Calculated: ${exprLabel(p.expr ?? '', p.id, this.penLabels().labels, (ref) => this.resolvePen(chart.pens, ref)?.id)}`;
    }

    // ----- tag info, history, live -----

    /** Orders tag info replies per tag, so a slow older one never puts back what a newer one replaced. */
    private tagOrder = new ReplyOrder();
    /** Reads asked for and not answered yet ("info:" or "limits:" and the lower-case path), so they are not asked again meanwhile. */
    private tagAsking = new Set<string>();

    /**
     * Reads what the chart does not know yet about its tag pens: each tag's info, and the limits of
     * the tags in limitPaths. With `fresh` (paths whose limits are followed), those tags' limits are
     * read again from the tags.
     */
    private async refreshTagInfo(chart: ChartState, fresh?: string[]): Promise<void> {
        const low = (x: string) => x.toLowerCase();
        const known = (path: string) => this.state.tagInfo[low(path)];
        const failed = (path: string) => { const i = known(path); return !!i && 'error' in i; };
        const tags = chart.pens.filter((p) => p.kind === 'tag' && p.path).map((p) => p.path!);
        const infoPaths = fresh ?? tags.filter((x) => !known(x) && !this.tagAsking.has(`info:${low(x)}`));
        const limitPaths = fresh ?? this.limitPaths(chart).filter((x) => !this.state.tagLimits[low(x)] && !failed(x)
            && !this.tagAsking.has(`limits:${low(x)}`));
        const paths = [...new Map([...infoPaths, ...limitPaths].map((x) => [low(x), x])).values()];
        if (!paths.length) return;
        const asked = [...infoPaths.map((x) => `info:${low(x)}`), ...limitPaths.map((x) => `limits:${low(x)}`)];
        if (!fresh) asked.forEach((k) => this.tagAsking.add(k));
        const seq = this.tagOrder.issue();
        try {
            const r = await this.request<{ items: Record<string, TagNodeInfo & { error?: string; message?: string; limitsTruncated?: boolean }> }>(
                'tagInfo', fresh ? { paths, limits: limitPaths, fresh: true } : { paths, limits: limitPaths });
            if (!this.mounted) return;
            // Each tag's reply only when no later read's reply for it is in yet (decided here, in the
            // order replies land), merged into the latest state.
            const infos: Record<string, TagNodeInfo | { error: string }> = {};
            const limits: Record<string, TagLimitsRead> = {};
            for (const [path, i] of Object.entries(r.items)) {
                const k = low(path);
                if (this.tagOrder.accept(`info:${k}`, seq)) {
                    if (i.error) infos[k] = { error: i.message ?? i.error };
                    else {
                        const { limits: _l, limitsTruncated: _t, ...basic } = i;
                        void _l;
                        void _t;
                        infos[k] = basic;
                    }
                }
                if (!i.error && i.limits !== undefined && this.tagOrder.accept(`limits:${k}`, seq)) {
                    limits[k] = { levels: i.limits, ...(i.eng ? { eng: i.eng } : {}), ...(i.limitsTruncated ? { truncated: true } : {}) };
                }
            }
            this.setState((s) => {
                const tagInfo = { ...s.tagInfo };
                const tagLimits = { ...s.tagLimits };
                let changed = false;
                // (A read again that says the same keeps the info as it was, so nothing redraws.)
                for (const [k, v] of Object.entries(infos)) {
                    if (JSON.stringify(tagInfo[k]) === JSON.stringify(v)) continue;
                    tagInfo[k] = v;
                    changed = true;
                }
                for (const [k, v] of Object.entries(limits)) {
                    if (JSON.stringify(tagLimits[k]) === JSON.stringify(v)) continue;
                    tagLimits[k] = v;
                    changed = true;
                }
                return changed ? { tagInfo, tagLimits } : null;
            });
        } catch {
            // Pens still show with their path; history requests report their own errors.
        } finally {
            asked.forEach((k) => this.tagAsking.delete(k));
        }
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
        const list = paths ?? chart.pens.filter((p) => this.followsTagLimits(p)).map((p) => p.path!);
        if (list.length) this.refreshTagInfo(chart, [...new Set(list)]);
    };

    /** Tag pens whose data is needed: visible ones, and inputs of visible calculated pens. */
    private neededTagPens(chart: ChartState): PenState[] {
        const needed = new Set<string>();
        const visit = (p: PenState, depth: number) => {
            if (depth > 20 || needed.has(p.id)) return;
            needed.add(p.id);
            if (p.kind === 'calc' && p.expr) {
                try {
                    for (const ref of references(parse(p.expr))) {
                        const t = this.resolvePen(chart.pens, ref);
                        if (t) visit(t, depth + 1);
                    }
                } catch {
                    // An invalid expression needs nothing.
                }
            }
        };
        chart.pens.filter((p) => p.visible).forEach((p) => visit(p, 0));
        return chart.pens.filter((p) => p.kind === 'tag' && needed.has(p.id));
    }

    /** A tag pen shown as one bar per period: what its bars are read for (else null). */
    private barsKeyOf(p: PenState): string | null {
        if (p.kind !== 'tag' || !p.path || !p.bars || this.penStyle(p) !== 'bar' || this.penDiscrete(p)) return null;
        return JSON.stringify([p.path, p.bars, this.tz]);
    }

    private barsTimer = 0;
    private barsSeq = 0;
    /** When bars were last read, and the range they cover. */
    private barsAt = 0;
    private barsCover: { start: number; end: number; key: string } | null = null;

    /**
     * Bars per period are read on their own (the gateway sums, averages ... per period), when
     * a pen's setting changes, when the range leaves what was read, and every 30 seconds while
     * the newest period still grows (live, or a range ending later than now).
     */
    private scheduleBars(force: boolean) {
        const chart = this.state.chart;
        const pens = chart.pens.filter((p) => this.barsKeyOf(p) !== null);
        const key = JSON.stringify(pens.map((p) => [p.id, this.barsKeyOf(p)]));
        if (!pens.length) {
            this.barsCover = null;
            if (Object.keys(this.state.barData).length) this.setState({ barData: {} });
            return;
        }
        const end = chart.live ? Date.now() : Math.min(chart.end, Date.now());
        const c = this.barsCover;
        // (A live chart's end moves all the time: within 30 seconds of what was read counts as read.)
        if (!force && c && c.key === key && chart.start >= c.start && end <= c.end + (chart.live ? 30_000 : 1)) return;
        window.clearTimeout(this.barsTimer);
        this.barsTimer = window.setTimeout(() => this.queryBars(), force ? 0 : 200);
    }

    private async queryBars(): Promise<void> {
        const chart = this.state.chart;
        const pens = chart.pens.filter((p) => this.barsKeyOf(p) !== null);
        if (!pens.length) return;
        const seq = ++this.barsSeq;
        const start = chart.start;
        const end = chart.live ? Date.now() : Math.min(chart.end, Date.now());
        const key = JSON.stringify(pens.map((p) => [p.id, this.barsKeyOf(p)]));
        const specs = Object.fromEntries(pens.map((p) => [p.id, this.barsKeyOf(p)!]));
        this.barsAt = Date.now();
        this.barsCover = { start, end, key };
        try {
            const res = await this.request('bars', {
                start, end, tz: this.tz,
                pens: pens.map((p) => ({ key: p.id, path: p.path, every: p.bars!.every, unit: p.bars!.unit, value: p.bars!.value }))
            }) as { pens?: Record<string, unknown> };
            if (!this.mounted || seq !== this.barsSeq) return;
            const barData: Record<string, PenResult & { spec: string }> = {};
            for (const p of pens) barData[p.id] = { ...readSeries(res?.pens?.[p.id]), spec: specs[p.id] };
            this.setState({ barData });
        } catch (e) {
            if (!this.mounted || seq !== this.barsSeq) return;
            this.barsCover = null;
            const barData: Record<string, PenResult & { spec: string }> = {};
            for (const p of pens) barData[p.id] = { error: { code: 'error', message: errorText(e) }, spec: specs[p.id] };
            this.setState({ barData });
        }
    }

    private scheduleQuery(force: boolean) {
        const chart = this.state.chart;
        const pens = this.neededTagPens(chart);
        const key = JSON.stringify(pens.map((p) => [p.id, p.path, this.penDiscrete(p)]));
        const keyChanged = key !== this.queryKey;
        const width = this.optionCache.geometry?.plotWidth ?? this.state.size.w;
        // A read on its way that covers the range counts as loaded (as aggregated, not knowing yet).
        const loadedNow = this.loadedNow ?? this.state.loaded;
        this.loadedNow = null;
        // A range ending in the future is read up to now, and counts as read until now has
        // moved on by a fiftieth of its span (half a minute to five minutes), not on every change.
        const now = Date.now();
        let end = chart.live ? now : Math.min(chart.end, now);
        // (Also while its first read is on its way.)
        const readTo = Math.max(loadedNow?.end ?? -Infinity, this.inFlight?.end ?? -Infinity);
        if (!chart.live && chart.end > now && readTo < now
            && now - readTo < Math.max(30_000, Math.min((chart.end - chart.start) / 50, 300_000))) {
            end = readTo;
        }
        const covered = !needsQuery(loadedNow, chart.start, end, width, chart.live)
            || (this.inFlight !== null && !needsQuery(this.inFlight, chart.start, end, width, chart.live));
        if (!force && !keyChanged && covered) {
            // History is there (or on its way); the comparison may still need its own read.
            // It is read again when the visible range leaves what it was read for (Back,
            // Reset, a pan), and as a live chart moves past its look-ahead.
            // (Past its cover by at most a minute: a comparison read without look-ahead, at
            // the configured range limit, is not left behind for long.)
            const slack = chart.live ? Math.min((chart.end - chart.start) / 50, 60_000) : 1;
            // (And when a zoom into an aggregated comparison wants finer data, as the chart's
            // own history does.) Each comparison by the same rules.
            const list = this.comparisons(chart);
            list.forEach((cmp, slot) => {
                const r = this.compareReads[slot];
                const cover = r?.cover ?? null;
                if (!r || this.compareKeyOf(key, cmp) !== r.readKey || !cover || chart.start < cover.start - 1
                    || end > cover.end + slack || compareTooCoarse(cover, chart.start, end, width)) this.queryCompareOne(cmp, slot);
            });
            this.dropCompareReads(list.length);
            // Alarms likewise: read again when the range leaves what they were read for.
            // (A live chart's moving end is left to the 30-second alarm timer; a range ending
            // in the future counts as reaching now.)
            // Judged against the range last tried, whatever its outcome: a failed or cut-off
            // answer is not asked again for the same range (a live chart retries on its timer).
            if (this.notesWanted(chart, end)) this.refreshNotes();
            const wanted = chart.alarms && this.alarmsWanted(chart, end);
            if (wanted) {
                // One read at a time: a range change during a read is read when it settles.
                if (this.alarmsInFlight) this.alarmsAgain = true;
                else this.refreshAlarms();
            }
            return;
        }
        window.clearTimeout(this.queryTimer);
        this.queryTimer = window.setTimeout(() => this.query(key), force || keyChanged ? 0 : 200);
    }

    /** History of the visible range, then the comparison and alarms for it. */
    private async query(key: string): Promise<void> {
        const chart = this.state.chart;
        const gen = this.chartGen;
        this.queryKey = key;
        const pens = this.neededTagPens(chart);
        const now = Date.now();
        const start = chart.start;
        const end = chart.live ? now : Math.min(chart.end, now);
        const width = this.optionCache.geometry?.plotWidth ?? Math.max(200, this.state.size.w - 120);
        const seq = this.nextSeq();
        // Data on screen stays only for the same pen on the same tag (a removed pen's id can be
        // given to a new pen for another tag).
        const keep = new Set(pens.filter((p) => this.dataPath[p.id] === p.path).map((p) => p.id));
        for (const id of Object.keys(this.liveSince)) if (!keep.has(id)) delete this.liveSince[id];
        for (const id of Object.keys(this.liveArchive)) if (!keep.has(id)) delete this.liveArchive[id];
        const data: Record<string, PenResult> = {};
        Object.entries(this.state.data).forEach(([k, v]) => { if (keep.has(k)) data[k] = v; });
        this.dataPath = Object.fromEntries(pens.map((p) => [p.id, p.path!]));
        this.pendingAgg = false;
        this.received = new Set();
        if (!pens.length) {
            this.inFlight = null;
            this.refreshAlarms(); // no pens: clears the overlay and drops replies on their way
            this.refreshNotes();
            this.setState({ data, loaded: { start, end, asOf: now, aggregated: false, width }, alarms: [] });
            this.queryCompare();
            return;
        }
        const plan = planFor(width, pens.length);
        const liveBreaks = this.liveBreaks;
        // Live values arrive after a read's end: the previous read's end separates them.
        // (the historian's own read boundary, not the range shown, which a pause extends).
        this.prevQueryEnd = this.lastReadEnd;
        this.queryLive = chart.live;
        this.queryEnd = end;
        this.inFlight = { start, end, aggregated: true, width, live: chart.live };
        this.setState((s) => ({ data, loading: s.loading + 1 }));
        try {
            await this.request('history', {
                seq, start, end, rawLimit: plan.rawLimit, buckets: plan.buckets,
                pens: pens.map((p) => ({ key: p.id, path: p.path, discrete: this.penDiscrete(p) }))
            });
            if (!this.mounted || seq !== this.querySeq || gen !== this.chartGen) return;
            this.lastReadEnd = end;
            // A pen the gateway sent nothing for is an error, not an empty curve.
            const missing = pens.filter((p) => !this.received.has(p.id));
            this.setState((s) => {
                const next = { ...s.data };
                missing.forEach((p) => { next[p.id] = { error: { code: 'timeout', message: 'No answer from the gateway.' } }; });
                // Live switched off while it ran: what is shown reaches the frozen end.
                const paused = liveBreaks !== this.liveBreaks;
                return { data: next, loaded: { start, end, asOf: now, aggregated: this.pendingAgg, width,
                    live: chart.live && !paused, coveredUntil: paused ? this.frozenEnd : undefined } };
            });
            this.queryCompare();
            this.refreshAlarms();
            this.refreshNotes();
        } catch (e) {
            if (this.mounted && seq === this.querySeq) {
                this.setState({ notice: { kind: 'error', text: `Could not load the data: ${errorText(e)}` } });
            }
        } finally {
            if (seq === this.querySeq) this.inFlight = null;
            if (this.mounted) this.setState((s) => ({ loading: Math.max(0, s.loading - 1) }));
        }
    }

    /** What a comparison was read for: the pens, the comparison, its shift and the zone. */
    private compareKeyOf(key: string, cmp: Comparison): string {
        return JSON.stringify([key, cmp.key, cmp.shift, this.tz]);
    }

    /** Every comparison's earlier history, each its own read (and stream on the gateway). */
    private queryCompare(): void {
        const list = this.comparisons();
        list.forEach((cmp, slot) => this.queryCompareOne(cmp, slot));
        this.dropCompareReads(list.length);
    }

    /** Forgets reads of comparison slots no longer used: their replies on the way are dropped. */
    private dropCompareReads(used: number) {
        for (const slot of Object.keys(this.compareReads).map(Number)) {
            if (slot >= used) delete this.compareReads[slot];
        }
        if (!used && Object.keys(this.state.compare).length) this.setState({ compare: {} });
    }

    /** Tag pens' history one comparison earlier. Its own read, so a live chart can extend it. */
    private async queryCompareOne(cmp: Comparison, slot: number): Promise<void> {
        const chart = this.state.chart;
        const gen = this.chartGen;
        const pens = this.neededTagPens(chart);
        const now = Date.now();
        const shift = cmp.shift;
        // (A range that ends later than now, such as Today: the earlier period is read to its own
        // end, which has happened already, so the rest of yesterday's shift is there to compare.)
        const end = chart.live ? now : Math.min(chart.end, now + shift - 1000);
        // A live chart reads a little ahead, so the comparison need not be read every tick;
        // never past the longest range the configuration allows, and never past now in
        // the earlier period (history that does not exist yet would count as read).
        const ahead = chart.live ? Math.max(0, Math.min((chart.end - chart.start) / 10,
            this.maxRange - (end - chart.start) - 60_000, shift - (end - now) - 1000)) : 0;
        const [a, b] = [chart.start - shift, end + ahead - shift];
        const width = this.optionCache.geometry?.plotWidth ?? Math.max(200, this.state.size.w - 120);
        const read: CompareRead = { key: cmp.key, readKey: this.compareKeyOf(this.queryKey, cmp), seq: -1, shift,
            cover: { start: chart.start, end: end + ahead, aggregated: false, width }, buffer: {}, errors: [] };
        this.compareReads[slot] = read;
        if (!pens.length) {
            if (this.state.compare[cmp.key]) this.setState((st) => ({ compare: { ...st.compare, [cmp.key]: {} } }));
            return;
        }
        // (Each comparison reads the pens at the resolution one read of them would have.)
        const plan = planFor(width, pens.length);
        const seq = this.nextCompareSeq();
        read.seq = seq;
        const mine = () => this.mounted && this.compareReads[slot] === read && gen === this.chartGen;
        try {
            await this.request('history', {
                stream: `compare${slot}`, seq, start: a, end: b, rawLimit: plan.rawLimit, buckets: plan.buckets,
                pens: pens.map((p) => ({ key: p.id, path: p.path, discrete: this.penDiscrete(p) }))
            });
            if (!mine()) return;
            // Aggregated (or cut short): a zoom in reads it again at the finer resolution.
            const cover = read.cover;
            cover.aggregated = Object.values(read.buffer).some((d) => d.mode === 'agg' || d.reduced || d.overrun);
            // Drawn and read only as far as it was read: no last value held past it.
            // (The rows stay as read, for readings and calculations; the line is cut there.)
            for (const [k, d] of Object.entries(read.buffer)) {
                read.buffer[k] = { ...d, heldUntil: Math.min(d.heldUntil ?? Infinity, cover.end) };
            }
            const buffer = read.buffer;
            const missing = pens.filter((p) => read.errors.includes(p.id) || !(p.id in buffer));
            this.setState((st) => ({ compare: { ...st.compare, [cmp.key]: buffer } }));
            if (missing.length) {
                this.toast(`No comparison (${cmp.label.toLowerCase()}) for ${missing.map((p) => this.penName(p)).join(', ')}: its earlier data could not be read.`);
            }
            // A zoom while it was read, now that it turned out aggregated, wants finer data.
            const now2 = this.state.chart;
            const width2 = this.optionCache.geometry?.plotWidth ?? Math.max(200, this.state.size.w - 120);
            const again = this.comparisons(now2)[slot];
            if (again && compareTooCoarse(cover, now2.start, now2.live ? Date.now() : Math.min(now2.end, Date.now()), width2)) {
                this.queryCompareOne(again, slot);
            }
        } catch (e) {
            // The chart itself still shows; the comparison says why it is missing.
            if (mine()) {
                this.setState((st) => ({ compare: { ...st.compare, [cmp.key]: {} } }));
                this.toast(`The comparison (${cmp.label.toLowerCase()}) could not be loaded: ${errorText(e)}`);
            }
        }
    }

    /**
     * History request numbers, increasing across page loads: Perspective keeps a page (and
     * the component's gateway delegate, which drops requests older than the newest it saw)
     * when the tab reloads, so a count from 1 would be taken as stale.
     */
    private nextSeq(): number {
        this.querySeq = Math.max(this.querySeq + 1, this.compareSeq + 1, Date.now() * 1000);
        return this.querySeq;
    }

    private nextCompareSeq(): number {
        this.compareSeq = Math.max(this.querySeq + 1, this.compareSeq + 1, Date.now() * 1000);
        // The main query's own number stays the newest the gateway has seen for it.
        return this.compareSeq;
    }

    private pendingAgg = false;
    /** The tag each pen's data on screen belongs to. */
    private dataPath: Record<string, string> = {};
    /** Per pen, the time of the first value that came in live (for this chart and tag). */
    private liveSince: Record<string, number> = {};
    /** Per pen, live values the historian did not hold at the last read (at most 20,000). */
    private liveArchive: Record<string, PenData | undefined> = {};
    /** The end of the range the current history read covers. */
    private queryEnd = 0;
    private prevQueryEnd = -Infinity;
    /** The end of the last history read that completed, for this chart. */
    private lastReadEnd = -Infinity;
    /** Whether the current history read was made while live. */
    private queryLive = false;
    private inFlight: Loaded | null = null;
    /** Counts the times live was switched off, so a read from before a pause is not taken as live. */
    private liveBreaks = 0;
    private received = new Set<string>();
    /** The newest comparison request number given out. */
    private compareSeq = -1;
    /** The comparison read per slot (the comparison's place on the chart). */
    private compareReads: Record<number, CompareRead> = {};
    /** Changes whenever another chart is put on screen; replies for an older one are dropped. */
    private chartGen = 0;
    /** Live values that arrived before a pen's history, applied when it comes. */
    private liveBuffer: Record<string, PenData[]> = {};
    private liveGen = 0;
    private liveBufferKey = '';

    private onSeries(seq: number, key: string, raw: unknown) {
        if (!this.mounted) return;
        const cmp = Object.values(this.compareReads).find((x) => x.seq === seq);
        if (cmp) {
            const r = readSeries(raw);
            if (r.data) cmp.buffer[key] = shiftForward(r.data, cmp.shift);
            else if (r.error && r.error.code !== 'stale') cmp.errors.push(key);
            return;
        }
        if (seq !== this.querySeq) return;
        const r = readSeries(raw);
        if (r.error?.code === 'stale') return;
        this.received.add(key);
        // A reduced discrete lane is re-read when zoomed in, like aggregated data.
        if (r.data?.mode === 'agg' || r.data?.reduced) this.pendingAgg = true;
        const buffered = this.liveBuffer[key];
        delete this.liveBuffer[key];
        const readEnd = this.queryEnd;
        const liveFrom = this.prevQueryEnd;
        this.setState((s) => {
            let result = r;
            const keepFrom = s.chart.start - (s.chart.end - s.chart.start) * 0.05;
            // A read made while live keeps the live tail even if live was switched off since;
            // and any read that says what the historian holds keeps the live values beyond it
            // (a paused chart zoomed in before the historian caught up).
            if (r.data && (s.chart.live || this.queryLive || r.data.storedUntil !== undefined)) {
                // Live values already on screen beyond what this read covered stay: only values
                // that came in live, and (on a fixed range) only up to its end.
                const since = this.liveSince[key];
                const liveRead = s.chart.live || this.queryLive;
                // Live values the historian has not stored yet are also kept aside, so a read of
                // another range (a zoom while paused) does not lose the only copy of them.
                const cur = s.data[key]?.data;
                const kept = this.liveArchive[key];
                const source = kept ? (cur ? mergePoints(cur, kept) : kept) : cur;
                let d = since === undefined ? r.data
                    : withLiveTail(r.data, source, readEnd, liveFrom, { from: since, to: liveRead ? Infinity : readEnd });
                if (since !== undefined && source) {
                    const unstored = sliceData(source, Math.max(since, (r.data.storedUntil ?? -Infinity) + 1), Infinity, false);
                    const n = unstored.t.length;
                    this.liveArchive[key] = n ? (n > 20_000 ? sliceData(unstored, unstored.t[n - 20_000], Infinity, false) : unstored)
                        : undefined;
                }
                // Values that came in while the read ran follow the same rule: after an
                // aggregated read, those before its end are inside its slices already.
                // The same rule as values already on screen (a bad one and what follows it
                // stay; good ones inside an aggregated read's slices do not).
                if (buffered?.length) {
                    let buf = emptyData();
                    for (const b of buffered) buf = appendLive(buf, b, -Infinity);
                    // (All of them came in live, for this read: no earlier read is a cutoff.)
                    d = appendLive(withLiveTail(d, buf, readEnd, -Infinity), emptyData(), keepFrom);
                }
                result = { data: d };
            } else if (!r.data && buffered && (s.chart.live || this.queryLive)) {
                // History refused, live values allowed: show those with the error.
                let d = emptyData();
                for (const b of buffered) d = appendLive(d, b, keepFrom);
                result = { ...r, data: d };
            }
            return { data: { ...s.data, [key]: result } };
        });
    }

    private onLive(series: Record<string, unknown>, gen: number, refused: string[], failed: string[] = []) {
        if (!this.mounted || !this.state.chart.live || gen !== this.liveGen) return;
        // Tags whose subscription failed (a tag provider down, say): say so, and subscribe
        // again a little later.
        if (failed.length) this.liveFailed(failed);
        const keepFrom = this.state.chart.start - (this.state.chart.end - this.state.chart.start) * 0.05;
        const incoming: Record<string, PenData> = {};
        for (const [key, raw] of Object.entries(series)) {
            const r = readSeries(raw);
            if (r.data) incoming[key] = r.data;
        }
        // A long live window folds new values into slices of about a pixel once a pen holds
        // more than it can draw raw, so the points on screen stay bounded.
        const chart = this.state.chart;
        const width = this.optionCache.geometry?.plotWidth ?? Math.max(200, this.state.size.w - 120);
        const pens = this.neededTagPens(chart);
        const fold = { sliceMs: Math.max(1, (chart.end - chart.start) / Math.max(1, width)),
            rawBudget: planFor(width, Math.max(1, pens.length)).rawLimit };
        const discrete = new Set(pens.filter((p) => this.penDiscrete(p)).map((p) => p.id));
        this.setState((s) => {
            const data = { ...s.data };
            for (const [key, d] of Object.entries(incoming)) {
                const cur = data[key]?.data;
                if (!cur) {
                    if (data[key]?.error && this.received.has(key)) {
                        // History was refused (its historian is not allowed here, say) but
                        // the tag's live values are: draw those, the error stays shown.
                        data[key] = { ...data[key], data: appendLive(emptyData(), d, keepFrom) };
                        continue;
                    }
                    // History not here yet: keep the values for when it comes (the last few
                    // hundred batches: a pen whose history never comes does not grow forever).
                    if (this.liveSince[key] === undefined && d.t.length) this.liveSince[key] = d.t[0];
                    const held = (this.liveBuffer[key] ||= []);
                    held.push(d);
                    if (held.length > 500) held.splice(0, held.length - 500);
                    continue;
                }
                // A history error (refused, say) stays shown while live values draw; a failed
                // subscription's notice goes once values come again.
                if (data[key]?.error?.code === 'liveFailed') {
                    data[key] = { ...data[key], error: undefined };
                    this.liveRetries = 0;
                }
                if (this.liveSince[key] === undefined && d.t.length) this.liveSince[key] = d.t[0];
                data[key] = { ...data[key], data: appendLive(cur, d, keepFrom, discrete.has(key) ? undefined : fold) };
            }
            for (const key of refused) {
                data[key] = { ...data[key], error: { code: 'forbidden', message: 'Live values stopped: this tag is no longer allowed here.' } };
            }
            // A pen that started folding live values is no longer raw: zooming in reads again.
            const folded = Object.keys(incoming).some((k) => data[k]?.data?.mode === 'agg' && s.data[k]?.data?.mode !== 'agg');
            let loaded = s.loaded;
            if (loaded && folded && !loaded.aggregated) loaded = { ...loaded, aggregated: true };
            // Points before keepFrom are dropped: what is loaded starts there now, so panning
            // back into them reads history again.
            if (loaded && keepFrom > (loaded.droppedBefore ?? loaded.start)) loaded = { ...loaded, droppedBefore: keepFrom };
            return { data, loaded };
        });
    }

    private syncLive() {
        const chart = this.state.chart;
        const pens = chart.live ? this.neededTagPens(chart) : [];
        const interval = Math.round(Math.max(250, Math.min(2000, (chart.end - chart.start) / Math.max(200, this.state.size.w))));
        const key = JSON.stringify([this.chartGen, pens.map((p) => [p.id, p.path]), interval]);
        if (key === this.liveKey) return;
        this.liveKey = key;
        // Values held for a pending read stay when only live is switched off (that read still
        // uses them); a different chart or pen set drops them.
        const bufferKey = JSON.stringify([this.chartGen, this.neededTagPens(chart).map((p) => [p.id, p.path])]);
        if (bufferKey !== this.liveBufferKey) {
            this.liveBuffer = {};
            this.liveBufferKey = bufferKey;
        }
        this.liveGen = this.nextLiveGen();
        const gen = this.liveGen;
        this.request('live', { gen, pens: pens.map((p) => ({ key: p.id, path: p.path })), interval })
            .catch((e) => {
                if (gen !== this.liveGen) return;
                // A refusal (too many pens, no configuration) says why and is not retried;
                // a lost connection or a gateway error is.
                const code = e instanceof GatewayError ? e.code : 'error';
                if (['error', 'offline', 'timeout', 'busy'].includes(code)) this.liveFailed(pens.map((p) => p.id));
                else this.toast(`Live values are off: ${errorText(e)}`);
            });
    }

    private liveRetries = 0;
    private liveRetry: ReturnType<typeof setTimeout> | null = null;

    /** Live values for these pens could not be subscribed: shown on the pens, tried again (10 s, then up to a minute). */
    private liveFailed(keys: string[]) {
        if (!this.mounted) return;
        this.setState((s) => {
            const data = { ...s.data };
            for (const key of keys) {
                if (!data[key]?.error) {
                    data[key] = { ...data[key], error: { code: 'liveFailed', message: 'Live values could not be subscribed: trying again.' } };
                }
            }
            return { data };
        });
        if (this.liveRetry) return;
        const wait = Math.min(60_000, 10_000 * 2 ** Math.min(this.liveRetries, 3));
        this.liveRetries++;
        this.liveRetry = setTimeout(() => {
            this.liveRetry = null;
            if (!this.mounted) return;
            this.liveKey = '';
            this.syncLive();
        }, wait);
    }

    private nextLiveGen(): number {
        return Math.max(this.liveGen + 1, Date.now() * 1000);
    }

    private alarmSeq = 0;
    private alarmsInFlight = false;
    /** The range of the last alarm read, whatever its outcome, and whether it was complete. */
    private alarmTried: { start: number; end: number; complete: boolean; span: number } | null = null;

    /**
     * Whether the visible range needs an alarm read: it leaves the range last tried, or (on a
     * fixed range) that read was not complete (it failed or was cut off) and the range
     * changed, for example zoomed in as the error asks. A live chart's moving end and its
     * retries are left to the alarm timer.
     */
    private alarmsWanted(chart: ChartState, end: number): boolean {
        const tried = this.alarmTried;
        const e = Math.min(end, Date.now());
        if (!tried) return true;
        if (chart.start < tried.start - 1) return true;
        // Live: the moving end is the timer's, but a shorter span after an incomplete answer
        // (zoomed in as the error asks) reads at once.
        if (chart.live) return !tried.complete && chart.end - chart.start < tried.span - 1000;
        if (e > tried.end + 1) return true;
        return !tried.complete && (chart.start > tried.start + 1 || e < tried.end - 1);
    }
    /** The range changed while an alarm read ran. */
    private alarmsAgain = false;
    private alarmsReadAt = 0;

    /**
     * The alarm periods of the visible range, read on their own: after each history read,
     * and every 30 seconds while live, so a new or cleared alarm shows without a re-query.
     */
    private async refreshAlarms(): Promise<void> {
        const chart = this.state.chart;
        const gen = this.chartGen;
        const seq = ++this.alarmSeq;
        this.alarmsReadAt = Date.now();
        if (!chart.alarms || !this.state.config?.alarms || !this.neededTagPens(chart).length) {
            // (Also with no tag pens: a reply still on its way is dropped by the new sequence.)
            this.alarmTried = null;
            this.alarmsInFlight = false;
            this.alarmsAgain = false;
            if (this.state.alarmsTruncated) this.setState({ alarmsTruncated: false });
            if (this.state.alarms.length || this.state.alarmError) this.setState({ alarms: [], alarmError: null });
            return;
        }
        const pens = this.neededTagPens(chart);
        const end = chart.live ? Date.now() : Math.min(chart.end, Date.now());
        // A failed or cut-off answer is not asked again for the same range.
        this.alarmTried = { start: chart.start, end, complete: false, span: chart.end - chart.start };
        this.alarmsInFlight = true;
        try {
            const r = await this.request<{ events: AlarmEvent[]; truncated?: boolean }>('alarms',
                { paths: pens.map((p) => p.path), start: chart.start, end });
            if (this.mounted && gen === this.chartGen && seq === this.alarmSeq) {
                this.setState({ alarms: r.events, alarmError: null, alarmsTruncated: r.truncated === true });
                if (r.truncated !== true && this.alarmTried) this.alarmTried = { ...this.alarmTried, complete: true };
            }
        } catch (e) {
            if (this.mounted && gen === this.chartGen && seq === this.alarmSeq) {
                this.setState({ alarms: [], alarmError: errorText(e) });
            }
        } finally {
            if (seq === this.alarmSeq) {
                this.alarmsInFlight = false;
                if (this.alarmsAgain && this.mounted) {
                    this.alarmsAgain = false;
                    // The range moved while the read ran: read it if the answer does not cover it.
                    const c = this.state.chart;
                    if (c.alarms && this.alarmsWanted(c, c.live ? Date.now() : c.end)) this.refreshAlarms();
                }
            }
        }
    }


    // ----- notes: historian annotations on the pens' tags -----

    /** The chart has reported its size once. */
    private sized = false;
    private notesSeq = 0;
    /**
     * Notes saved or deleted here, shown so at once: a historian may store an annotation a
     * little later (store and forward), so a read right after can still miss it.
     */
    private noteEdits = new Map<string, { note: HistorianNote | null; until: number }>();
    private notesTried: { key: string; start: number; end: number } | null = null;
    private notesReadAt = 0;
    private notesTicker = 0;
    private futureTicker = 0;
    private limitsTicker = 0;

    private notePaths(chart: ChartState): string[] {
        // (Hidden pens too: hiding a pen's line does not hide what was noted on it.)
        return [...new Set(chart.pens.filter((p) => p.kind === 'tag' && !!p.path).map((p) => p.path!))];
    }

    /** Whether the range or the pens left what the notes were read for (live: once a minute). */
    private notesWanted(chart: ChartState, end: number): boolean {
        if (!this.state.showNotes) return false;
        const t = this.notesTried;
        if (!t || t.key !== this.notePaths(chart).join('|')) return true;
        if (chart.start < t.start - 1) return true;
        if (chart.live) return Date.now() - this.notesReadAt > 60_000;
        return Math.min(end, Date.now()) > t.end + 1;
    }

    /**
     * The notes on the pens' tags in the visible range, from their historians, the same ones
     * system.historian.queryAnnotations returns. Read after each history read and once a
     * minute while live; a note added elsewhere shows within that minute.
     */
    private async refreshNotes(): Promise<void> {
        const chart = this.state.chart;
        const seq = ++this.notesSeq;
        const paths = this.notePaths(chart);
        if (!this.state.showNotes || !paths.length || !this.state.config?.exists) {
            this.notesTried = null;
            if (this.state.hnotes.length || this.state.notesError) this.setState({ hnotes: [], notesError: null });
            return;
        }
        // A margin around the range, so panning a little needs no new read.
        const span = chart.end - chart.start;
        const start = chart.start - Math.round(span / 4);
        const end = chart.live ? Date.now() + 60_000 : chart.end + Math.round(span / 4);
        this.notesTried = { key: paths.join('|'), start, end };
        this.notesReadAt = Date.now();
        try {
            const r = await this.request<{ items: HistorianNote[]; failed: Array<{ path: string; message: string }>; truncated: boolean }>(
                'notes', { paths, start, end: Math.min(end, start + this.maxRange) });
            if (!this.mounted || seq !== this.notesSeq) return;
            const failed = r.failed ?? [];
            this.setState({
                hnotes: this.withNoteEdits(r.items),
                notesError: failed.length ? `Notes could not be read for ${failed.map((f) => this.pathName(f.path)).join(', ')}: ${failed[0].message}` : null
            });
        } catch (e) {
            if (this.mounted && seq === this.notesSeq) this.setState({ hnotes: [], notesError: `Notes could not be read: ${errorText(e)}` });
        }
    }

    /** The historian's notes with this session's recent saves and deletes laid over them. */
    private withNoteEdits(items: HistorianNote[]): HistorianNote[] {
        const now = Date.now();
        let out = items;
        for (const [id, e] of [...this.noteEdits]) {
            const read = items.find((n) => n.id === id);
            // The historian caught up (or the edit is old): its answer counts.
            if (e.until < now || (e.note ? read && read.text === e.note.text && read.time === e.note.time : !read)) {
                this.noteEdits.delete(id);
                continue;
            }
            out = out.filter((n) => n.id !== id);
            if (e.note) out = [...out, e.note];
        }
        return out.sort((a, b) => a.time - b.time);
    }

    private syncNotesTicker() {
        const want = this.state.chart.live && this.state.showNotes;
        if (want && !this.notesTicker) {
            this.notesTicker = window.setInterval(() => {
                const c = this.state.chart;
                if (this.mounted && c.live && this.notesWanted(c, Date.now())) this.refreshNotes();
            }, 30_000);
        } else if (!want && this.notesTicker) {
            window.clearInterval(this.notesTicker);
            this.notesTicker = 0;
        }
    }

    private pathName(path: string): string {
        const pen = this.state.chart.pens.find((p) => p.path && p.path.toLowerCase() === path.toLowerCase());
        return pen ? this.shortLabel(pen) : path;
    }

    /** The pen a historian note belongs to. */
    private notePen(n: HistorianNote): PenState | undefined {
        return this.state.chart.pens.find((p) => p.kind === 'tag' && p.path && p.path.toLowerCase() === n.path.toLowerCase());
    }

    /** Historian notes as the chart draws them: in their pen's colour. */
    private historianNotes(): Note[] {
        if (!this.state.showNotes) return [];
        return this.state.hnotes.map((n) => {
            const pen = this.notePen(n);
            return { id: `h:${n.id}`, t: n.time, t2: n.endTime, text: n.text, color: pen?.color, penId: pen?.id };
        });
    }

    /** Tag pens a note can be put on: their tags' historians keep it. */
    private notePens(): NotePen[] {
        return this.state.chart.pens.filter((p) => p.kind === 'tag' && p.path)
            .map((p) => ({ id: p.id, name: fullLabel(this.labelOf(p.id)), color: p.color, path: p.path! }));
    }

    private saveNote = async (v: { penId: string | null; text: string; time: number; endTime: number | null; color: string }) => {
        const d = this.state.dialog;
        if (!d || d.kind !== 'note') return;
        // (Only a user who may store notes puts one in the historian.)
        const pen = v.penId && this.canNote() ? this.notePens().find((p) => p.id === v.penId) : undefined;
        if (!pen) {
            // No tag pen to put it on: the note stays with this chart.
            const c = this.state.chart;
            const id = `n${Date.now().toString(36)}`;
            this.setState({ dialog: null, chart: { ...c, notes: [...c.notes, { id, t: v.time, t2: v.endTime ?? undefined, text: v.text, color: v.color }] } });
            return;
        }
        this.setState({ dialogBusy: true, dialogError: null });
        try {
            const path = d.edit?.path ?? pen.path;
            const r = await this.request<{ id: string }>('notes.save', { path, id: d.edit?.id ?? '', time: v.time,
                endTime: v.endTime ?? 0, text: v.text });
            if (!this.mounted) return;
            const note: HistorianNote = { id: r.id, path, type: v.endTime ? 'range' : 'note', time: v.time,
                endTime: v.endTime ?? undefined, text: v.text };
            this.noteEdits.set(r.id, { note, until: Date.now() + 120_000 });
            this.setState((st) => ({ dialog: null, dialogBusy: false, hnotes: this.withNoteEdits(st.hnotes) }));
            this.notesTried = null;
            this.refreshNotes();
        } catch (e) {
            if (this.mounted) this.setState({ dialogBusy: false, dialogError: errorText(e) });
        }
    };

    private deleteNote = async (n: HistorianNote) => {
        this.setState({ dialogBusy: true, dialogError: null });
        try {
            await this.request('notes.delete', { path: n.path, id: n.id, time: n.time });
            if (!this.mounted) return;
            this.noteEdits.set(n.id, { note: null, until: Date.now() + 120_000 });
            this.setState((s) => ({ dialog: null, dialogBusy: false, hnotes: s.hnotes.filter((x) => x.id !== n.id) }));
            this.notesTried = null;
            this.refreshNotes();
        } catch (e) {
            if (this.mounted) this.setState({ dialogBusy: false, dialogError: errorText(e) });
        }
    };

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
        // Alarms on their own clock: the chart ticker may run only once a minute.
        const alarmsLive = chart.live && chart.alarms;
        if (alarmsLive && !this.alarmTicker) {
            this.alarmTicker = window.setInterval(() => {
                if (!this.mounted || !this.state.chart.live || !this.state.chart.alarms || this.alarmsInFlight) return;
                if (Date.now() - this.alarmsReadAt > 25_000) this.refreshAlarms();
            }, 30_000);
        } else if (!alarmsLive && this.alarmTicker) {
            window.clearInterval(this.alarmTicker);
            this.alarmTicker = 0;
        }
    }

    private tickerEvery = 0;
    private alarmTicker = 0;
    /** A loaded range set in this update, before the state update lands. */
    private loadedNow: Loaded | null = null;
    /** Where the chart stood when live was last switched off. */
    private frozenEnd = -Infinity;

    // ----- URL and outputs -----

    private chartPath(id: string | null): string | null {
        const base = projectBase();
        if (!base) return null;
        const p = this.props.props;
        const tpl = id ? p.chartUrl : p.newChartUrl;
        if (!tpl) return null;
        const path = id ? tpl.replace('{chartId}', encodeURIComponent(id)) : tpl;
        return base + (path.startsWith('/') ? path : `/${path}`);
    }

    /**
     * The address follows the chart: a change on its own at once (after the state it sets is on
     * screen), quick changes such as a zoom with the wheel at most every 400 ms.
     */
    private scheduleUrl() {
        if (this.isDesigner() || this.urlPending) return;
        this.urlPending = true;
        this.urlTimer = window.setTimeout(this.writeUrl, Math.max(0, this.urlAt + 400 - Date.now()));
    }

    /** A change still waiting to reach the address goes there at once when the page is left or reloaded. */
    private flushUrl = () => {
        if (!this.urlPending) return;
        window.clearTimeout(this.urlTimer);
        this.writeUrl();
    };

    private writeUrl = () => {
        this.urlPending = false;
        this.urlAt = Date.now();
        if (!this.mounted) return;
        const { chart, saved } = this.state;
        // After a denied link the address stays clean until the user changes the chart.
        if (this.urlHold) {
            if (!saved && sameChart(chart, this.urlHold)) return;
            this.urlHold = null;
        }
        const changed = !saved || !sameChart(chart, saved.state);
        const encoded = changed && (chart.pens.length || saved) ? encodeState(chart) : null;
        const hash = this.urlOn() ? withStateInHash(window.location.hash, encoded, this.props.props.urlKey) : window.location.hash;
        // (A chart out of the address has nothing there: browser Back on the page leaves it as it is.)
        this.lastHash = this.urlOn() ? encoded : null;
        const path = window.location.pathname;
        if (hash !== window.location.hash) {
            window.history.replaceState(window.history.state, '', path + window.location.search + hash);
        }
    };

    private navigate(id: string | null, push: boolean) {
        this.routeId = id;
        // A chart out of the URL (another chart on the page keeps its urlKey) leaves the path alone
        // too: a saved chart's page would otherwise open with the other chart's state.
        if (this.isDesigner() || this.urlShared()) return;
        const path = this.chartPath(id);
        if (!path || path === window.location.pathname) return;
        // Other charts' entries in the fragment stay; this chart's own goes (it opens anew).
        const url = path + window.location.search + (this.urlOn()
            ? withStateInHash(window.location.hash, null, this.props.props.urlKey) : window.location.hash);
        if (push) window.history.pushState(window.history.state, '', url);
        else window.history.replaceState(window.history.state, '', url);
    }

    private lastOutput: { start: number; end: number; dataStart: number; live: boolean; chartId: string; title: string; changed: boolean } | null = null;

    private scheduleOutput() {
        window.clearTimeout(this.outputTimer);
        this.outputTimer = window.setTimeout(() => this.writeOutput(false), 500);
    }

    /**
     * Writes props.output. With `force` (an export about to check its bound pens) it goes
     * out at once, with `end` as the end, even if a live chart moved only a little.
     */
    private outputHold = false;

    private writeOutput(force: boolean, end?: number) {
        if (!this.mounted || (this.outputHold && !force)) return;
        const { chart, saved } = this.state;
        const out = {
            start: chart.start,
            end: end ?? chart.end,
            // A comparison needs the binding's rows of the earlier period too.
            dataStart: chart.start - Math.max(0, ...this.comparisons().map((c) => c.shift)),
            live: chart.live,
            chartId: saved?.id ?? '',
            title: saved?.title ?? '',
            changed: saved ? !sameChart(chart, saved.state) : chart.pens.length > 0
        };
        const last = this.lastOutput;
        // A live chart moves every tick: tell bindings only when it moved a twentieth of
        // its span, so a query binding on output does not run every second.
        if (!force && last && out.live && last.live && out.chartId === last.chartId && out.title === last.title
            && out.changed === last.changed && out.end - out.start === last.end - last.start
            && out.start - out.dataStart === last.start - last.dataStart
            && Math.abs(out.start - last.start) < Math.min((out.end - out.start) / 20,
                // (with a comparison, often enough that the earlier period stays covered)
                out.dataStart < out.start ? (out.start - out.dataStart) / 4 : Infinity)) {
            return;
        }
        try {
            this.props.store.props.write('output', out);
            // Only what was written counts as asked (a binding is judged against it).
            this.lastOutput = out;
        } catch {
            // Read-only in some designer states.
        }
    }

    // ----- chart state changes -----

    private setChart(next: ChartState, opts: { history?: boolean; keepExpr?: boolean } = {}) {
        if (next === this.state.chart) return;
        const cur = this.state.chart;
        const rangeChanged = cur.start !== next.start || cur.end !== next.end || cur.live !== next.live;
        // Moved or zoomed by hand: no longer "Today so far", just the range on screen.
        if (next.expr && rangeChanged && !opts.keepExpr) next = { ...next, expr: undefined };
        // (The range it stands for in its sync group: the group's whole range while it shows a cut of it.)
        const was = this.fullOf(cur);
        this.setState((s) => ({
            chart: next,
            history: opts.history !== false && rangeChanged ? pushHistory(s.history, was) : s.history
        }));
    }

    private updatePens(fn: (pens: PenState[]) => PenState[]) {
        const pens = fn(this.state.chart.pens);
        const next = { ...this.state.chart, pens };
        this.setChart(next, { history: false });
        this.refreshTagInfo(next);
    }

    /**
     * The link to what is on screen: the saved chart's page, with the view in the fragment
     * when it differs from the saved one (or always, for an unsaved chart).
     */
    private linkToChart(): string {
        const { chart, saved } = this.state;
        const changed = !saved || !sameChart(chart, saved.state);
        const encoded = changed && (chart.pens.length || saved) && this.urlOn() ? encodeState(chart) : null;
        const path = (saved ? this.chartPath(saved.id) : null) ?? window.location.pathname;
        // (To another page, such as the saved chart's own, only this chart's entry goes along; a chart
        // that stays out of the address leaves the entry of the chart that keeps its key.)
        return window.location.origin + path + window.location.search
            + linkHash(window.location.hash, encoded, this.props.props.urlKey, path === window.location.pathname, this.urlOn());
    }

    private onCopyLink = async () => {
        const link = this.linkToChart();
        const s = this.state;
        const what = this.urlShared() ? (s.saved ? `It opens "${s.saved.title}" as saved: another chart on this page keeps this chart's urlKey.`
            : 'It opens this page; another chart on this page keeps this chart\'s urlKey, so the link does not carry this chart.')
            : !s.saved ? 'It opens this chart as it is now, without saving it.'
            : sameChart(s.chart, s.saved.state) ? `It opens "${s.saved.title}" for whoever may open it.`
                : `It opens "${s.saved.title}" with your unsaved changes on top.`;
        try {
            await navigator.clipboard.writeText(link);
            this.toast(`Link copied. ${what}`);
        } catch {
            // No clipboard (an insecure page): show it to copy by hand.
            window.prompt('Copy this link', link);
        }
    };

    /** A short message at the bottom of the chart; with an action (Undo), a button in it, and longer. */
    private toast(text: string, action?: ToastAction) {
        this.setState({ toast: text, toastAction: action ?? null });
        window.setTimeout(() => {
            if (this.mounted && this.state.toast === text) this.setState({ toast: null, toastAction: null });
        }, action ? 8000 : 3500);
    }

    /** Whether the chart has as many pens as the configuration allows (and says so). */
    private atPenLimit(): boolean {
        const max = this.state.config?.maxPens ?? Infinity;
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
        if (node.info) {
            // (What the tree read; a tag info read on its way, or already in, says the same or newer.)
            this.setState((s) => (s.tagInfo[path.toLowerCase()] ? null : { tagInfo: { ...s.tagInfo, [path.toLowerCase()]: node.info! } }));
        }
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
        if (this.state.saved || this.routeId || this.fromLink) return;
        const room = Math.max(0, (this.state.config?.maxPens ?? Infinity) - this.state.chart.pens.length);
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

    /**
     * What a pen with no sample in the range shows: the earlier value it holds (a step line, or
     * nothing after it), the line between the samples on either side, or a bad earlier value.
     */
    private gapText(pen: PenState, d: PenData, i: number): string {
        const at = (k: number) => formatShort(d.t[k], this.tz, 'date').slice(0, -3);
        // (A step lane's value by its state's name, as the lane, the legend and the trace say it.)
        const discrete = this.penDiscrete(pen);
        const val = (k: number) => formatValue(d.v[k] as Value, this.penFormat(pen), discrete ? undefined : this.penUnit(pen), this.penStates(pen));
        const gap = (k: number) => !!d.q && d.q[k] === GAP;
        const bad = (k: number) => !gap(k) && (d.v[k] === null || (d.q ? d.q[k] === BAD : false));
        if (gap(i - 1)) return i >= 2 ? `nothing stored since ${at(i - 2)}` : 'nothing stored';
        if (bad(i - 1)) return `the last earlier value (${at(i - 1)}) is bad quality`;
        const linear = (pen.line ?? 'linear') === 'linear' && !this.penDiscrete(pen);
        if (linear && i < d.t.length && !bad(i) && !gap(i)) return `the line runs from ${val(i - 1)} at ${at(i - 1)} to ${val(i)} at ${at(i)}`;
        return `holds ${val(i - 1)} from ${at(i - 1)}`;
    }

    /** "Bad quality since <time>": from the first bad point of the run the reading is in. */
    private badText(d: PenData | undefined, s: Sample, at: number, word: string): string {
        if (!d) return word;
        const bad = (k: number) => d.v[k] === null || (d.q ? d.q[k] === BAD : false);
        let [i] = windowOf(d.t, s.t, s.t + 1);
        if (i >= d.t.length || !bad(i)) return word;
        while (i > 0 && bad(i - 1)) i--;
        return d.t[i] < at ? `${word} since ${this.sampleWhen(d.t[i], at)}` : word;
    }

    /** A reading in a gap: "nothing stored since <the last value before it>". */
    private storedGapText(d: PenData | undefined, s: Sample, at: number): string {
        if (!d) return 'nothing stored';
        const i = indexAtOrBefore(d.t, s.t);
        // (The last stored value before the gap point, which is held for a while after it.)
        let k = i - 1;
        while (k >= 0 && d.q && d.q[k] === GAP) k--;
        return k >= 0 ? `nothing stored since ${this.sampleWhen(d.t[k], at)}` : 'nothing stored';
    }

    /** A reading from aggregated history (between two averages too), not from the live values after it. */
    private fromAverages(d: PenData | undefined, s: Sample): boolean {
        return !!d && d.mode === 'agg' && (s.between ? s.between[1] : s.t) <= this.lastReadEnd;
    }

    /** A sample's time beside a reading at `at`: the time, with the date when it is another day. */
    private sampleWhen(sample: number, at: number): string {
        const day = (x: number) => formatShort(x, this.tz, 'date').slice(0, -9);
        // (Another day in the short form every box says a time in: "Thu 26 Nov 21:46:36".)
        return day(sample) === day(at) ? formatShort(sample, this.tz, 'none') : formatBoxTime(sample, this.tz, this.state.chart.start, true);
    }

    /** The ids of the pens a calculated pen reads. */
    private calcInputs(pen: PenState): string[] {
        if (!pen.expr) return [];
        try {
            return references(parse(pen.expr)).map((ref) => this.resolvePen(this.state.chart.pens, ref)?.id).filter((x): x is string => !!x);
        } catch {
            return [];
        }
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

    private changePen = (id: string, patch: Partial<PenState>) => {
        this.updatePens((pens) => pens.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    };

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

    private validateExpr = (expr: string): string | null => {
        try {
            const refs = references(parse(expr));
            const pens = this.state.chart.pens;
            for (const r of refs) {
                if (!this.resolvePen(pens, r)) {
                    const many = pens.filter((p) => this.penName(p).toLowerCase() === r.toLowerCase());
                    return many.length > 1 ? `{${r}} names more than one pen: use its id, such as {${many[0].id}}.`
                        : `No pen {${r}} on this chart.`;
                }
            }
            if (!refs.length) return 'The expression needs at least one pen.';
            return null;
        } catch (e) {
            return errorText(e);
        }
    };

    private submitCalc = (v: CalcValues) => {
        const d = this.state.dialog;
        if (!d || d.kind !== 'calc') return;
        // Names are kept as the ids of the pens they name today, so renaming or removing a pen
        // later never redirects the calculation to another one.
        const expr = this.exprWithIds(v.expr, this.state.chart.pens);
        if (d.editId) {
            this.changePen(d.editId, { expr, name: v.name, unit: v.unit || undefined });
        } else {
            if (this.atPenLimit()) return;
            // The number format of the first pen it is made of (a delta of 0.0 m³/h reads the same way).
            const first = /\{#?([A-Za-z0-9_-]+)\}/.exec(expr)?.[1];
            const src = first ? this.state.chart.pens.find((p) => p.id === first) : undefined;
            // (Not for a rate: a derivative is far smaller than its pen and needs its own decimals.)
            const format = src && !this.penDiscrete(src) && !/derivative\(/.test(expr) ? this.penFormat(src) || undefined : undefined;
            this.updatePens((pens) => [...pens, {
                id: newPenId(pens, 'c'), kind: 'calc', expr, name: v.name, unit: v.unit || undefined, format,
                color: nextColor(pens), visible: true, axis: 'auto', line: 'linear'
            }]);
        }
        // Back to the pen's settings it was opened from; a new pen shows in the Pens tab.
        if (d.back) this.setState({ dialog: d.back });
        else this.setState({ dialog: null, tab: 'pens', panelOpen: true });
    };

    /** Opens a pen's settings (the pen is pointed out on the chart while they are open). */
    private openPenEditor = (id: string) => {
        this.setState({ dialog: { kind: 'pen', id }, dialogError: null, pointPen: null });
    };

    /** The previous or next pen's settings, in the legend's order. */
    private stepPenEditor = (dir: -1 | 1) => {
        const d = this.state.dialog;
        if (d?.kind !== 'pen') return;
        const next = stepPen(this.state.chart.pens.map((x) => x.id), d.id, dir);
        if (next) this.setState({ dialog: { kind: 'pen', id: next } });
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

    private urlClaim: { scope: object; key: string } | null = null;
    private urlClaimant: UrlKeyClaimant = {
        changed: () => {
            if (!this.mounted) return;
            // The chart that kept this key left: this one keeps the address from now on.
            if (this.urlOn() && this.state.phase === 'ready') this.scheduleUrl();
            this.forceUpdate();
        }
    };

    /** Lines up for this chart's URL key (with urlState on; a dashboard tile has it off). */
    private claimUrl() {
        const p = this.props.props;
        const scope = this.pageScope();
        const key = p.urlState ? p.urlKey : null;
        if (this.urlClaim?.key === key && this.urlClaim?.scope === scope) return;
        this.releaseUrl();
        if (key === null) return;
        this.urlClaim = { scope, key };
        if (!urlKeys.claim(scope, key, this.urlClaimant) && !this.isDesigner()) {
            console.warn(`PowerChart Ultra: another chart on this page keeps urlKey "${key}", so this chart stays out of the URL. `
                + 'Give it its own urlKey, or set urlState to false.');
        }
    }

    private releaseUrl() {
        if (!this.urlClaim) return;
        urlKeys.release(this.urlClaim.scope, this.urlClaim.key, this.urlClaimant);
        this.urlClaim = null;
    }

    /** This chart keeps its state in the URL: urlState is on and no other chart on the page keeps its key. */
    private urlOn(): boolean {
        const c = this.urlClaim;
        return this.props.props.urlState && !!c && c.key === this.props.props.urlKey && urlKeys.keeps(c.scope, c.key, this.urlClaimant);
    }

    /** Another chart on the page keeps this chart's urlKey: this one stays out of the URL. */
    private urlShared(): boolean {
        const c = this.urlClaim;
        return !!c && urlKeys.sharedWith(c.scope, c.key, this.urlClaimant);
    }

    private group: { scope: object; name: string } | null = null;
    /**
     * The range this chart shows cut to its own maximum range, with the range it stands for
     * (the group's, or a bound range's): shared and kept in the zoom history whole.
     */
    private clip: Clip | null = null;

    private fullOf(c: ChartState): SharedTime {
        return fullTime(c, this.clip);
    }
    /** The time, zoom history and traces last shared with the group or taken from it. */
    private sharedKey = '';
    private sharedHistory: RangeHistory | null = null;
    private sharedTraces = '';
    private syncMember: SyncMember = {
        time: (t, history) => this.onGroupTime(t, history),
        traces: (traces) => this.onGroupTraces(traces),
        hover: (t) => {
            if (this.mounted && t !== this.state.groupHoverT) this.setState({ groupHoverT: t });
        }
    };

    /**
     * Joins the chart's sync group (once it is ready, and when the prop changes). A chart that
     * follows a range prop (a Time Range component) moves the group to its range; any other
     * takes on the group's time. Either takes the traces pinned in the group, when the group
     * has charts already.
     */
    private joinGroup() {
        this.leaveGroup();
        const name = this.props.props.syncGroup;
        if (!name) return;
        const scope = this.pageScope();
        this.group = { scope, name };
        const g = syncGroups.join(scope, name, this.syncMember);
        const plan = joinPlan(g, Object.keys(this.props.props.range ?? {}).length > 0);
        if (plan.traces === 'take') {
            // (Marked as shared at once: what this chart had pinned is not told to the group meanwhile.)
            this.sharedTraces = tracesKey(g.traces ?? []);
            this.onGroupTraces(g.traces ?? []);
        } else {
            this.sharedTraces = '\u0000';
        }
        if (plan.time === 'take') {
            this.onGroupTime(g.time!, g.history);
        } else {
            this.sharedKey = '';
        }
        // (What it takes is set by state updates still to come: only what it brings is shared now.)
        this.shareWithGroup({ time: plan.time === 'bring', traces: plan.traces === 'bring' });
    }

    private leaveGroup() {
        const g = this.group;
        if (!g) return;
        if (this.state.hoverT !== null) syncGroups.shareHover(g.scope, g.name, this.syncMember, null);
        syncGroups.leave(g.scope, g.name, this.syncMember);
        this.group = null;
        if (this.mounted && this.state.groupHoverT !== null) this.setState({ groupHoverT: null });
    }

    /**
     * Tells the group when this chart's time, zoom history or traces changed (by the user, a
     * link, a saved chart, a range prop), not when the clock moved a live range on.
     */
    private shareWithGroup(what = { time: true, traces: true }) {
        const g = this.group;
        if (!g || this.state.phase !== 'ready') return;
        const { chart, history } = this.state;
        const t = this.fullOf(chart);
        const key = timeKey(t);
        if (what.time && (key !== this.sharedKey || history !== this.sharedHistory)) {
            this.sharedKey = key;
            this.sharedHistory = history;
            syncGroups.shareTime(g.scope, g.name, this.syncMember, t, history);
        }
        const traces = tracesKey(chart.traces);
        if (what.traces && traces !== this.sharedTraces) {
            this.sharedTraces = traces;
            syncGroups.shareTraces(g.scope, g.name, this.syncMember, chart.traces);
        }
    }

    /** Another chart of the group changed the time: this one shows it too, with its zoom history. */
    private onGroupTime(t: SharedTime, history: RangeHistory | null) {
        if (!this.mounted || this.state.phase !== 'ready') return;
        this.setState((s) => {
            const chart = followTime(s.chart, t, this.now(), this.maxRange);
            const h = history ?? s.history;
            this.clip = clipOf(chart, t);
            // (Taken from the group, so not shared back to it.)
            this.sharedKey = timeKey(this.fullOf(chart));
            this.sharedHistory = h;
            return chart === s.chart && h === s.history ? null : { chart, history: h };
        });
    }

    private onGroupTraces(traces: number[]) {
        if (!this.mounted || this.state.phase !== 'ready') return;
        this.setState((s) => {
            this.sharedTraces = tracesKey(traces);
            return tracesKey(s.chart.traces) === this.sharedTraces ? null : { chart: { ...s.chart, traces: [...traces] } };
        });
    }

    /**
     * What is brought forward: a pen or comparison pointed at in the legend, else a comparison
     * tapped there (it stays until tapped again: touch has no pointer to take away), if it is
     * still on the chart.
     */
    private emphasis(comparisons: Comparison[]): string | null {
        const s = this.state;
        const e = s.pointPen ?? (s.cmpPinned !== null ? compareEmphasis(s.cmpPinned) : null);
        const cmp = emphasisedCompare(e);
        return cmp !== null && cmp >= comparisons.length ? null : e;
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
        const g = this.group;
        if (g) syncGroups.shareHover(g.scope, g.name, this.syncMember, t);
    };

    // ----- time model handlers -----

    private now = () => Date.now();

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
     * A chart bound to a Time Range component writes its time back to it when that time changes
     * otherwise (a zoom, pan, Back, a range picked, the group's time): the Time Range then says
     * what the charts show, and so do its start and end. Its From and To come back as the range
     * prop, which is then no change.
     */
    private reflectRange(prevChart: ChartState) {
        const r = this.props.props.range;
        if (!r || !(r.from || r.to)) return;
        const t = this.fullOf(this.state.chart);
        const key = timeKey(t);
        if (key === this.reflectedKey) return;
        // (The Time Range's own time, or no change at all, such as the clock moving a live range on.)
        if (key === this.rangeKey || key === timeKey(this.fullOf(prevChart))) return;
        const scope = this.pageScope();
        if (!this.rangeSource || !rangeSources.has(scope, this.rangeSource)) this.rangeSource = rangeSources.find(scope, r.from, r.to);
        if (!this.rangeSource) return;
        this.reflectedKey = key;
        const w = this.rangeSource.reflect(t);
        const next = JSON.stringify([w.from, w.to, undefined, undefined]);
        // (A value the Time Range wrote before, still on its way through the binding, is no new pick:
        // it is left alone until the one written now comes back.)
        if (next !== this.followed) this.staleRanges.push(this.followed);
        this.followed = next;
        this.rangeKey = key;
    }

    /** The range shown is cut to the configuration's maximum range (the group's or the Time Range's is longer). */
    private limited(): boolean {
        return clipShown(this.state.chart, this.clip);
    }

    /**
     * A bound range (a Time Range component's value): each change moves the chart there. From and
     * To are kept as expressions, so a range such as now-8h to now follows the clock.
     */
    private followRange() {
        if (this.state.phase !== 'ready') return;
        const r = this.props.props.range;
        const key = JSON.stringify([r.from, r.to, r.from || r.to ? undefined : r.start, r.from || r.to ? undefined : r.end]);
        if (key === this.followed) {
            this.staleRanges = [];
            return;
        }
        if (this.staleRanges.includes(key)) return;
        this.staleRanges = [];
        this.followed = key;
        // (The Time Range this value came from: the one on the page that wrote this From and To.)
        if (r.from || r.to) this.rangeSource = rangeSources.find(this.pageScope(), r.from, r.to) ?? this.rangeSource;
        const now = this.now();
        if (r.from || r.to) {
            const res = resolveRange(r.from ?? 'now-8h', r.to ?? 'now', this.tz, now, this.maxRange);
            if (res.ok) this.onBoundRange(res.start, res.end, res.live, res.expr);
        } else if (r.start !== undefined && r.end !== undefined && r.end > r.start) {
            this.onBoundRange(r.start, Math.min(r.end, now), r.end >= now - 1000);
        }
    }

    private onRange = (start: number, end: number, live: boolean, expr?: RangeExpr): ChartState => {
        const next = { ...pickRange(this.state.chart, start, end, live, this.now(), this.maxRange), expr };
        this.setChart(next, { keepExpr: true });
        this.clip = clipOf(next, { start, end, live, expr });
        return next;
    };

    /** The bound range moved the chart: that is the Time Range's own time, not one to write back. */
    private onBoundRange = (start: number, end: number, live: boolean, expr?: RangeExpr) => {
        const next = this.onRange(start, end, live, expr);
        this.rangeKey = timeKey(this.fullOf(next));
        this.reflectedKey = this.rangeKey;
    };

    /** A range kept as expressions, evaluated now (when a chart or link opens). */
    private withExpr(c: ChartState, now: number): ChartState {
        if (!c.expr) return c;
        const r = resolveRange(c.expr.from, c.expr.to, this.tz, now, this.maxRange);
        return r.ok ? { ...c, start: r.start, end: r.end, live: r.live } : { ...c, expr: undefined };
    }

    /** The clock moved: a live range follows it, a calendar-bound one keeps its start there. */
    private tickChart(c: ChartState, now: number): ChartState {
        return followClock(c, now, this.tz, this.maxRange);
    }
    private onShift = (direction: -1 | 1) => this.setChart(shiftHalf(this.state.chart, direction, this.now()));
    private onZoomOut = () => this.setChart(zoomOut(this.state.chart, this.now(), this.maxRange));
    private onLiveToggle = (live: boolean) => this.setChart(setLive(this.state.chart, live, this.now()));

    private onBack = () => {
        const p = popHistory(this.state.history);
        if (!p) return;
        // (Within this chart's maximum range; the group gets the range whole.)
        const chart = restore(this.state.chart, p.range, this.now(), this.maxRange);
        this.clip = clipOf(chart, p.range);
        this.setState({ chart, history: p.history });
    };

    private onReset = () => {
        const home = this.state.history.home ?? this.state.saved?.state ?? null;
        const chart = this.state.chart;
        const next = home ? restore(chart, home, this.now(), this.maxRange) : goToNow(chart, this.now());
        this.clip = home ? clipOf(next, home) : null;
        this.setState({ chart: { ...next, axes: {} }, history: emptyHistory(this.state.history.home) });
    };

    private onBoxZoom = (a: number, b: number) => this.setChart(setRange(this.state.chart, a, b, this.now(), this.maxRange));

    private onPan = (deltaMs: number, done: boolean) => {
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
                const was = this.fullOf(before);
                this.setState((s) => ({ history: pushHistory(s.history, was) }));
            }
        }
    };

    private lockHintAt = 0;

    private onWheelZoom = (factor: number, anchor: number) => {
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
        this.setChart(z.live ? z : { ...z, start: Math.round(z.start / step) * step, end: Math.round(z.end / step) * step });
    };

    private axisScale(key: string): { min: number; max: number } | null {
        const a = this.optionCache.layout?.axes.find((x) => x.key === key);
        return a ? { min: a.min, max: a.max } : null;
    }

    private onAxisDrag = (key: string, total: number, height: number, at: number, move: boolean, done: boolean) => {
        const from = this.dragAxisStart[key] ?? this.state.chart.axes[key] ?? this.axisScale(key);
        if (!from) return;
        this.dragAxisStart[key] = from;
        // Up stretches the scale around the point pressed, down compresses it; Shift moves it.
        const next = move ? dragAxis(from, total, height) : zoomAxis(from, Math.exp((total / Math.max(1, height)) * 2), at);
        if (total) {
            this.setState({ chart: { ...this.state.chart, axes: { ...this.state.chart.axes, [key]: next } } });
        }
        if (done) delete this.dragAxisStart[key];
    };

    private onAxisZoom = (key: string, factor: number, at: number) => {
        const cur = this.state.chart.axes[key] ?? this.axisScale(key);
        if (!cur) return;
        this.setState({ chart: { ...this.state.chart, axes: { ...this.state.chart.axes, [key]: zoomAxis(cur, factor, at) } } });
    };

    private onAxisReset = (key: string) => {
        const axes = { ...this.state.chart.axes };
        delete axes[key];
        this.setState({ chart: { ...this.state.chart, axes } });
    };

    private onClickTime = (at: number, add: boolean, rect = -1) => {
        const t = Math.round(at);
        if (this.state.noteMode) {
            // The note goes on a tag pen of the plot (or lane) clicked in, when it has one.
            const layout = this.optionCache.layout;
            const plots = layout?.plots ?? 0;
            const ids = !layout || rect < 0 ? [] : rect < plots
                ? layout.axes.filter((a) => a.plot === rect).flatMap((a) => a.penIds) : [layout.lanes[rect - plots]];
            const penId = this.canNote() ? this.notePens().find((np) => ids.includes(np.id))?.id : undefined;
            this.setState({ noteMode: false, dialog: { kind: 'note', t, penId } });
            return;
        }
        const c = this.state.chart;
        const traces = add || this.state.multiPin ? [...c.traces, t].slice(-10) : [t];
        this.setState({ chart: { ...c, traces } });
    };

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

    /** Puts a pen in a plot of its own choosing: the chart's plots become "as set per pen". */
    private onPenPlot = (id: string, plot: number) => {
        const c = this.state.chart;
        const layout = this.optionCache.layout;
        // Pens keep the plot they are in now, so only the moved pen changes place.
        const current = new Map<string, number>();
        layout?.axes.forEach((a) => a.penIds.forEach((pid) => current.set(pid, a.plot + 1)));
        // Plot numbers are renumbered from what is on screen (1, 2, 3, ...) before the move,
        // so "a new plot" (one past the last) is never a plot that already holds pens.
        const shown = layout?.plots ?? 1;
        const pens = c.pens.map((p) => {
            const now = current.get(p.id) ?? Math.min(p.plot ?? 1, shown);
            return { ...p, plot: p.id === id ? Math.min(plot, shown + 1) : now };
        });
        this.setState({ chart: { ...c, pens, stacked: true, plotMode: 'custom', onePlot: undefined } });
    };

    private onRemoveTrace = (t: number) => {
        this.setState({ chart: { ...this.state.chart, traces: this.state.chart.traces.filter((x) => x !== t) } });
    };

    // ----- saved charts -----

    private async loadCharts() {
        // (A list read while a star change was on its way, or before one, may show an older star:
        // it is left out, and the list is read again once the change is answered.)
        const rev = this.stars.revision;
        try {
            const r = await this.request<{ items: ChartSummary[]; favourites?: Favourite<ChartSummary>[]; favouritesProblem?: string }>('charts.list');
            if (!this.mounted || this.stars.busy || rev !== this.stars.revision) return;
            // The open chart's star follows the list, the gateway's word on it.
            const saved = this.state.saved;
            const item = saved ? r.items.find((c) => c.id === saved.id) ?? r.favourites?.find((f) => f.id === saved.id)?.chart : undefined;
            this.setState({ charts: r.items, favourites: r.favourites ?? [], favouritesProblem: r.favouritesProblem ?? null,
                chartsError: null, saved: saved && item ? { ...saved, starred: !!item.starred, stars: item.stars ?? null } : saved });
            // The list may say that the saved chart on screen is gone (deleted or unshared by someone else).
            if (saved && this.state.saved?.id === saved.id) {
                const gone = openChartGone(saved.id, r.items, r.favourites ?? []);
                if (gone === 'ask') void this.checkOpenChart();
                else if (gone) this.chartLost(saved.id, gone, false);
            }
        } catch (e) {
            if (this.mounted) this.setState({ charts: null, favourites: null, chartsError: errorText(e) });
        }
    }

    /**
     * Whether the saved chart on screen can still be opened by this user; when not (deleted, or no
     * longer shared), it says so. One read of that chart, nothing else.
     */
    private checkedAt = 0;
    private async checkOpenChart(): Promise<void> {
        const saved = this.state.saved;
        if (!saved) return;
        this.checkedAt = Date.now();
        const gen = this.chartGen;
        try {
            const r = await this.request<{ status: string }>('charts.open', { id: saved.id });
            if (this.mounted && gen === this.chartGen && LOST_STATUSES.has(r.status)) this.chartLost(saved.id, r.status);
        } catch {
            // (Not reachable now: the next request says so.)
        }
    }

    private onWindowFocus = () => {
        if (this.state.saved && Date.now() - this.checkedAt >= 30_000) void this.checkOpenChart();
    };

    /**
     * The saved chart on screen was deleted (or unshared) by someone else: said as a link to it
     * would say it, and what is on screen stays, as an unsaved chart (its title, star and link go).
     */
    private chartLost(id: string, status: string, reload = true) {
        if (this.state.saved?.id !== id) return;
        // (A dialog about the saved chart closes with it: rename, share, revert, delete. Save as stays.)
        const d = this.state.dialog;
        const about = !!d && (d.kind === 'revert' || d.kind === 'delete' || (d.kind === 'save' && (d.mode === 'rename' || d.mode === 'share')));
        this.setState({ saved: null, notice: { kind: 'error', text: lostChart(status) }, dialog: about ? null : d, dialogBusy: about ? false : this.state.dialogBusy });
        this.navigate(null, false);
        this.scheduleUrl();
        // The Charts list as it is now (unless it was what said so): it still had this chart, and
        // maybe more of the owner's, deleted with it.
        if (reload) this.loadCharts();
    }

    /** A request about the open chart failed because it is gone: true when that was said. */
    private lostBy(e: unknown, id: string): boolean {
        if (!(e instanceof GatewayError) || !LOST_STATUSES.has(e.code)) return false;
        this.chartLost(id, e.code);
        return true;
    }

    /** Star changes, one request at a time per chart, the last click winning. */
    private stars = new StarQueue((id, on) => this.request<StarReply>('charts.star', { id, on }), (id, o) => this.starSettled(id, o));
    /** Where each chart's last star click was: the title bar tells what it did. */
    private starFrom = new Map<string, 'list' | 'title' | 'replay'>();

    /** A chart's star on screen: in the list, in Favourites and beside the open chart's title. */
    private showStar(id: string, starred: boolean, stars?: number | null) {
        this.setState((s) => {
            const lists = applyStar(s.charts ?? [], s.favourites ?? [], id, starred, stars);
            const saved = s.saved;
            return {
                charts: s.charts ? lists.charts : null,
                favourites: s.favourites ? lists.favourites : null,
                saved: saved && saved.id === id ? { ...saved, starred,
                    stars: stars !== undefined ? stars : saved.stars == null || saved.starred === starred ? saved.stars
                        : Math.max(0, saved.stars + (starred ? 1 : -1)) } : saved
            };
        });
    }

    /**
     * Stars a chart or takes the star off, at once on screen; the gateway's answer to the last
     * click then sets the count, and a refusal puts it back as it was. A session that may not
     * star is told why.
     */
    private onStar = (id: string, on: boolean, from: 'list' | 'title' | 'replay' = 'list') => {
        if (!this.state.user.canStar) {
            this.toast(this.state.user.authenticated ? 'Starring needs a chart database in this configuration.'
                : 'Sign in to star charts.');
            return;
        }
        this.showStar(id, on);
        this.setStarStatus(id, { pending: true });
        this.keepWish(id, on);
        this.starFrom.set(id, from);
        this.stars.set(id, on);
    };

    private setStarStatus(id: string, status: StarStatus | null) {
        this.setState((st) => {
            const next = { ...st.starStatus };
            if (status) next[id] = status;
            else delete next[id];
            return { starStatus: next };
        });
    }

    // Star changes not answered yet, kept in the tab's session storage, so a reload right after a
    // click (before Perspective sent it) does not lose it: the chart that starts next sends it again.
    private wishes(): StarWish[] {
        try {
            return readWishes(window.sessionStorage.getItem(STAR_WISHES_KEY), Date.now());
        } catch {
            return [];
        }
    }

    private storeWishes(list: StarWish[]) {
        try {
            if (list.length) window.sessionStorage.setItem(STAR_WISHES_KEY, JSON.stringify(list));
            else window.sessionStorage.removeItem(STAR_WISHES_KEY);
        } catch { /* private mode: nothing kept */ }
    }

    private keepWish(id: string, on: boolean) {
        const user = this.state.user.userName;
        const config = this.state.config?.name ?? this.props.props.configuration;
        if (user) this.storeWishes(withWish(this.wishes(), { user, config, id, on, at: Date.now() }));
    }

    private dropWish(id: string) {
        const user = this.state.user.userName;
        const config = this.state.config?.name ?? this.props.props.configuration;
        if (user) this.storeWishes(withoutWish(this.wishes(), user, config, id));
    }

    /** Sends again the star changes this user asked for in this tab that were not answered (the page was reloaded). */
    private replayStars() {
        if (!this.state.user.canStar || !this.state.user.userName) return;
        const config = this.state.config?.name ?? this.props.props.configuration;
        for (const w of wishesFor(this.wishes(), this.state.user.userName, config)) {
            if (!this.stars.pending(w.id)) this.onStar(w.id, w.on, 'replay');
        }
    }

    private starSettled(id: string, o: StarOutcome) {
        if (!this.mounted) return;
        const from = this.starFrom.get(id);
        this.starFrom.delete(id);
        this.dropWish(id);
        if ('reply' in o) {
            this.showStar(id, o.reply.starred, o.reply.stars);
            this.setStarStatus(id, null);
            if (from === 'title') this.toast(o.reply.starred ? 'Added to your favourites (Charts tab).' : 'Removed from your favourites.');
        } else {
            // (Back as it was, and said at the star itself, until it is clicked again.)
            this.showStar(id, !o.on);
            const why = errorText(o.error);
            this.setStarStatus(id, { failed: /[.!?]$/.test(why) ? why : `${why}.` });
            this.toast(`${o.on ? 'Not starred' : 'The star stays'}: ${why}`);
        }
        this.loadCharts();
    }

    /** A chart as the gateway sends it; without its star (favourites could not be read), as it was. */
    private toSaved(c: any, now: number, was?: SavedChart | null): SavedChart {
        const known = typeof c.starred === 'boolean';
        return {
            id: c.id, title: c.title, folder: c.folder, visibility: c.visibility, roles: c.roles ?? [], owner: c.owner,
            mine: c.mine, canEdit: c.canEdit, canShare: c.canShare, revision: c.revision,
            starred: known ? c.starred : !!was?.starred,
            stars: typeof c.stars === 'number' ? c.stars : known ? null : was?.stars ?? null,
            state: this.liveAdjusted(normalizeState(c.state, now), now)
        };
    }

    /** A saved live chart opens on the present with its span. */
    private liveAdjusted(s: ChartState, now: number): ChartState {
        // A range kept relative to now is worked out again; a live one ends now.
        return s.expr ? this.withExpr(s, now) : s.live ? goToNow(s, now) : s;
    }

    private async openChart(id: string, push: boolean, override: ChartState | null = null): Promise<void> {
        const now = Date.now();
        const gen = ++this.chartGen;
        try {
            const r = await this.request<{ status: string; chart?: any }>('charts.open', { id });
            if (!this.mounted || gen !== this.chartGen) return;
            if (r.status !== 'ok' || !r.chart) {
                // Nothing of a chart the user may not read stays on screen, not even a state
                // carried in the link next to its id.
                const chart = this.initialChart(now);
                this.lastHash = null;
                this.urlHold = chart;
                this.clearHash();
                this.setState({ notice: { kind: 'error', text: openFailure(r.status, this.state.user.authenticated, chart.pens.length ? 'new' : 'empty') }, saved: null, chart,
                    history: emptyHistory(chart), data: {}, compare: {}, loaded: null, alarms: [] });
                this.afterChartChange(chart, false);
                return;
            }
            const saved = this.toSaved(r.chart, now);
            const chart = override ? this.withExpr(override, now) : saved.state;
            const notice: Notice | null = r.chart.damaged
                ? { kind: 'error', text: 'The saved state of this chart could not be read, so it opens empty.' } : null;
            this.setState({ saved, chart, history: emptyHistory(saved.state), notice, data: {}, compare: {}, loaded: null,
                alarms: [] });
            this.navigate(saved.id, push);
            this.afterChartChange(chart);
        } catch (e) {
            if (!this.mounted || gen !== this.chartGen) return;
            const chart = this.initialChart(now);
            this.urlHold = chart;
            this.clearHash();
            this.setState({ notice: { kind: 'error', text: errorText(e) }, saved: null, chart, history: emptyHistory(chart),
                data: {}, compare: {}, loaded: null, alarms: [] });
            this.afterChartChange(chart, false);
        }
    }

    private afterChartChange(chart: ChartState, url = true) {
        this.lastReadEnd = -Infinity;
        this.liveSince = {};
        this.liveArchive = {};
        // Series still streaming for the chart that was on screen are dropped from here on.
        this.nextSeq();
        this.nextCompareSeq();
        this.inFlight = null;
        this.queryKey = '';
        this.compareReads = {};
        this.liveBuffer = {};
        this.applyCompareTo(chart);
        this.refreshTagInfo(chart);
        this.scheduleQuery(true);
        this.syncLive();
        this.syncTicker();
        this.syncNotesTicker();
        if (url) this.scheduleUrl();
        this.scheduleOutput();
    }

    /** Drops the chart state from the address, keeping anything else in the fragment. */
    private clearHash() {
        if (!this.urlOn() || this.isDesigner()) return;
        const hash = withStateInHash(window.location.hash, null, this.props.props.urlKey);
        if (hash === window.location.hash) return;
        const url = window.location.pathname + window.location.search + hash;
        window.history.replaceState(window.history.state, '', url);
    }

    /** A new chart; with `nav` false the address is left as it is (browser Back restored it). */
    private newChart(push: boolean, nav = true) {
        this.chartGen++;
        this.fromLink = false;
        const chart = this.initialChart(Date.now());
        this.setState({ saved: null, chart, history: emptyHistory(chart), notice: null, data: {}, compare: {}, loaded: null,
            alarms: [], alarmError: null, alarmsTruncated: false });
        if (nav) this.navigate(null, push);
        else this.routeId = null;
        this.afterChartChange(chart, nav);
    }

    private existingFolders(): string[] {
        const set = new Set<string>();
        (this.state.charts ?? []).filter((c) => c.mine && c.folder).forEach((c) => set.add(c.folder));
        return [...set].sort();
    }

    /** Whether the chart a request was made for is still the one on screen. */
    private stillShowing(gen: number, id: string | null): boolean {
        return gen === this.chartGen && (this.state.saved?.id ?? null) === id;
    }

    /**
     * Where the keyboard focus goes once a saved chart has drawn: Share (Save is gone then). Kept in
     * the session too, for when saving a new chart opens its page and the component starts again.
     */
    private focusIntent(chartId: string) {
        try { window.sessionStorage.setItem('pcu-focus-share', chartId); } catch { /* private mode */ }
    }

    private applyFocusIntent() {
        let id: string | null = null;
        try { id = window.sessionStorage.getItem('pcu-focus-share'); } catch { return; }
        if (!id || this.state.saved?.id !== id) return;
        const root = this.wrapEl?.closest('.pcu');
        // Share; on a phone, where Share is first in the chart menu, that menu's button.
        const el = ['pcu-share', 'pcu-chart-menu'].map((id) => root?.querySelector<HTMLButtonElement>(`button[data-testid="${id}"]`))
            .find((b) => b && !b.disabled && b.offsetParent !== null);
        if (!el) return;
        try { window.sessionStorage.removeItem('pcu-focus-share'); } catch { /* private mode */ }
        // (Unless the user has already moved on to a field of their own.)
        const a = document.activeElement;
        if (!a || a === document.body || (root!.contains(a) && a.tagName === 'BUTTON')) el.focus();
    }

    private wrapEl: HTMLElement | null = null;
    private setWrap = (el: HTMLElement | null) => { this.wrapEl = el; };

    private onSave = () => {
        const saved = this.state.saved;
        if (saved && saved.canEdit) {
            this.saveExisting();
        } else {
            this.setState({ dialog: { kind: 'save', mode: 'save' }, dialogError: null });
        }
    };

    private async saveExisting() {
        const saved = this.state.saved!;
        const state = this.state.chart;
        const gen = this.chartGen;
        try {
            const r = await this.request<{ chart: any }>('charts.update', { id: saved.id, revision: saved.revision, patch: { state } });
            if (!this.mounted) return;
            if (!this.stillShowing(gen, saved.id)) {
                // Another chart is on screen now: the reply belongs to the one that was saved.
                this.toast('Saved.');
                this.loadCharts();
                return;
            }
            const next = this.toSaved(r.chart, Date.now(), saved);
            this.focusIntent(next.id);
            this.setState({ saved: { ...next, state }, notice: null });
            this.toast('Saved.');
            this.props.componentEvents.fireComponentEvent('onChartSaved', { chartId: next.id, title: next.title });
            this.loadCharts();
        } catch (e) {
            if (!this.mounted) return;
            if (this.stillShowing(gen, saved.id) && this.lostBy(e, saved.id)) return;
            if (this.stillShowing(gen, saved.id)) this.setState({ notice: { kind: 'error', text: `Not saved: ${errorText(e)}` } });
            else this.toast(`A chart was not saved: ${errorText(e)}`);
        }
    }

    private submitSave = async (v: SaveValues) => {
        const d = this.state.dialog;
        if (!d || d.kind !== 'save') return;
        this.setState({ dialogBusy: true, dialogError: null });
        const saved = this.state.saved;
        const gen = this.chartGen;
        const stale = () => {
            if (this.stillShowing(gen, saved?.id ?? null)) return false;
            this.setState({ dialog: null, dialogBusy: false });
            this.loadCharts();
            return true;
        };
        try {
            if (d.mode === 'save' || d.mode === 'copy') {
                const state = this.state.chart;
                const r = await this.request<{ chart: any }>('charts.create', {
                    title: v.title, folder: v.folder, visibility: v.visibility, roles: v.roles, state
                });
                if (!this.mounted || stale()) return;
                const next = { ...this.toSaved(r.chart, Date.now()), state };
                this.focusIntent(next.id);
                this.setState({ saved: next, dialog: null, dialogBusy: false, notice: null, history: emptyHistory(state) });
                this.navigate(next.id, true);
                this.toast(d.mode === 'copy' ? 'Saved as a copy.' : 'Saved.');
                this.props.componentEvents.fireComponentEvent('onChartSaved', { chartId: next.id, title: next.title });
            } else if (saved) {
                const patch: Record<string, unknown> = d.mode === 'rename'
                    ? { title: v.title, folder: v.folder }
                    : { visibility: v.visibility, roles: v.roles };
                const r = await this.request<{ chart: any }>('charts.update', { id: saved.id, revision: saved.revision, patch });
                if (!this.mounted || stale()) return;
                const next = this.toSaved(r.chart, Date.now(), saved);
                // Rename and share do not save the chart on screen: keep the saved state as it was.
                this.setState({ saved: { ...next, state: saved.state }, dialog: null, dialogBusy: false });
                this.toast(d.mode === 'rename' ? 'Renamed.' : v.visibility === 'private' ? 'The chart is private.' : 'Sharing updated.');
            }
            this.loadCharts();
        } catch (e) {
            if (!this.mounted) return;
            // (Renamed or shared after someone else deleted it: said as on a link to it.)
            if (gen === this.chartGen && saved && d.mode !== 'save' && d.mode !== 'copy' && this.lostBy(e, saved.id)) return;
            // The dialog shows the error only while it still belongs to the chart on screen.
            if (gen === this.chartGen) this.setState({ dialogBusy: false, dialogError: errorText(e) });
            else this.toast(`Not done: ${errorText(e)}`);
        }
    };

    private submitDelete = async () => {
        const saved = this.state.saved;
        if (!saved) return;
        this.setState({ dialogBusy: true, dialogError: null });
        const gen = this.chartGen;
        try {
            await this.request('charts.delete', { id: saved.id });
            if (!this.mounted) return;
            if (!this.stillShowing(gen, saved.id)) {
                this.setState({ dialog: null, dialogBusy: false });
                this.loadCharts();
                return;
            }
            this.setState({ saved: null, dialog: null, dialogBusy: false });
            this.navigate(null, false);
            this.scheduleUrl();
            this.toast('Chart deleted. What is on screen is kept as an unsaved chart.');
            this.props.componentEvents.fireComponentEvent('onChartDeleted', { chartId: saved.id });
            this.loadCharts();
        } catch (e) {
            if (!this.mounted) return;
            // The dialog shows the error only while it still belongs to the chart on screen.
            if (gen === this.chartGen) this.setState({ dialogBusy: false, dialogError: errorText(e) });
            else this.toast(`Not done: ${errorText(e)}`);
        }
    };

    private onRevert = () => {
        const saved = this.state.saved;
        if (!saved) return;
        const chart = this.liveAdjusted(saved.state, Date.now());
        this.setState({ chart, saved: { ...saved, state: chart }, history: emptyHistory(chart), dialog: null });
    };

    // ----- export -----

    /** The pen a calculation refers to: by id first, else by name (the one rule everywhere). */
    private resolvePen(pens: PenState[], ref: string): PenState | undefined {
        // {#p1} is a stored id reference: that pen or none (never a pen that happens to be
        // named like it).
        if (ref.startsWith('#')) return pens.find((p) => p.id === ref.slice(1));
        const byId = pens.find((p) => p.id === ref);
        if (byId) return byId;
        // A name two pens share refers to neither: the calculation says so instead of
        // quietly using one of them.
        const named = pens.filter((p) => this.penName(p).toLowerCase() === ref.toLowerCase());
        return named.length === 1 ? named[0] : undefined;
    }

    /** An expression with its pen names replaced by the pens' ids, so it keeps its inputs. */
    private exprWithIds(expr: string, pens: PenState[]): string {
        return expr.replace(/\{\s*([^{}]+?)\s*\}/g, (all, ref: string) => {
            const p = this.resolvePen(pens, ref);
            return p ? `{#${p.id}}` : all;
        });
    }

    /** Pens an export needs: the visible ones and everything visible calculated pens use. */
    private exportedPens(chart: ChartState): Set<string> {
        const out = new Set<string>();
        const visit = (p: PenState, depth: number) => {
            if (depth > 20 || out.has(p.id)) return;
            out.add(p.id);
            if (p.kind === 'calc' && p.expr) {
                try {
                    for (const ref of references(parse(p.expr))) {
                        const t = this.resolvePen(chart.pens, ref);
                        if (t) visit(t, depth + 1);
                    }
                } catch {
                    // An invalid expression needs nothing.
                }
            }
        };
        chart.pens.filter((p) => p.visible).forEach((p) => visit(p, 0));
        return out;
    }

    private onExport = async (kind: 'csv' | 'xlsx') => {
        const chart = this.state.chart;
        const title = this.state.saved?.title ?? '';
        const now = Date.now();
        const start = chart.start;
        const end = chart.live ? now : Math.min(chart.end, now);
        const visible = chart.pens.filter((p) => p.visible);
        if (!visible.length) {
            this.toast('Add pens before exporting.');
            return;
        }
        const tags = this.neededTagPens(chart).map((p) => ({ id: p.id, path: p.path! }));
        this.setState({ exporting: 'Exporting…' });
        // Bindings on output learn the exact range of this export now, not only when a live
        // chart has moved a twentieth of its span.
        if (chart.pens.some((p) => p.kind === 'bound')) {
            this.writeOutput(true, end);
            // Until the export has its rows, the binding is not sent elsewhere by live ticks.
            this.outputHold = true;
        }
        try {
            // A bound pen that follows the range may not have its rows for this range yet:
            // wait a little for the binding, then refuse rather than export old rows.
            const used = this.exportedPens(chart);
            const behind = () => chart.pens.filter((p) => p.kind === 'bound' && used.has(p.id))
                .map((p) => ({ p, def: this.boundPens().find((b) => b.id === p.ref) }))
                .filter((x) => x.def && !boundCovers(x.def, start, end));
            for (let waited = 0; behind().length && waited < 10_000; waited += 250) {
                if (waited === 0) this.setState({ exporting: 'Waiting for bound pen data…' });
                await new Promise((r) => window.setTimeout(r, 250));
                if (!this.mounted) return;
            }
            const missing = chart.pens.filter((p) => p.kind === 'bound' && used.has(p.id)
                && !this.boundPens().some((b) => b.id === p.ref));
            if (missing.length) {
                throw new Error(`${missing.map((p) => `${this.penName(p)} (no bound pen '${p.ref}' in props.boundPens)`).join(', ')}: `
                    + 'nothing to export for it.');
            }
            const late = behind();
            if (late.length) {
                throw new Error(`${late.map((x) => this.penName(x.p)).join(', ')}: the binding has not delivered rows `
                    + 'for this range yet. Try again in a moment.');
            }
            this.outputHold = false;
            this.scheduleOutput();
            // The rows of the pens as they were when the export started, by their references,
            // even if the chart is edited while it runs.
            const bound = this.boundPens();
            const boundOf = (p: PenState): PenData | undefined => bound.find((b) => b.id === p.ref)?.data;
            const msg = await runExport({
                kind,
                tags,
                // (Columns named by the tag's whole path, or the name set on the chart.)
                pens: visible.map((p) => ({ id: p.id, name: p.kind === 'tag' && !p.name && p.path ? p.path : this.labelOf(p.id).text, unit: this.penUnit(p), source: this.penSource(p),
                    kind: p.kind, data: p.kind === 'bound' ? boundOf(p) : undefined })),
                calculate: (raw) => {
                    const inputs: Record<string, PenResult> = {};
                    chart.pens.forEach((p) => {
                        if (raw[p.id]) inputs[p.id] = { data: raw[p.id] };
                        else if (p.kind === 'bound' && boundOf(p)) inputs[p.id] = { data: boundOf(p) };
                    });
                    return this.evaluateCalcs(chart.pens, inputs);
                },
                info: { title, start, end, timeZone: this.tz, exportedAt: now,
                    exportedBy: this.state.user.displayName || this.state.user.userName },
                request: (op, payload) => this.request(op, payload),
                progress: (text) => this.mounted && this.setState({ exporting: text })
            });
            if (this.mounted) {
                this.setState({ exporting: null });
                this.toast(`Exported ${msg}`);
            }
        } catch (e) {
            if (this.outputHold) {
                this.outputHold = false;
                this.scheduleOutput();
            }
            if (this.mounted) {
                this.setState({ exporting: null, notice: { kind: 'error', text: e instanceof ExportTooLarge
                    ? `Export too large. ${e.message}` : `Export failed: ${errorText(e)}` } });
            }
        }
    };

    // ----- rendering -----

    private renderPens(data: Record<string, PenResult>): RenderPen[] {
        const chart = this.state.chart;
        return chart.pens.map((p) => ({
            id: p.id,
            name: fullLabel(this.labelOf(p.id)),
            unit: this.shownUnit(p),
            format: this.penFormat(p) || undefined,
            color: p.color,
            dash: penDash(chart.pens, p),
            visible: p.visible,
            discrete: this.penDiscrete(p),
            line: p.line,
            style: this.penStyle(p),
            data: data[p.id]?.data,
            compare: this.compareData()[p.id],
            states: this.penStates(p),
            stateColors: this.penStateColors(p),
            limits: this.penLimits(p) ?? undefined
        }));
    }

    /** How a numeric pen is drawn: as set on the chart, else as its binding asks, else a line. */
    private penStyle(p: PenState): PenStyle {
        if (p.style) return p.style;
        if (p.kind === 'bound') return this.boundPens().find((b) => b.id === p.ref)?.style ?? 'line';
        return 'line';
    }

    /**
     * The colours of a pen's states: the configuration's, then the chart's for this pen, then the
     * binding's, each over the one before. (Undefined when none is set: automatic colours.)
     */
    private penStateColors(p: PenState): Record<string, string> | undefined {
        const out: Record<string, string> = { ...parseStateColors((this.state.config?.stateColors ?? []).join('\n')) };
        Object.assign(out, p.stateColors ?? {});
        if (p.kind === 'bound') Object.assign(out, this.boundPens().find((b) => b.id === p.ref)?.stateColors ?? {});
        return Object.keys(out).length ? out : undefined;
    }

    /** Option, axis layout and geometry, rebuilt only when what they show changed. */
    private chartModel(pens: RenderPen[], data: Record<string, PenResult>) {
        const chart = this.state.chart;
        const notes = [...chart.notes, ...this.boundNotes(), ...this.historianNotes()];
        const key = [chart, data, this.compareData(), this.state.size.w, this.state.size.h, this.state.alarms, this.state.hnotes,
            this.state.showNotes,
            this.state.tagInfo, this.props.props.boundPens, this.props.props.annotations, this.tz, this.state.loaded];
        if (key.every((k, i) => k === this.optionCache.key[i])) {
            return this.optionCache;
        }
        const end = chart.end;
        const axisPens = pens.map((p) => {
            const st = chart.pens.find((x) => x.id === p.id)!;
            return {
                id: p.id, unit: p.unit, side: st.axis, visible: p.visible, discrete: p.discrete, plot: st.plot,
                data: p.data, extra: p.compare?.map((c) => c.data), linear: p.line !== 'step',
                limits: p.limits?.levels.map((l) => l.value), bars: p.style === 'bar' && !p.discrete ? { now: Date.now() } : undefined
            };
        });
        // (A dashboard tile does not scroll: its plots may be shorter, so the date under the time axis stays in view.)
        const { layout, geometry: g, autoStacked } = arrange(axisPens, chart.start, end, chart.stacked, chart.axes, this.state.size.w,
            this.state.size.h, chart.plotMode ?? 'unit', !!chart.onePlot, this.props.props.display === 'clean' ? TILE_MIN_PLOT : undefined);
        // (Each step lane's header: its label and the colour key of its states, fitted to the lane.)
        const headed = pens.map((p) => {
            const lane = layout.lanes.indexOf(p.id);
            return lane >= 0 && g.lanes[lane] ? { ...p, laneHead: this.laneHead(p, g.lanes[lane].width) } : p;
        });
        const option = buildOption({
            // (Drawn up to the time the data was read, the same cutoff the readings use, not the
            // clock at drawing: else "last read" moved whenever anything redrew.)
            pens: headed, layout, geometry: g, start: chart.start, end, until: chart.live ? end : Math.min(end, Date.now(), this.state.loaded?.asOf ?? Infinity), tz: this.tz,
            now: Date.now(), live: chart.live,
            markers: chart.markers, band: chart.band, notes, alarms: this.state.alarms
        });
        this.optionCache = { key, option, layout, geometry: g, autoStacked };
        return this.optionCache;
    }

    private measureLane = textMeasurer('10px sans-serif');
    private measureLaneBold = textMeasurer('600 10px sans-serif');

    /**
     * A step lane's header: the pen's label and the colour key of the states in its data (up to
     * five, then "+2"), fitted to the lane's width; the key gives way before the label does.
     */
    private laneHead(p: RenderPen, width: number): NonNullable<RenderPen['laneHead']> {
        const states = p.data ? distinctStates(p.data).filter((v) => v !== null) : [];
        let key = states.slice(0, 5).map((v) => ({ text: formatValue(v, p.format, undefined, p.states),
            color: stateColor(v, p.color, p.states, STATE_PALETTE, p.stateColors) }));
        const keyWidth = (list: typeof key) => list.reduce((n, k) => n + 8 + 3 + 8 + this.measureLane(k.text), 0) + (states.length > list.length ? 30 : 0);
        const label = this.labelOf(p.id);
        const want = Math.min(this.measureLaneBold(fullLabel(label)), 140);
        while (key.length && width - keyWidth(key) < want) key = key.slice(0, -1);
        return { label: fitLabel(label, width - keyWidth(key) - 4, this.measureLaneBold).text, key, more: states.length - key.length };
    }

    /** A comparison in a box's tooltip: as the legend says it, and the time of the value shown ("1 week earlier, 20 Nov 18:15"). */
    private compareTitle(cv: CompareCurve, t: number): string {
        const at = comparedAt(cv, t, this.tz, this.state.chart.start);
        return at ? `${cv.label}, ${at}` : cv.label;
    }

    /** A comparison's x-trace box id (the first keeps the one it always had). */
    private compareBoxId(penId: string, c: CompareCurve): string {
        return c.index === 0 ? `${penId}:cmp` : `${penId}:cmp${c.index}`;
    }

    /** A comparison's value at a time (see compareValueText), or null where it has none. */
    private compareValue(p: RenderPen, cv: CompareCurve, c: Sample | null): string | null {
        return compareValueText(c, { format: p.format, unit: p.unit, states: p.states, discrete: p.discrete },
            cv.data.mode === 'agg' ? spanWords(Math.round(typicalStep(cv.data) / 1000) * 1000) : undefined);
    }

    /** A pen's reading at a time, as the trace boxes and the phone readout say it. */
    private reading(p: RenderPen, t: number): Reading {
        const r = this.readingOf(p, t);
        // Beyond a limit: a small mark after the value ("▲ Hi"), in the box's tooltip with the limit.
        const v = r.s?.v;
        const over = typeof v === 'number' && p.limits && !p.discrete ? limitBreach(v, p.limits.levels) : null;
        if (!over) return r;
        const high = over.level === 'hi' || over.level === 'hihi';
        // (A tag's setpoint now, on a range in the past: "▲ current Hi", "above current Hi 82.0 %".)
        const words = breachWords(over, formatValue(over.value, p.format, p.unit));
        return { ...r, limit: { mark: high ? '▲' : '▼', name: `${over.current ? 'current ' : ''}${LIMIT_NAMES[over.level]}`,
            color: LIMIT_INK[over.level], words } };
    }

    private readingOf(p: RenderPen, t: number): Reading {
        const chart = this.state.chart;
        // Bars per period: the bar under the time, said with what it is ("sum") and its period.
        const bar = p.data?.ends ? this.barAt(p, t) : null;
        if (bar) return bar;
        const { s, held: held0, estimated: est0, stored, future, heldSince } = this.readAt(p, t);
        const pending = this.pendingRead() && chart.pens.find((x) => x.id === p.id)?.kind !== 'bound';
        // (A point read from aggregated data is a bucket's average, and says so.)
        const average = !pending && !!s && s.v !== null && this.fromAverages(p.data, s);
        const held = held0 && !pending;
        const estimated = est0 && !pending;
        const valueText = pending ? 'loading…' : future ? 'no reading yet' : s === null ? 'no data'
            : s.q === GAP ? this.storedGapText(p.data, s, t)
            : s.v === null ? this.badText(p.data, s, t, 'bad quality')
            : formatValue(s.v, p.format, p.discrete ? undefined : p.unit, p.states);
        // (A sparse pen read from a stored point near the trace: that point's own time.)
        const quality = marks([s && s.q === 1 && 'uncertain', held && s && `held from ${this.sampleWhen(s.t, t)}`, estimated && 'interpolated',
            average && p.data && `avg of ${spanWords(Math.round(typicalStep(p.data) / 1000) * 1000)}`,
            stored !== null && !pending && `stored ${formatShort(stored, this.tz, 'none').slice(0, 5)}`,
            heldSince !== undefined && !pending && `held from ${this.sampleWhen(heldSince, t)}`]);
        const color = p.discrete && s && s.v !== null ? stateColor(s.v, p.color, p.states, STATE_PALETTE, p.stateColors) : p.color;
        return { s, text: valueText + quality, muted: s === null || s.v === null || held, held, note: pending ? '' : this.sampleNote(p, t), color };
    }

    /**
     * A pen's bars in its Pens tab row: how many, whether the last one is still filling, and its
     * value when it reaches beyond the plot (its cap on the chart says it too).
     */
    private barStat(pen: PenState, d: PenData, layout: AxisLayout | null): PenRow['bars'] {
        const ends = d.ends!;
        const { start, end } = this.state.chart;
        const now = Date.now();
        // (The bars in view: the data may hold more, read for a wider range before.)
        const shown = d.t.map((_, i) => i).filter((i) => ends[i] > start && d.t[i] < end);
        const last = shown.length ? shown[shown.length - 1] : -1;
        const running = last >= 0 && ends[last] > now && d.t[last] <= now;
        const axis = layout?.axes.find((a) => a.penIds.includes(pen.id));
        const v = last >= 0 ? d.v[last] : null;
        const beyond = running && axis && typeof v === 'number' && (v > axis.max || v < axis.min);
        const format = this.penFormat(pen);
        const unit = this.shownUnit(pen);
        return { count: shown.length, running,
            beyond: beyond ? `${formatValue(v as number, pen.bars?.value === 'count' ? '' : format, unit || undefined)}, ${v as number > axis!.max ? 'above' : 'below'} the plot` : undefined };
    }

    /** The bar of a pen shown as one bar per period that holds a time, or null. */
    private barAt(p: RenderPen, t: number): Reading | null {
        const d = p.data!;
        const ends = d.ends!;
        let k = -1;
        for (let i = 0; i < d.t.length; i++) if (d.t[i] <= t && t < ends[i]) { k = i; break; }
        // (The gateway says "average", "minimum" ...; the box says it short: avg, min, max.)
        const spec = this.state.chart.pens.find((x) => x.id === p.id)?.bars;
        const what = spec?.value ?? ({ average: 'avg', mean: 'avg', minimum: 'min', maximum: 'max' } as Record<string, string>)[d.barValue ?? 'avg'] ?? d.barValue ?? 'avg';
        if (k < 0) return { s: null, text: 'no data', muted: true, held: false, note: 'No bar at this time', color: p.color };
        const v = d.v[k];
        const now = Date.now();
        const chart = this.state.chart;
        // The period that holds now is still filling: "so far".
        const cut = barCut(d.t[k], ends[k], chart.start, chart.end, now, chart.live);
        const partial = cut.running;
        // The same words for every bar's period ("27 Nov 05:00 to 06:00", "27 Nov 23:00 to now").
        const period = barPeriodWords(d.t[k], ends[k], now, this.tz, chart.start);
        // The box says what the bar is and its period ("sum of 27 Nov 08:00 to 09:00"); whether
        // its period reaches beyond the view is said in its tooltip (the bar fades out to that edge).
        const penUnit = this.penUnit(chart.pens.find((x) => x.id === p.id) ?? ({} as PenState));
        const lead = spec ? barTraceWord(spec.value, penUnit) : `${what} of`;
        const word = `${lead} ${period}`;
        const names: Record<string, string> = { sum: 'Sum', avg: 'Average', median: 'Median', min: 'Minimum', max: 'Maximum', count: 'Count' };
        const beyond = barCutWords(cut);
        const detail = `${word}${beyond ? `, ${beyond}` : ''}`;
        const note = `${names[what] ?? what} of ${period}${partial ? ', so far: the period has not ended yet' : ''}`
            + `${beyond ? `\nThe period ${beyond}: its value includes values outside it.` : ''}`;
        const value = typeof v === 'number' ? formatValue(v, what === 'count' ? '' : p.format, p.unit || undefined) : v === null ? 'bad quality' : String(v);
        const text = value + marks([partial && 'so far']);
        return { s: { t: d.t[k], v, q: 192, interpolated: false }, text, muted: v === null || partial, held: false, word, detail, note,
            color: p.color };
    }

    private traceView(t: number, pinned: boolean, pens: RenderPen[], layout: AxisLayout, g: Geometry): TraceView {
        const chart = this.state.chart;
        const x = xOf(g, t, chart.start, chart.end);
        const boxes: TraceView['boxes'] = [];
        type Item = { id: string; y: number; height: number; name: string; short: string; value: string; color: string; muted?: boolean;
            tag?: string; word?: string; title: string; home?: [number, number]; limit?: Reading['limit']; lines?: 1 | 2 };
        const byPlot = new Map<number, Item[]>();
        const add = (plot: number, item: Item) => {
            if (!byPlot.has(plot)) byPlot.set(plot, []);
            // Its own plot or lane: a value shown without the pen name must stay beside it.
            const r = plot >= 1000 ? g.lanes[plot - 1000] : g.plots[plot];
            if (r) item.home = [r.top, r.top + r.height];
            byPlot.get(plot)!.push(item);
        };
        const phone = this.isPhone();
        for (const p of pens) {
            // (A pen whose current data has not come still shows its comparison.)
            const curves = p.compare ?? [];
            if (!p.visible || (!p.data && !curves.length)) continue;
            const label = this.labelOf(p.id);
            // The same label as the legend, fitted to a box; the shortest one when boxes crowd.
            const name = fitLabel(label, 170, this.measureTrace).text;
            const short = shortestLabel(label);
            const r0 = this.reading(p, t);
            const title = `${label.full}: ${r0.word ? `${r0.word} ` : ''}${r0.text}${r0.limit ? `, ${r0.limit.words}` : ''}${r0.note ? `\n${r0.note}` : ''}`;
            if (p.discrete) {
                // (On a phone a lane's box would cover the lane it reads: its state is in the readout.)
                if (phone) continue;
                const lane = layout.lanes.indexOf(p.id);
                const r = g.lanes[lane];
                // (Its swatch is the state's own colour in the lane.)
                if (r) add(1000 + lane, { id: p.id, y: r.top + r.height / 2, height: 20, name, short, value: r0.text, title,
                    color: r0.color, muted: r0.s === null || r0.s.v === null });
                // Each earlier period's state in a box of its own: its strip is too thin for a label
                // (or, with many comparisons on a low lane, not drawn at all).
                if (r) curves.forEach((cv) => {
                    const c = sampleAt(cv.data, t, false);
                    const was = compareValueText(c, { format: p.format, states: p.states, discrete: true })!;
                    const tag = compareTraceTag(cv, t, this.tz, chart.start);
                    add(1000 + lane, { id: this.compareBoxId(p.id, cv), y: r.top + r.height / 2 + 1 + cv.index, height: 20,
                        // (In the state's colour, as its lane and the current box are.)
                        name: `${tag} · ${name}`, short, value: was, title: `${this.compareTitle(cv, t)} · ${label.full}: ${was}`,
                        color: c && c.v !== null ? stateColor(c.v, p.color, p.states, STATE_PALETTE, p.stateColors) : p.color, muted: true, tag });
                });
                continue;
            }
            const axis: Axis | undefined = layout.axes.find((a) => a.penIds.includes(p.id));
            if (!axis) continue;
            const r = g.plots[axis.plot];
            const s = r0.s;
            const y = s && typeof s.v === 'number' ? yOf(r, s.v, axis.min, axis.max) : r.top + r.height / 2;
            if (p.data) {
                const lines = boxLines({ value: r0.text, name, word: r0.word, extra: r0.limit ? r0.limit.name.length + 2 : 0 });
                const height = lines === 2 ? TRACE_BOX_H2 : TRACE_BOX_H;
                // (A bar beyond the plot: the box past its cap's label, which says the value too, never over it.)
                const capped = p.style === 'bar' && s && typeof s.v === 'number' && (s.v > axis.max || s.v < axis.min);
                const want = capped ? capTraceY(r.top, r.height, s!.v as number > axis.max, height) : y;
                add(axis.plot, { id: p.id, y: Math.max(r.top, Math.min(r.top + r.height, want)), height,
                    lines, name, short, value: r0.text, word: r0.word, title, color: p.color, muted: r0.muted, limit: r0.limit });
            }
            for (const cv of curves) {
                const c = sampleAt(cv.data, t, p.line === 'linear' && !p.discrete);
                // (A bad earlier reading says so, as the current one does; an average says so too.)
                const value = this.compareValue(p, cv, c);
                if (c && value !== null) {
                    const cy = typeof c.v === 'number' ? yOf(r, c.v, axis.min, axis.max) : r.top + r.height / 2;
                    const tag = compareTraceTag(cv, t, this.tz, chart.start);
                    const lines = boxLines({ value, name: `${tag} · ${name}` });
                    add(axis.plot, { id: this.compareBoxId(p.id, cv), y: Math.max(r.top, Math.min(r.top + r.height, cy)),
                        height: lines === 2 ? TRACE_BOX_H2 : TRACE_BOX_H, lines,
                        name: `${tag} · ${name}`, short, value, title: `${this.compareTitle(cv, t)} · ${label.full}: ${value}`,
                        color: compareColor(p.color, cv.index), muted: true, tag });
                }
            }
        }
        // All the trace's boxes laid out together over the plots and lanes (on a stacked chart a
        // plot can be lower than its boxes), so none of them overlap.
        const items = [...byPlot.values()].flat();
        const rects = [...g.plots, ...g.lanes];
        if (items.length && rects.length) {
            const minY = Math.min(...rects.map((r) => r.top)) - 2;
            const maxY = Math.max(...rects.map((r) => r.top + r.height)) + 2;
            layoutLabels(items.map((i) => ({ id: i.id, y: i.y, height: i.height })), minY, maxY).forEach((l) => {
                const it = items.find((i) => i.id === l.id)!;
                boxes.push({ id: l.id, top: l.top, y: l.y, name: it.name, short: it.short, value: it.value, word: it.word, title: it.title,
                    color: it.color, muted: it.muted, tag: it.tag, home: it.home, lines: it.lines,
                    ...(it.limit ? { limit: { mark: it.limit.mark, name: it.limit.name, color: it.limit.color } } : {}) });
            });
        }
        const span = chart.end - chart.start;
        // (The short form, used when badges crowd, keeps the date when the range spans days.)
        return { t, x, header: formatLong(t, this.tz, span < 120_000), short: formatShort(t, this.tz, shortDateParts(chart.start, chart.end, this.tz),
            span < 120_000), pinned, boxes };
    }

    /**
     * A pen's value at a time, the one reading the trace and the legend both show. Between stored
     * points far apart on screen (lab samples hours apart) a value read off the line is an
     * estimate: within 6 px of a stored point it is that point, further away it is "interpolated".
     * A pen with no sample in the whole range shows the earlier value it holds ("held").
     */
    private readAt(p: RenderPen, t: number, snap = true): { s: Sample | null; held: boolean; estimated: boolean; stored: number | null; future?: boolean; heldSince?: number } {
        if (!p.data) return { s: null, held: false, estimated: false, stored: null };
        const chart = this.state.chart;
        // Later than now, or than the read of a range that is not live: nothing has been read
        // there yet, and the last value is no reading of that time. (Bound pens may hold planned
        // values: they read on.)
        const readUntil = chart.live ? Date.now() : Math.min(Date.now(), this.state.loaded?.asOf ?? Date.now());
        if (t > readUntil + 1000 && chart.pens.find((x) => x.id === p.id)?.kind !== 'bound') {
            return { s: null, held: false, estimated: false, stored: null, future: true };
        }
        let s = sampleAt(p.data, t, p.line === 'linear' && !p.discrete);
        let estimated = false;
        // The stored point a sparse pen's value was read from, when the trace snapped to it.
        let stored: number | null = null;
        if (s?.interpolated && s.between) {
            const perPx = (chart.end - chart.start) / Math.max(1, this.optionCache.geometry?.plotWidth ?? this.state.size.w);
            const [a, b] = s.between;
            // (Only a gap well beyond the pen's usual spacing: a tag logged every minute and seen
            // zoomed in is not an estimate worth a mark. A bound pen (lab samples, SQL rows) is a
            // set of separate readings: any long stretch is an estimate.)
            const bound = chart.pens.find((x) => x.id === p.id)?.kind === 'bound';
            // (A tag's history mixes rates (a deadband, a backfill once a minute next to live values
            // every second): only a gap of a quarter of an hour or more is worth a mark there.)
            const sparse = b - a > 12 * perPx && (bound || (b - a > 3 * typicalStep(p.data) && b - a >= 15 * 60_000));
            // (Only an earlier point: a sample taken after the time pointed at is no reading of it.)
            const near = a;
            // Near a stored point the trace reads that point, if it lies in the range on screen
            // (a sample after the range's end is not a reading of this range).
            if (snap && Math.abs(t - near) <= 6 * perPx && near >= chart.start && near <= chart.end) {
                s = sampleAt(p.data, near, false);
                if (sparse) stored = near;
            } else {
                estimated = sparse;
            }
        }
        const w = windowOf(p.data.t, chart.start, chart.end);
        // (A step lane keeps its state by nature: "held" is said of line pens only.)
        const held = !p.discrete && s !== null && s.v !== null && !s.interpolated && s.t < chart.start && w[0] === w[1];
        // A line pen past its last stored point by more than its usual spacing: the value is held
        // from that point, which is said with its time. (A step lane holds by nature.)
        let heldSince: number | undefined;
        if (!held && !p.discrete && s !== null && s.v !== null && !s.interpolated && s.t < t) {
            const perPx = (chart.end - chart.start) / Math.max(1, this.optionCache.geometry?.plotWidth ?? this.state.size.w);
            const bound = chart.pens.find((x) => x.id === p.id)?.kind === 'bound';
            // (A bound pen past its last row carries that row forward from the first instant: a lab
            // value two hours old is no reading of now.)
            const last = p.data.t[p.data.t.length - 1] === s.t;
            if (bound ? last && t - s.t > perPx : t - s.t > Math.max(3 * typicalStep(p.data), 4 * perPx, 15 * 60_000)) heldSince = s.t;
        }
        return { s, held, estimated, stored, heldSince };
    }

    /** Flags for the notes on screen, at the top of the plot of each note's pen. */
    private noteFlags(g: Geometry | null, layout: AxisLayout | null): NoteFlag[] {
        if (!g || !layout) return [];
        const c = this.state.chart;
        const notes = [...c.notes, ...this.boundNotes(), ...this.historianNotes()];
        const out: NoteFlag[] = [];
        for (const n of notes) {
            const end = n.t2 ?? n.t;
            if (end < c.start || n.t > c.end) continue;
            let rect = g.plots[0] ?? g.lanes[0];
            if (n.penId) {
                const lane = layout.lanes.indexOf(n.penId);
                const axis = layout.axes.find((a) => a.penIds.includes(n.penId!));
                rect = lane >= 0 ? g.lanes[lane] : axis ? g.plots[axis.plot] : rect;
            }
            if (!rect) continue;
            const when = n.t2 ? `${formatLong(n.t, this.tz)} to ${formatLong(n.t2, this.tz)}` : formatLong(n.t, this.tz);
            const pen = n.penId ? c.pens.find((x) => x.id === n.penId) : undefined;
            const editable = n.id.startsWith('h:') && this.canNote();
            out.push({ id: n.id, x: xOf(g, Math.max(n.t, c.start), c.start, c.end), y: rect.top + 1, color: n.color ?? '#52514e',
                text: `${n.text}\n${when}${pen ? `\nOn ${this.shortLabel(pen)}` : ''}${editable ? '\nClick to change or delete' : `\n${this.noteSource(n.id)}`}`, open: editable });
        }
        return out;
    }

    /** Where a note that cannot be changed here comes from, and so where to change it. */
    private noteSource(id: string): string {
        if (id.startsWith('bound')) return 'From the view (a binding): change it where the binding reads it.';
        if (id.startsWith('h:')) return this.state.user.authenticated ? 'From the historian: your role may not change notes here.' : 'From the historian: sign in to change notes.';
        return 'Kept with this chart.';
    }

    private openNoteById = (id: string) => {
        const n = this.state.hnotes.find((x) => `h:${x.id}` === id);
        if (n && this.canNote()) this.setState({ dialog: { kind: 'note', t: n.time, edit: n }, dialogError: null });
    };

    /** The alarm periods in the range: what, on which pen, how urgent, when; a click shows it. */
    private renderAlarmList() {
        const c = this.state.chart;
        const items = this.state.alarms.slice().sort((a, b) => b.active - a.active);
        return (
            <div className="pcu-alarmlist" role="dialog" aria-label="Alarm periods" data-testid="pcu-alarm-list" tabIndex={-1}
                ref={this.focusOnOpen}>
                <div className="pcu-alarmlist__head">
                    <span>{plural(items.length, 'alarm period')} in this range</span>
                    <button type="button" className="pcu-icon" aria-label="Close" data-testid="pcu-alarm-list-close"
                        onClick={() => this.setState({ alarmList: false })}>×</button>
                </div>
                <table>
                    <thead><tr><th>Alarm</th><th>Pen</th><th>Priority</th><th>Active</th><th>Cleared</th></tr></thead>
                    <tbody>
                        {items.map((a, i) => {
                            const pen = c.pens.find((p) => p.path && a.path.toLowerCase().includes(p.path.replace(/^\[[^\]]*\]/, '').toLowerCase()));
                            return (
                                <tr key={`${a.path}${a.active}${i}`} data-testid="pcu-alarm-row" tabIndex={0}
                                    title="Show this period on the chart"
                                    onClick={() => this.showPeriod(a.active, a.clear ?? Date.now(), a.clear === undefined)}
                                    onKeyDown={(e) => { if (e.key === 'Enter') this.showPeriod(a.active, a.clear ?? Date.now(), a.clear === undefined); }}>
                                    <td className="pcu-alarmlist__name"><span className="pcu-alarmlist__dot" style={{ background: alarmColor(a.priorityLevel) }} />{a.label || a.name}</td>
                                    <td className="pcu-alarmlist__pen">{pen ? this.shortLabel(pen) : a.path}</td>
                                    <td className="pcu-alarmlist__prio">{a.priority}</td>
                                    <td className="pcu-alarmlist__from">{formatShort(a.active, this.tz, 'date')}</td>
                                    <td className={a.clear ? 'pcu-alarmlist__cleared' : 'pcu-alarmlist__active'}>{a.clear ? formatShort(a.clear, this.tz, 'date') : 'Still active'}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        );
    }

    /**
     * Every comparison, from the legend's "+N" (those that do not fit in its head): each with its
     * dash and start, and a tap brings it forward on the chart (again: lets go), as its key does.
     */
    private renderCompareList(comparisons: Comparison[], what: (c: Comparison) => string, on: number | null, tap: (k: number) => void) {
        const s = this.state;
        return (
            <div className="pcu-alarmlist pcu-cmplist" role="dialog" aria-label="Comparisons" data-testid="pcu-compare-list" tabIndex={-1}
                ref={this.focusOnOpen}>
                <div className="pcu-alarmlist__head">
                    <span>{plural(comparisons.length, 'comparison')}: tap one to bring it forward</span>
                    <button type="button" className="pcu-icon" aria-label="Close" data-testid="pcu-compare-list-close"
                        onClick={() => this.setState({ cmpList: false })}>×</button>
                </div>
                {comparisons.map((c) => (
                    <button key={c.key} type="button" className={`pcu-cmplist__row${on === c.index ? ' pcu-cmplist__row--on' : ''}`}
                        data-testid="pcu-compare-list-row" data-key={c.key} aria-pressed={s.cmpPinned === c.index}
                        title={`${what(c)}, drawn in a lighter shade on the same axes, in this dash.`}
                        onPointerEnter={(e) => { if (e.pointerType === 'mouse') this.pointCompare(c.index); }}
                        onPointerLeave={(e) => { if (e.pointerType === 'mouse') this.pointCompare(null); }}
                        onClick={() => tap(c.index)}>
                        <Swatch pen={{ color: compareColor('#52514e', c.index), dash: 'solid', style: 'line' }}
                            compareDash={COMPARE_DASHES[c.index % COMPARE_DASHES.length]} />
                        <span className="pcu-cmplist__label">{c.label}</span>
                        <span className="pcu-cmplist__state">{s.cmpPinned === c.index ? 'In front' : ''}</span>
                    </button>
                ))}
            </div>
        );
    }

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
     * Where a reading comes from, for a trace box's tooltip: a stored value at its time, a value read
     * off the line between two, a bucket's average, a live value.
     */
    private sampleNote(p: RenderPen, t: number): string {
        if (!p.data) return '';
        const r = this.readAt(p, t);
        if (r.future) return 'No reading yet at this time';
        if (!r.s) return '';
        // What a point on the line is, point by point: a live value (after the last history read,
        // whatever came before), a bucket's average (aggregated data) or a stored value.
        const agg = p.data.mode === 'agg';
        // (An aggregated point is the average of a span, said with the span's length.)
        const bucket = agg ? spanWords(Math.round(typicalStep(p.data) / 1000) * 1000) : '';
        const what = (x: number, many: boolean) => x > this.lastReadEnd && this.state.chart.live
            ? (agg ? (many ? 'averages of live values' : 'the average of the live values up to') : many ? 'live values' : 'a live value')
            : agg ? (many ? `averages of ${bucket} spans` : `the average of the ${bucket} up to`) : (many ? 'stored values' : 'a stored value');
        if (r.s.interpolated && r.s.between && what(r.s.between[0], true) !== what(r.s.between[1], true)) {
            return `Read off the line between ${what(r.s.between[0], false)} at ${formatLong(r.s.between[0], this.tz)} and ${what(r.s.between[1], false)} at ${formatLong(r.s.between[1], this.tz)}`;
        }
        if (r.s.interpolated && r.s.between) {
            return `Read off the line between ${what(r.s.between[1], true)} at ${formatLong(r.s.between[0], this.tz)} and ${formatLong(r.s.between[1], this.tz)}`;
        }
        const v = what(r.s.t, false);
        return `${v[0].toUpperCase()}${v.slice(1)}${v.endsWith('up to') ? '' : ' at'} ${formatLong(r.s.t, this.tz)}`;
    }

    /**
     * Whether a history read for the range on screen is still on its way and the data at hand does
     * not cover it (another range, or far coarser): values read now would be the old range's.
     */
    private pendingRead(): boolean {
        const { loading, loaded, chart } = this.state;
        // (Data that does not cover the range is never a reading for it, also in the moment
        // before its read starts.)
        if (!this.neededTagPens(chart).length) return false;
        if (!loaded) return true;
        // (A range ending later than its read was read up to the time of the read: the rest is still
        // to come, not a read on its way.)
        const wanted = Math.min(chart.end, loaded.asOf ?? chart.end);
        if (chart.start < loaded.start || (!chart.live && wanted > loaded.end + 1)) return true;
        return loading > 0 && loaded.aggregated && (chart.end - chart.start) * 4 < loaded.end - loaded.start;
    }

    /** The legend's pens, in the Pens tab's order (step lanes last; a hidden pen keeps its place). */
    private legendPens(pens: RenderPen[], data: Record<string, PenResult>, clean: boolean): LegendPen[] {
        const chart = this.state.chart;
        const ordered = [...pens.filter((x) => !x.discrete), ...pens.filter((x) => x.discrete)];
        // The phone's Pens sheet heads its pens as the Pens tab does: by plot, step lanes, hidden.
        const plotOf = new Map<string, number>();
        const plotUnits = new Map<number, string[]>();
        this.optionCache.layout?.axes.forEach((a) => {
            a.penIds.forEach((id) => plotOf.set(id, a.plot + 1));
            if (a.unit) plotUnits.set(a.plot + 1, [...(plotUnits.get(a.plot + 1) ?? []), a.unit]);
        });
        const groupOf = (pen: RenderPen) => penGroup({ discrete: pen.discrete, plot: pen.visible ? plotOf.get(pen.id) ?? 0 : 0,
            plotUnits: (plotUnits.get(plotOf.get(pen.id) ?? 0) ?? []).join(', ') });
        const grouped = showGroups(this.optionCache.layout?.plots ?? 1, new Set(ordered.map((x) => groupOf(x).key)).size);
        return ordered.filter((x) => !(clean && x.discrete)).map((pen) => {
            const st = chart.pens.find((x) => x.id === pen.id)!;
            const r = data[pen.id];
            const d = r?.data;
            const label = this.labelOf(pen.id);
            const info = this.info(st);
            const infoError = st.kind === 'tag' && st.path ? this.state.tagInfo[st.path.toLowerCase()] : undefined;
            const error = r?.error?.message ?? (infoError && 'error' in infoError ? infoError.error : undefined);
            const noData = pen.visible && !!d && !this.pendingRead() && !hasDataIn(d, chart.start, chart.end);
            const bars = st.bars && this.barsKeyOf(st) ? st.bars : undefined;
            const laneColors = pen.discrete && d
                ? [...new Set(distinctStates(d).slice(0, 4).filter((v) => v !== null).map((v) => stateColor(v, pen.color, pen.states, STATE_PALETTE, pen.stateColors)))]
                : undefined;
            const source = label.kind === 'path' ? label.full
                : label.kind === 'named' ? `${label.text}\nName set on this chart. Tag: ${st.path ?? ''}`
                    : label.kind === 'bound' ? `Bound pen "${label.text}" (binding ${st.ref ?? ''})`
                        : st.name ? `${st.name}\n${this.penSource(st)}` : `Calculated: ${label.text}`;
            const tip = [source,
                info?.friendlyName && info.friendlyName !== label.text ? `Tag tooltip: ${info.friendlyName}` : '',
                pen.unit && !pen.discrete ? `Unit: ${pen.unit}` : '',
                bars ? `One bar per ${periodWords(bars)}: ${barValueChoice(bars.value)} of its values` : '',
                error ? `Error: ${error}` : '',
                noData ? 'No data in this range' : '',
                d?.truncated ? 'More data than the chart reads at once: zoom in for every point' : ''].filter(Boolean).join('\n');
            return {
                id: pen.id, label, color: pen.color, dash: pen.dash, style: pen.discrete ? 'lane' as const : pen.style ?? 'line',
                laneColors, unit: pen.discrete ? '' : pen.unit, visible: pen.visible, error, noData, flash: this.state.flashPen === pen.id, tip,
                qualifier: bars ? { long: barQualifier(bars), short: barQualifier(bars, true) } : undefined,
                ...(grouped ? { group: groupOf(pen).title, groupUnits: groupOf(pen).units, groupOrder: groupOf(pen).order } : {})
            };
        });
    }

    /** Alt-click in the legend: only this pen; again on the only one shown: every pen. */
    private soloPen = (id: string) => {
        const pens = this.state.chart.pens;
        const alone = pens.every((x) => (x.id === id ? x.visible : !x.visible));
        this.updatePens((ps) => ps.map((x) => ({ ...x, visible: alone ? true : x.id === id })));
    };

    /** The legend's head, right of the prefix: comparisons, the alarm count, errors. */
    private legendHead(pens: RenderPen[], comparisons: Comparison[], clean: boolean): React.ReactNode {
        const s = this.state;
        const chart = s.chart;
        const items: React.ReactNode[] = [];
        if (pens.some((x) => x.visible)) {
            const what = (c: Comparison) => `The same pens ${c.source === 'preset' ? c.label.toLowerCase() : `from ${formatLong(chart.start - c.shift, this.tz)}`}`;
            // As many as the head has room for beside the shared folders (and the alarm count); the
            // rest in "+N", whose tooltip names them. The head never runs off the legend.
            const width = (s.areaSize.w || s.size.w) - (clean ? 12 : 16);
            const prefix = clean ? '' : this.penLabels().prefix;
            const room = width - (prefix ? this.measureHead(prefix) * 0.92 + 14 : 0) - (chart.alarms && s.config?.alarms ? 130 : 0) - 8;
            const widths = comparisons.map((c) => 20 + 6 + this.measureHead(c.label) + 14);
            const shown = foldComparisons(widths, room, 44);
            // Pointing at a comparison (or the keyboard on it) brings its curves and x-trace boxes forward
            // and fades the rest, so crossing curves of earlier batches can be told apart; a tap keeps it so.
            const on = emphasisedCompare(this.emphasis(comparisons));
            const tap = (k: number) => this.setState((st) => ({ cmpPinned: st.cmpPinned === k ? null : k }));
            comparisons.slice(0, shown).forEach((c) => items.push(
                <span key={c.key} className={`pcu-legend__compare${on === c.index ? ' pcu-legend__compare--on' : ''}`} data-testid="pcu-legend-compare"
                    data-key={c.key} role="button" tabIndex={0} aria-pressed={s.cmpPinned === c.index}
                    title={`${what(c)}, drawn in a lighter shade on the same axes, in this dash. Point at it or tap it to bring it forward.`}
                    onPointerEnter={(e) => { if (e.pointerType === 'mouse') this.pointCompare(c.index); }}
                    onPointerLeave={(e) => { if (e.pointerType === 'mouse') this.pointCompare(null); }}
                    // (Moved to with the keyboard only: a click focuses it too, and is a tap.)
                    onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) this.pointCompare(c.index); }}
                    onBlur={() => this.pointCompare(null)}
                    onClick={() => tap(c.index)}
                    onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        e.preventDefault();
                        tap(c.index);
                    }}>
                    <Swatch pen={{ color: compareColor('#52514e', c.index), dash: 'solid', style: 'line' }}
                        compareDash={COMPARE_DASHES[c.index % COMPARE_DASHES.length]} />
                    {c.label}
                </span>
            ));
            if (shown < comparisons.length) {
                const rest = comparisons.slice(shown);
                // (A button: a touch screen has no tooltip. It lists every comparison, each with its
                // dash, to bring forward with a tap as the keys in the head do.)
                items.push(
                    <span key="compare-more" className="pcu-alarms-wrap">
                        <button type="button" className="pcu-legend__compare pcu-legend__compare--more" data-testid="pcu-legend-compare-more"
                            aria-haspopup="dialog" aria-expanded={s.cmpList}
                            title={rest.map((c) => `${c.label}: ${what(c).toLowerCase()}`).join('\n')}
                            onClick={() => this.setState({ cmpList: !s.cmpList })}>
                            {shown === 0 ? `${comparisons.length} comparisons` : `+${rest.length}`}
                        </button>
                        {s.cmpList && this.renderCompareList(comparisons, what, on, tap)}
                    </span>
                );
            }
        }
        if (s.alarmError && chart.alarms) {
            items.push(<span key="alarm-error" className="pcu-legend__error" title={s.alarmError}>⚠ Alarms: {s.alarmError}</span>);
        }
        if (!s.alarmError && chart.alarms && s.config?.alarms) {
            items.push(
                <span key="alarms" className="pcu-alarms-wrap">
                    <button type="button" className="pcu-link pcu-legend__alarms" data-testid="pcu-alarm-count" disabled={s.alarms.length === 0}
                        aria-expanded={s.alarmList}
                        title={s.alarmsTruncated ? 'The journal has more alarms in this range: zoom in to see them all' : 'Click for the list of alarm periods'}
                        onClick={() => this.setState({ alarmList: !s.alarmList })}>
                        {s.alarms.length === 0 ? 'No alarms' : plural(s.alarms.length, 'alarm period')}
                        {s.alarmsTruncated ? ', more not shown' : ''}{s.alarms.length ? ' ▾' : ''}
                    </button>
                    {s.alarmList && s.alarms.length > 0 && this.renderAlarmList()}
                </span>
            );
        }
        if (s.notesError && s.showNotes && !clean) {
            items.push(<span key="notes-error" className="pcu-legend__error" title={s.notesError}>⚠ Notes</span>);
        }
        return items.length ? items : null;
    }

    /** Rows the folded legend shows, by the component's height (spec: 3, 2 or 1; clean 2 or 1; phone 3). */
    private legendRows(mode: LegendMode): number {
        const h = this.state.rootSize.h || this.state.size.h + 120;
        if (mode === 'phone') return 3;
        if (mode === 'clean') return h >= 340 ? 2 : 1;
        return h >= 560 ? 3 : h >= 340 ? 2 : 1;
    }

    /**
     * On a phone, a pinned trace's values in the legend's place: the pens in legend order, each
     * with its label and its reading at the trace's time.
     */
    /** The legend's height as last drawn: a phone's readout takes the same, so the plot does not jump. */
    private legendH = 0;

    private renderReadout(pens: RenderPen[]) {
        const chart = this.state.chart;
        const traces = chart.traces.filter((t) => t >= chart.start && t <= chart.end).sort((a, b) => a - b);
        if (!traces.length) return null;
        const picked = this.state.readoutPin;
        const index = picked !== undefined && traces.includes(picked) ? traces.indexOf(picked) : traces.length - 1;
        const t = traces[index];
        const rows: ReadoutRow[] = this.legendPens(pens, this.penData(), false).filter((x) => x.visible).map((lp) => {
            const pen = pens.find((x) => x.id === lp.id)!;
            const r = pen.data ? this.reading(pen, t) : null;
            // (The value only, in the narrow column; how it was read, such as "avg of 1 minute",
            // goes in the row's tooltip.)
            const how = r ? /\s*\(([^()]*)\)$/.exec(r.text) : null;
            const value = r ? (how ? r.text.slice(0, how.index) : r.text) : 'no data';
            const title = [how?.[1], r?.limit?.words, r?.note].filter(Boolean).join('. ') || undefined;
            // (The whole value in its column; a bar's aggregation, period and edge on a line under it.)
            // Each earlier period's value on a row under the pen, as the desktop's box says it: the
            // value, and the time it is from ("Fri 27 Nov 13:27").
            const compare = (pen.compare ?? []).flatMap((cv) => {
                const c = sampleAt(cv.data, t, pen.line === 'linear' && !pen.discrete);
                const was = this.compareValue(pen, cv, c);
                if (was === null) return [];
                const tag = compareTraceTag(cv, t, this.tz, chart.start);
                const how = /\s*\(([^()]*)\)$/.exec(was);
                return [{ id: this.compareBoxId(pen.id, cv), index: cv.index, when: tag, value: how ? was.slice(0, how.index) : was,
                    noReading: !c || c.v === null, title: `${this.compareTitle(cv, t)} · ${lp.label.full}: ${was}`,
                    color: compareColor(pen.color, cv.index),
                    ...(pen.discrete && c && c.v !== null ? { state: stateColor(c.v, pen.color, pen.states, STATE_PALETTE, pen.stateColors) } : {}) }];
            });
            return { pen: lp, value, detail: r?.detail, noReading: !r || r.s === null || r.s.v === null,
                state: pen.discrete && r && r.s && r.s.v !== null ? r.color : undefined, title,
                ...(compare.length ? { compare } : {}),
                ...(r?.limit ? { limit: { mark: r.limit.mark, name: r.limit.name, color: r.limit.color } } : {}) };
        });
        const go = (k: number) => this.setState({ readoutPin: traces[(k + traces.length) % traces.length] });
        return (
            // (The same words for the time as the x-trace's badge on a desktop: "Fri 27 Nov 2026 18:14:43".)
            <Readout time={formatLong(t, this.tz)}
                index={index} count={traces.length} rows={rows} width={this.state.areaSize.w || this.state.size.w}
                // (Its rows scroll within: the legend's room, at least the time and two rows.)
                height={this.legendH > 0 ? Math.max(100, this.legendH) : Math.round((this.state.areaSize.h || this.state.size.h) * 0.42)}
                onPrev={() => go(index - 1)} onNext={() => go(index + 1)} onClose={() => this.onRemoveTrace(t)} />
        );
    }

    render() {
        const p = this.props.props;
        const s = this.state;
        const emit = this.props.emit({ classes: ['pcu'] });
        if (s.phase === 'failed') {
            return (
                <div {...emit} data-testid="pcu-root">
                    <div className="pcu-empty pcu-error" role="alert">PowerChart Ultra could not start: {s.failure}</div>
                </div>
            );
        }
        const chart = s.chart;
        const data = this.penData();
        const pens = this.renderPens(data);
        const model = this.chartModel(pens, data);
        const g = model.geometry;
        const layout = model.layout;
        const changed = s.saved ? !sameChart(chart, s.saved.state) : chart.pens.length > 0;
        const actions = chartActions(s.user, s.saved ? { id: s.saved.id, canEdit: s.saved.canEdit, canShare: s.saved.canShare } : null,
            changed, p.readOnly);
        if (!s.config?.savesCharts) {
            actions.save = false;
            actions.saveCopy = false;
            actions.saveHint = s.config?.problem ?? 'Saving is off: this configuration has no database connection.';
        }
        const traces = g && layout ? chart.traces.map((t) => this.traceView(t, true, pens, layout, g)) : [];
        // (No hover readout right on a pinned trace: it would only repeat its boxes.)
        // The pointer on this chart, or on another chart of its sync group at a time this one shows.
        const hoverT = s.hoverT ?? (s.groupHoverT !== null && s.groupHoverT >= chart.start && s.groupHoverT <= chart.end ? s.groupHoverT : null);
        const onPinned = g !== null && hoverT !== null && chart.traces.some((t) =>
            Math.abs(xOf(g, t, chart.start, chart.end) - xOf(g, hoverT, chart.start, chart.end)) < 4);
        const hover = g && layout && hoverT !== null && !onPinned ? this.traceView(hoverT, false, pens, layout, g) : null;
        const visible = pens.filter((x) => x.visible);
        const comparisons = this.comparisons();
        // A value held from before the range counts: the line runs across the chart.
        const anyData = visible.some((x) => (x.data && hasDataIn(x.data, chart.start, chart.end))
            || (x.compare ?? []).some((c) => c.data.t.length > 0));
        // (A tag pen waits for its first answer, data or an error, however the chart started.)
        const unread = visible.some((x) => !x.data && !data[x.id]?.error && chart.pens.find((c) => c.id === x.id)?.kind === 'tag');
        const noData = noDataShown({ ready: s.phase === 'ready', pens: chart.pens.length, visible: visible.length, anyData, unread,
            loading: s.loading > 0, loaded: s.loaded, start: chart.start, end: chart.live ? Date.now() : chart.end, live: chart.live });
        const onPaths = new Set(chart.pens.filter((x) => x.kind === 'tag').map((x) => (x.path ?? '').toLowerCase()));
        const onBound = new Set(chart.pens.filter((x) => x.kind === 'bound').map((x) => x.ref ?? ''));
        // Which plot each pen is drawn in, and the units on each plot, for the Pens tab.
        const plotOf = new Map<string, number>();
        const plotUnits = new Map<number, string[]>();
        layout?.axes.forEach((a) => {
            a.penIds.forEach((id) => plotOf.set(id, a.plot + 1));
            const u = plotUnits.get(a.plot + 1) ?? [];
            if (a.unit) u.push(a.unit);
            plotUnits.set(a.plot + 1, u);
        });
        const penRows: PenRow[] = chart.pens.map((pen) => {
            const r = data[pen.id];
            const d = r?.data;
            const info = pen.kind === 'tag' && pen.path ? s.tagInfo[pen.path.toLowerCase()] : undefined;
            const w = d ? windowOf(d.t, chart.start, chart.end) : [0, 0];
            // A calculated pen is as aggregated as its inputs; a pen with no sample in the range
            // holds its last earlier value, and says from when.
            const fromAgg = pen.kind === 'calc' && this.calcInputs(pen).some((id) => data[id]?.data?.mode === 'agg');
            const heldFrom = d && w[1] === w[0] && w[0] > 0 ? this.gapText(pen, d, w[0]) : undefined;
            // A step lane's states (the first 20 seen) with the colour each is drawn in, for its settings.
            const discrete = this.penDiscrete(pen);
            const labels = this.penStates(pen);
            const colors = discrete ? this.penStateColors(pen) : undefined;
            const states = discrete && d ? distinctStates(d).slice(0, 20).filter((v) => v !== null).map((v) => {
                const key = formatValue(v, this.penFormat(pen), undefined, labels);
                return { key, color: stateColor(v, pen.color, labels, STATE_PALETTE, colors), own: !!pen.stateColors && key in pen.stateColors };
            }) : undefined;
            const style = this.penStyle(pen);
            return {
                showAs: discrete ? 'lane' as const : style !== 'line' ? style : pen.line === 'step' ? 'step' as const : 'line' as const, states,
                // (Named as in the legend, the whole path under it.)
                pen, name: fullLabel(this.labelOf(pen.id)), unit: this.penUnit(pen), format: this.penFormat(pen), source: this.penSource(pen),
                discrete: this.penDiscrete(pen), points: w[1] - w[0], aggregated: d?.mode === 'agg' || fromAgg, calculated: pen.kind === 'calc', heldFrom, reduced: !!d?.reduced, overrun: !!d?.overrun,
                bars: d?.ends ? this.barStat(pen, d, layout) : undefined,
                error: r?.error?.message ?? (info && 'error' in info ? info.error : undefined),
                plot: pen.visible && !this.penDiscrete(pen) ? plotOf.get(pen.id) ?? 0 : 0,
                plotUnits: (plotUnits.get(plotOf.get(pen.id) ?? 0) ?? []).join(', ')
            };
        });
        const noteRows: NoteRow[] = [
            ...(s.showNotes ? s.hnotes : []).map((n) => {
                const pen = this.notePen(n);
                return { id: `h:${n.id}`, t: n.time, t2: n.endTime, text: n.text, pen: pen ? this.shortLabel(pen) : n.path,
                    color: pen?.color, historian: true };
            }),
            ...chart.notes.map((n) => ({ id: n.id, t: n.t, t2: n.t2, text: n.text, pen: '', color: n.color, historian: false })),
            // (Annotations from a binding, such as batches, are listed too; they are read only.)
            ...this.boundNotes().map((n) => ({ id: n.id, t: n.t, t2: n.t2, text: n.text, pen: 'From the view', color: n.color, historian: true, readOnly: true }))
        ].filter((n) => (n.t2 ?? n.t) >= chart.start && n.t <= chart.end);
        const boundRows: BoundRow[] = this.boundPens().map((b) => ({ id: b.id, name: b.name, unit: b.unit, points: b.data.t.length, skipped: b.skipped }));
        // (Read only, a chart that can never be saved is named by its pens.)
        const title = s.saved?.title ?? (p.readOnly && this.suggestedTitle() ? this.suggestedTitle() : 'Unsaved chart');
        // (From the component's own width: the canvas's width depends on whether the panel overlays it,
        // so judging by it flipped between the two on every frame.)
        const narrow = s.panelOpen && (s.rootSize.w ? s.rootSize.w - p.panel.width < 520 : s.size.w < 520);
        const clean = p.display === 'clean';
        const phone = this.isPhone();
        const labels = this.penLabels();
        // (A range prop bound to a Time Range component: the tile follows it, which says the range.)
        const followsRange = Object.keys(p.range ?? {}).length > 0;
        const box = editorBox(s.rootSize.w || s.size.w, p.panel.width);
        const editor = clean ? null : this.renderEditor(box, penRows, layout?.plots ?? 1, comparisons);
        const editingPen = s.dialog?.kind === 'pen' && editor ? s.dialog.id : null;
        // (Shown cut to the configuration's maximum range: the label says the range shown, and why.)
        const limited = this.limited();
        const takeover = !!editor && box.placement === 'takeover';
        const toast = s.toast && (
            <div className={`pcu-toast${s.toastAction ? ' pcu-toast--action' : ''}${takeover ? ' pcu-toast--bottom' : ''}`} role="status"
                data-testid="pcu-toast" style={takeover ? undefined : { top: (g?.plots[0]?.top ?? 0) + 8 }}>{s.toast}
                {s.toastAction && <button type="button" className="pcu-toast__action" data-testid="pcu-toast-action"
                    onClick={() => { const a = s.toastAction; this.setState({ toast: null, toastAction: null }); a?.run(); }}>{s.toastAction.label}</button>}
            </div>
        );
        return (
            <div {...emit} data-testid="pcu-root" data-live={chart.live ? 'true' : 'false'} data-chart-id={p.chartId}
                data-display={p.display} data-start={formatInput(chart.start, this.tz)} data-end={formatInput(chart.end, this.tz)}
                data-span={chart.end - chart.start} data-sync-group={p.syncGroup || undefined}
                data-url={this.urlOn() ? 'own' : this.urlShared() ? 'shared' : 'off'} data-hover={hover ? 'true' : 'false'}
                // (A comparison pointed at goes when the mouse is anywhere else, also when its key's
                // pointer-leave was missed; one tapped stays.)
                onPointerMove={(e) => {
                    if (e.pointerType !== 'mouse' || (e.target as Element).closest?.('.pcu-legend__compare')) return;
                    this.setState((st) => (emphasisedCompare(st.pointPen) === null ? null : { pointPen: null }));
                }}
                onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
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
                    onStar={() => { if (s.saved) this.onStar(s.saved.id, !s.saved.starred, 'title'); }}
                    start={chart.start} end={chart.end} live={chart.live} expr={limited ? undefined : chart.expr} limited={limited}
                    spanLock={chart.spanLock} quickRanges={p.quickRanges}
                    plots={chart.stacked ? (chart.plotMode ?? 'unit') : 'single'} plotCount={layout?.plots ?? 1}
                    autoStacked={this.optionCache?.autoStacked}
                    compare={chart.compare} compareChip={compareChip(comparisons)} compareCount={comparisons.length}
                    otherCount={comparisons.filter((c) => c.source !== 'preset').length}
                    onOtherTimes={() => this.setState({ dialog: { kind: 'compare' }, dialogError: null })}
                    onSettings={() => this.setState({ dialog: { kind: 'settings' }, dialogError: null })}
                    onNoCompare={() => this.setState({ chart: { ...chart, compare: null, compareShifts: undefined } })}
                    markers={chart.markers} band={chart.band} alarms={chart.alarms} notes={s.showNotes}
                    alarmsAvailable={!!s.config?.alarms} panMode={s.panMode} noteMode={s.noteMode}
                    canNote={this.canNote()} noteHint={this.noteHint()} canBack={s.history.stack.length > 0}
                    tz={this.tz} maxRange={this.maxRange} loading={s.loading > 0} panelOpen={s.panelOpen}
                    // (The toolbar spans the component: its width, not the chart's, which an open editor narrows.)
                    exporting={!!s.exporting} narrow={(s.rootSize.w || s.size.w) < 640} medium={(s.rootSize.w || s.size.w) < 1000}
                    tight={(s.rootSize.w || s.size.w) < 760}
                    onRange={this.onRange} onShift={this.onShift} onZoomOut={this.onZoomOut} onLive={this.onLiveToggle}
                    onSpanLock={(on) => this.setState({ chart: { ...chart, spanLock: on } })}
                    onBack={this.onBack} onReset={this.onReset} onPanMode={(on) => this.setState({ panMode: on })}
                    onPlots={this.onPlots}
                    onCompare={(c) => this.setState({ chart: { ...chart, compare: c } })}
                    onMarkers={(m: MarkerMode) => this.setState({ chart: { ...chart, markers: m } })}
                    onBand={(on) => this.setState({ chart: { ...chart, band: on } })}
                    onAlarms={(on) => this.setState({ chart: { ...chart, alarms: on } })}
                    multiPin={s.multiPin} onMultiPin={(on) => this.setState({ multiPin: on })}
                    onNotes={(on) => this.setState({ showNotes: on }, () => { this.notesTried = null; this.refreshNotes(); this.syncNotesTicker(); })}
                    onNoteMode={(on) => this.setState({ noteMode: on })}
                    onExport={this.onExport} onPanel={() => this.setState({ panelOpen: !s.panelOpen })} onCopyLink={this.onCopyLink} onHint={(text) => this.toast(text)}
                    onNew={() => this.newChart(true)} onSave={this.onSave}
                    onSaveCopy={() => this.setState({ dialog: { kind: 'save', mode: 'copy' }, dialogError: null })}
                    onRename={() => this.setState({ dialog: { kind: 'save', mode: 'rename' }, dialogError: null })}
                    onShare={() => this.setState({ dialog: { kind: 'save', mode: 'share' }, dialogError: null })}
                    onRevert={() => this.setState({ dialog: { kind: 'revert' }, dialogError: null })} onDelete={() => this.setState({ dialog: { kind: 'delete' }, dialogError: null })} /></div>}
                {editor && box.placement === 'takeover' && editor}
                {s.notice && !clean && (
                    <div className={`pcu-notice pcu-notice--${s.notice.kind}`} role={s.notice.kind === 'error' ? 'alert' : 'status'} data-testid="pcu-notice">
                        <span>{s.notice.text}</span>
                        <button type="button" className="pcu-icon" aria-label="Dismiss" onClick={() => this.setState({ notice: null })}>×</button>
                    </div>
                )}
                {this.isDesigner() && this.urlShared() && (
                    <div className="pcu-notice pcu-notice--error" role="alert" data-testid="pcu-urlkey-warning">
                        <span>Another chart on this page has urlKey "{p.urlKey}" too, so this chart stays out of the URL: its
                            state is not kept in links or over a reload. Give it its own urlKey, or set urlState to false.</span>
                    </div>
                )}
                {s.exporting && !clean && <div className="pcu-notice pcu-notice--info" role="status" data-testid="pcu-exporting">{s.exporting}</div>}
                {/* (Narrow but no phone: the panel under the chart, which shrinks above it and keeps its time axis and legend in view.) */}
                {/* (A tablet's editor goes under the chart too, which keeps its width and plots above it.) */}
                <div className={`pcu-main${narrow ? ` pcu-main--narrow${phone ? '' : ' pcu-main--split'}` : editor && box.placement === 'below' ? ' pcu-main--split' : ''}`}>
                    {editor && box.placement !== 'takeover' && editor}
                    {s.panelOpen && s.phase === 'ready' && !clean && (
                        <SidePanel tab={s.tab} width={narrow ? Math.min(s.size.w, 340) : p.panel.width} readOnly={p.readOnly}
                            onPaths={onPaths} onBound={onBound} pens={penRows} bound={boundRows} notes={noteRows} tz={this.tz}
                            notesError={s.showNotes ? s.notesError : null} canNote={this.canNote()} plotCount={layout?.plots ?? 1}
                            charts={s.config?.savesCharts ? s.charts : []} chartsError={s.config?.savesCharts ? s.chartsError
                                : (s.config?.problem ?? 'Saving is off: this configuration has no database connection.')}
                            currentChartId={s.saved?.id ?? null}
                            favourites={s.config?.savesCharts ? s.favourites : []} canStar={!!s.user.canStar} favouritesProblem={s.favouritesProblem}
                            starStatus={s.starStatus}
                            onStar={(id, on) => this.onStar(id, on)}
                            onClearRemoved={(ids) => ids.forEach((id) => this.onStar(id, false))}
                            browse={(path) => this.request<{ items: TagNode[] }>(path ? 'browse' : 'browse', path ? { path } : {}).then((r) => r.items)}
                            search={(query) => this.request<{ items: TagNode[]; complete: boolean }>('search', { query })}
                            onTab={(tab) => { this.setState({ tab }); if (tab === 'charts') this.loadCharts(); }}
                            onToggleTag={this.toggleTag} onToggleBound={this.toggleBound}
                            signedIn={s.user.authenticated}
                            onRevealTag={(path) => this.revealPen(chart.pens.find((x) => x.path?.toLowerCase() === path.toLowerCase()))}
                            onRevealBound={(id) => this.revealPen(chart.pens.find((x) => x.kind === 'bound' && x.ref === id))}
                            onAddCalc={() => this.setState({ dialog: { kind: 'calc', editId: null } })}
                            onPenEdit={this.openPenEditor} editingPen={s.dialog?.kind === 'pen' ? s.dialog.id : null} hidden={!!editor}
                            onPenChange={this.changePen} onPenRemove={(id) => this.updatePens((ps) => ps.filter((x) => x.id !== id))}
                            onPenPlot={this.onPenPlot}
                            onNoteOpen={(id) => {
                                const n = s.hnotes.find((x) => `h:${x.id}` === id);
                                if (n && this.canNote()) this.setState({ dialog: { kind: 'note', t: n.time, edit: n }, dialogError: null });
                            }}
                            onNoteRemove={(id) => this.setState({ chart: { ...chart, notes: chart.notes.filter((n) => n.id !== id) } })}
                            onOpenChart={(id) => { this.openChart(id, true); if (narrow) this.setState({ panelOpen: false }); }}
                            onRefreshCharts={() => this.loadCharts()} onClose={() => this.setState({ panelOpen: false })} />
                    )}
                    <div className="pcu-plot-area" ref={this.setArea}>
                        {/* (A strip of its own above the chart: on the chart it covered the flags a note is placed by.) */}
                        {s.noteMode && <div className="pcu-notebar" data-testid="pcu-note-hint" role="status">
                            <span>Tap or click the chart where the note goes.</span>
                            <button type="button" className="pcu-btn" data-testid="pcu-note-cancel" onClick={() => this.setState({ noteMode: false })}>Cancel</button></div>}
                        <div ref={this.setWrap} className={`pcu-canvas-wrap${s.noteMode ? ' pcu-canvas-wrap--note' : ''}${s.dropping ? ' pcu-canvas-wrap--drop' : ''}`}
                            onDragOver={(e) => {
                                if (clean || p.readOnly || !e.dataTransfer.types.includes('application/x-pcu-tag')) return;
                                e.preventDefault();
                                e.dataTransfer.dropEffect = 'copy';
                                if (!s.dropping) this.setState({ dropping: true });
                            }}
                            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) this.setState({ dropping: false }); }}
                            onDrop={this.onDropTag}>
                            <ChartCanvas option={model.option} geometry={g} start={chart.start} end={chart.end} panMode={s.panMode}
                                traces={traces} hover={hover} locked={clean} live={chart.live} phone={phone} emphasis={this.emphasis(comparisons) ?? editingPen}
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
                            {/* A tile says its range, fixed; one that follows a Time Range component leaves that to it. */}
                            {clean && !followsRange && chart.pens.length > 0 && (
                                <span className="pcu-range-tag" data-testid="pcu-range-tag">
                                    {rangeLabel(chart.start, chart.end, chart.live, this.tz, Date.now(), limited ? undefined : chart.expr, p.quickRanges)}
                                    {limited ? ', limited by configuration' : ''}</span>
                            )}
                            {chart.pens.length === 0 && s.phase === 'ready' && (
                                <div className="pcu-empty" data-testid="pcu-empty">
                                    {p.readOnly ? 'No pens on this chart.' : 'Add tags from the side panel to start a trend.'}
                                    {!p.readOnly && !s.panelOpen && (
                                        <button type="button" className="pcu-btn" onClick={() => this.setState({ panelOpen: true, tab: 'tags' })}>Open the tag browser</button>
                                    )}
                                </div>
                            )}
                            {noData && (
                                <div className="pcu-empty" data-testid="pcu-nodata">No data in this range.</div>
                            )}
                            {s.phase === 'starting' && <div className="pcu-empty" data-testid="pcu-starting">Loading…</div>}
                            {/* (At the top of the plots: never over the time axis, the trace's time or the legend.) */}
                            {!takeover && toast}
                        </div>
                        {(() => {
                            // On a phone a pinned trace's values take the legend's place.
                            const readout = phone ? this.renderReadout(pens) : null;
                            if (readout) return readout;
                            if (clean && !p.legend) return null;
                            const mode: LegendMode = clean ? 'clean' : phone ? 'phone' : 'full';
                            const legendPens = this.legendPens(pens, data, clean);
                            const head = this.legendHead(pens, comparisons, clean);
                            const error = clean && s.notice?.kind === 'error' ? s.notice.text : null;
                            // (A tile of only step lanes has no legend: each lane's header names it.)
                            if (!legendPens.length && !head && !error && !(mode !== 'clean' && labels.prefix)) return null;
                            const areaW = s.areaSize.w || s.size.w;
                            const rootH = s.rootSize.h || s.size.h;
                            return (
                                <Legend pens={legendPens} prefix={labels.prefix} mode={mode} rows={this.legendRows(mode)}
                                    width={areaW - (mode === 'clean' ? 12 : 16)} expandMax={Math.round(rootH * 0.5) - 30}
                                    popMax={Math.round(rootH * 0.7)} head={head} error={error}
                                    onToggle={(id) => this.changePen(id, { visible: !chart.pens.find((x) => x.id === id)?.visible })}
                                    onSolo={this.soloPen} editing={editingPen} onHeight={(h) => { this.legendH = h; }}
                                    onEdit={p.readOnly || clean ? undefined : this.openPenEditor}
                                    // (The pen whose settings are open is pointed out by the editor, not by this.)
                                    onPoint={(id) => { if (id !== s.pointPen) this.setState({ pointPen: id }); }} />
                            );
                        })()}
                    </div>
                </div>
                {/* (Over an editor that takes the whole component, at its bottom.) */}
                {takeover && toast}
                {this.renderDialog()}
            </div>
        );
    }

    /** A first title for a new chart: its first pens' names. */
    private suggestedTitle(): string {
        const names = this.state.chart.pens.filter((p) => p.visible).map((p) => this.penName(p));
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
        const list = this.comparisons();
        if (list.some((c) => Math.abs(c.shift - r.shift) < 1000)) return 'The chart is compared with that period already.';
        if (list.length >= MAX_COMPARISONS) return `At most ${MAX_COMPARISONS} comparisons at once: remove one first.`;
        this.setState({ chart: { ...chart, compareShifts: [...(chart.compareShifts ?? []), r.shift].sort((a, b) => a - b) } });
        return null;
    };

    private removeComparison = (c: Comparison) => {
        const chart = this.state.chart;
        if (c.source === 'preset') {
            this.setState({ chart: { ...chart, compare: null } });
        } else if (c.source === 'custom') {
            const rest = (chart.compareShifts ?? []).filter((x) => Math.abs(x - c.shift) >= 1000);
            this.setState({ chart: { ...chart, compareShifts: rest.length ? rest : undefined } });
        }
    };

    /** The open editor: a pen's settings, chart settings, a calculated pen or comparisons. */
    private renderEditor(box: ReturnType<typeof editorBox>, rows: PenRow[], plotCount: number, comparisons: Comparison[]): React.ReactElement | null {
        const s = this.state;
        const d = s.dialog;
        if (!isEditor(d) || s.phase !== 'ready') return null;
        const chart = s.chart;
        const close = this.closeEditor;
        if (d.kind === 'pen') {
            const i = chart.pens.findIndex((x) => x.id === d.id);
            const row = rows.find((r) => r.pen.id === d.id);
            if (i < 0 || !row || this.props.props.readOnly) return null;
            const pen = chart.pens[i];
            return <PenEditor row={row} index={i} count={chart.pens.length} plotCount={plotCount} tz={this.tz} box={box}
                limitSource={this.penLimitSource(pen)} limits={this.penLimitsSet(pen)} limitsInPast={this.rangeCoversPast()}
                limitsNotApplied={this.limitsApplyTo(pen) ? undefined
                    : `Bars of a ${pen.bars?.value === 'count' ? 'count' : 'sum'} per period are not in the pen's units, so its limits are not drawn on them or named in the x-trace. They are kept, and apply again with another value per period or another style.`}
                onLimitsShown={() => pen.kind === 'tag' && pen.path && this.refreshLimits([pen.path])}
                onLimitsDiscarded={(text) => this.mounted && this.toast(text)}
                onChange={(patch) => this.changePen(d.id, patch)} onPlot={(plot) => this.onPenPlot(d.id, plot)}
                onMove={(dir) => this.movePen(d.id, dir)} onStep={this.stepPenEditor} onClose={close}
                onRemove={() => { this.updatePens((ps) => ps.filter((x) => x.id !== d.id)); this.setState({ dialog: null, pointPen: null }); }}
                onEditExpression={() => this.setState({ dialog: { kind: 'calc', editId: d.id, back: d } })} />;
        }
        if (d.kind === 'settings') {
            return <ChartSettings box={box} plots={chart.stacked ? (chart.plotMode ?? 'unit') : 'single'} autoStacked={this.optionCache?.autoStacked}
                markers={chart.markers} band={chart.band} notes={s.showNotes} alarms={chart.alarms} alarmsAvailable={!!s.config?.alarms}
                multiPin={s.multiPin} compare={chart.compare} compareCount={comparisons.length}
                otherCount={comparisons.filter((c) => c.source !== 'preset').length}
                onPlots={this.onPlots}
                onMarkers={(m) => this.setState({ chart: { ...this.state.chart, markers: m } })}
                onBand={(on) => this.setState({ chart: { ...this.state.chart, band: on } })}
                onAlarms={(on) => this.setState({ chart: { ...this.state.chart, alarms: on } })}
                onNotes={(on) => this.setState({ showNotes: on }, () => { this.notesTried = null; this.refreshNotes(); this.syncNotesTicker(); })}
                onMultiPin={(on) => this.setState({ multiPin: on })}
                onCompare={(c) => this.setState({ chart: c ? { ...this.state.chart, compare: c }
                    : { ...this.state.chart, compare: null, compareShifts: undefined } })}
                onOtherTimes={() => this.setState({ dialog: { kind: 'compare', back: d } })} onClose={close} />;
        }
        if (d.kind === 'compare') {
            return <CompareDialog start={chart.start} end={chart.end} live={chart.live} tz={this.tz} comparisons={comparisons} box={box}
                backLabel={d.back ? 'Settings' : undefined}
                onAdd={this.addComparison} onRemove={this.removeComparison} onClear={() => this.setState({ chart: { ...chart, compare: null, compareShifts: undefined } })}
                onClose={close} />;
        }
        // (Named as in the legend, with the path the name stands for.)
        const pens = chart.pens.filter((p) => p.id !== d.editId).map((p) => ({ id: p.id, name: fullLabel(this.labelOf(p.id)), unit: this.penUnit(p),
            discrete: this.penDiscrete(p), source: p.kind === 'calc' ? undefined : this.penSource(p) }));
        const edit = d.editId ? chart.pens.find((p) => p.id === d.editId) : undefined;
        return <CalcDialog pens={pens} editing={!!edit} validate={this.validateExpr} onSubmit={this.submitCalc} onClose={close} box={box}
            backLabel={d.back ? 'Pen' : undefined}
            // (A new key for another pen: the editor starts from that pen's expression.)
            key={d.editId ?? 'new'} initial={{ name: edit?.name ?? '', unit: edit?.unit ?? '', expr: edit?.expr ?? '' }} />;
    }

    private renderDialog() {
        const s = this.state;
        const d = s.dialog;
        if (!d || isEditor(d)) return null;
        const close = () => this.setState({ dialog: null, dialogBusy: false, dialogError: null });
        if (d.kind === 'save') {
            const saved = s.saved;
            const initial: SaveValues = d.mode === 'copy'
                ? { title: saved ? `Copy of ${saved.title}` : '', folder: saved?.mine ? saved.folder : '', visibility: 'private', roles: [] }
                : saved && d.mode !== 'save'
                    ? { title: saved.title, folder: saved.folder, visibility: saved.visibility, roles: saved.roles }
                    : { title: this.suggestedTitle(), folder: '', visibility: 'private', roles: [] };
            return <SaveDialog mode={d.mode} initial={initial} onCopyLink={this.onCopyLink} canShare={s.user.canShare} folders={this.existingFolders()}
                roleSuggestions={[...new Set([...(s.user.sourceRoles ?? []), ...s.user.roles])]} busy={s.dialogBusy} error={s.dialogError} onSubmit={this.submitSave} onClose={close} />;
        }
        if (d.kind === 'delete') {
            return <ConfirmDialog title="Delete chart" text={`Delete "${s.saved?.title}"? Links to it will say it was deleted.`}
                ok="Delete" busy={s.dialogBusy} error={s.dialogError} onOk={this.submitDelete} onClose={close} />;
        }
        if (d.kind === 'revert') {
            return <ConfirmDialog title="Revert to saved" text={`Discard the changes since "${s.saved?.title}" was saved?`}
                ok="Discard changes" busy={false} error={null} onOk={this.onRevert} onClose={close} />;
        }
        const notePens = this.canNote() ? this.notePens() : [];
        const editPen = d.edit ? this.notePen(d.edit) : undefined;
        return <NoteDialog t={d.edit?.time ?? d.t} endTime={d.edit?.endTime ?? null} text={d.edit?.text ?? ''} tz={this.tz}
            hint={notePens.length ? undefined : this.canNote() ? 'No tag pen to put it on: the note is kept with this chart.'
                : `${this.noteHint()} in the historian: this note is kept with this chart.`}
            pens={notePens} penId={editPen?.id ?? d.penId ?? notePens.find((x) => this.state.chart.pens.find((q) => q.id === x.id)?.visible)?.id ?? null}
            editing={!!d.edit} busy={s.dialogBusy} error={s.dialogError} onClose={close} onSubmit={this.saveNote}
            onDelete={d.edit ? () => this.deleteNote(d.edit!) : undefined} />;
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
