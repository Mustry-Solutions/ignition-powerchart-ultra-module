import * as React from 'react';
import { AxisSide, BAR_UNITS, BAR_VALUES, BarSpec, BarUnit, BarValue, PenState } from '../chart/state';
import { barQualifier, barValueChoice, periodWords, unitChoice } from '../chart/bars';
import { SHOW_AS, ShowAs, showAsPatch } from '../chart/showAs';

import { formatLong } from '../chart/format';
import { starIcon } from './Star';
import { ChartSort, Favourite, favouriteRows, byStars, SORT_LABEL, starAction, starsText, unavailable } from '../chart/favourites';

export interface TagNodeInfo {
    path: string;
    name: string;
    friendlyName: string;
    description?: string;
    unit: string;
    format: string;
    dataType: string;
    discrete: boolean;
    history: boolean;
    historyProvider: string;
}

export interface TagNode {
    path: string;
    name: string;
    folder: boolean;
    hasChildren: boolean;
    info?: TagNodeInfo;
}

export interface ChartSummary {
    id: string;
    title: string;
    folder: string;
    visibility: string;
    roles: string[];
    owner: string;
    mine: boolean;
    canEdit: boolean;
    updatedAt: number;
    /** The session user starred it. */
    starred?: boolean;
    /** How many people starred it: a shared chart only, else null. */
    stars?: number | null;
}

export interface PenRow {
    pen: PenState;
    /** How it is drawn now (a step lane, or a numeric style), for the "Show as" choice. */
    showAs?: ShowAs;
    /** A step lane's states with their colour, and whether the chart sets that colour itself. */
    states?: Array<{ key: string; color: string; own: boolean }>;
    name: string;
    unit: string;
    format: string;
    source: string;
    discrete: boolean;
    error?: string;
    points: number;
    aggregated: boolean;
    /** A calculated pen: "aggregated" means it is computed from aggregated inputs. */
    calculated?: boolean;
    /** No sample in the range: the time of the earlier value the pen holds. */
    heldFrom?: string;
    /** A discrete lane with its changes reduced to the chart width. */
    reduced?: boolean;
    /** Live values were skipped because they came too fast. */
    overrun?: boolean;
    /** Shown as one bar per period: how many bars, and whether the last one is still filling. */
    bars?: { count: number; running: boolean };
    /** The plot the pen is drawn in (1 = top); 0 for a step lane or a hidden pen. */
    plot: number;
    /** Units on that plot, for its heading. */
    plotUnits?: string;
}

/** A note in the list: from the pen's historian, or kept with the chart. */
export interface NoteRow {
    id: string;
    t: number;
    t2?: number;
    text: string;
    /** Name of the pen it is on; empty for a chart note. */
    pen: string;
    color?: string;
    historian: boolean;
    /** From a binding on the view (batches and such): shown, not changed here. */
    readOnly?: boolean;
}

export interface BoundRow {
    id: string;
    name: string;
    unit: string;
    points: number;
    skipped: number;
}

export type Tab = 'tags' | 'pens' | 'charts';

export interface SidePanelProps {
    tab: Tab;
    width: number;
    readOnly: boolean;
    onPaths: Set<string>;
    onBound: Set<string>;
    pens: PenRow[];
    bound: BoundRow[];
    notes: NoteRow[];
    notesError?: string | null;
    canNote: boolean;
    /** Plots on the chart now. */
    plotCount: number;
    tz: string;
    charts: ChartSummary[] | null;
    chartsError: string | null;
    /** The user's starred charts, those that can no longer be opened included (by status only). */
    favourites?: Favourite<ChartSummary>[] | null;
    /** The session user may star charts (signed in, with a chart database). */
    canStar?: boolean;
    currentChartId: string | null;
    browse(path: string | null): Promise<TagNode[]>;
    search(query: string): Promise<{ items: TagNode[]; complete: boolean }>;
    onTab(tab: Tab): void;
    onToggleTag(node: TagNode): void;
    /** A tag already on the chart was clicked: point out its pen. */
    onRevealTag?(path: string): void;
    /** The session user is signed in (else a reason to change something is to sign in). */
    signedIn?: boolean;
    /** A bound pen already on the chart: points it out (its checkbox removes it). */
    onRevealBound?(id: string): void;
    onToggleBound(id: string): void;
    onAddCalc(): void;
    onEditCalc(id: string): void;
    onPenChange(id: string, patch: Partial<PenState>): void;
    onPenRemove(id: string): void;
    onPenMove(id: string, dir: -1 | 1): void;
    onPenPlot(id: string, plot: number): void;
    onNoteRemove(id: string): void;
    onNoteOpen(id: string): void;
    onOpenChart(id: string): void;
    onRefreshCharts(): void;
    /** Stars a chart or takes the star off (or, when the user may not star, says why). */
    onStar?(id: string, on: boolean): void;
    onClose(): void;
}

interface Folder {
    open: boolean;
    loading: boolean;
    error?: string;
    children?: TagNode[];
}

interface State {
    folders: Record<string, Folder>;
    roots: TagNode[] | null;
    rootsError: string | null;
    query: string;
    results: { items: TagNode[]; complete: boolean } | null;
    searching: boolean;
    searchError: string | null;
    chartFilter: string;
    chartSort: ChartSort;
    editing: string | null;
}

const VIS_SVG = { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': true } as const;
const VIS_ICON: Record<string, React.ReactElement> = {
    private: <svg {...VIS_SVG}><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5.3 7V5a2.7 2.7 0 015.4 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>,
    everyone: <svg {...VIS_SVG}><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M2 8h12M8 2c2 2.2 2 9.8 0 12M8 2c-2 2.2-2 9.8 0 12" fill="none" stroke="currentColor" strokeWidth="1.1" /></svg>,
    roles: <svg {...VIS_SVG}><circle cx="6" cy="5.5" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M1.8 13c.4-2.4 2.1-3.6 4.2-3.6s3.8 1.2 4.2 3.6" fill="none" stroke="currentColor" strokeWidth="1.3" /><circle cx="11.5" cy="6" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M11 9.6c1.8 0 3 1 3.3 3" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
};

/** Side panel: tag browser with search, the chart's pens, and saved charts with folders. */
export class SidePanel extends React.Component<SidePanelProps, State> {
    state: State = {
        folders: {}, roots: null, rootsError: null, query: '', results: null, searching: false, searchError: null,
        chartFilter: '', chartSort: 'name', editing: null
    };
    private searchTimer = 0;
    private searchSeq = 0;
    private mounted = false;

    componentDidMount(): void {
        this.mounted = true;
        this.loadRoots();
    }

    componentWillUnmount(): void {
        this.mounted = false;
        window.clearTimeout(this.searchTimer);
    }

    private loadRoots() {
        this.props.browse(null).then((roots) => {
            if (!this.mounted) return;
            this.setState({ roots, rootsError: null });
            // A single root opens by itself.
            if (roots.length === 1 && roots[0].folder) this.toggleFolder(roots[0].path);
        }).catch((e: Error) => this.mounted && this.setState({ rootsError: e.message }));
    }

    private toggleFolder(path: string) {
        const f = this.state.folders[path];
        if (f && f.open) {
            this.setState({ folders: { ...this.state.folders, [path]: { ...f, open: false } } });
            return;
        }
        if (f && f.children) {
            this.setState({ folders: { ...this.state.folders, [path]: { ...f, open: true } } });
            return;
        }
        this.setState({ folders: { ...this.state.folders, [path]: { open: true, loading: true } } });
        this.props.browse(path).then((children) => {
            if (!this.mounted) return;
            this.setState((s) => ({ folders: { ...s.folders, [path]: { open: true, loading: false, children } } }));
        }).catch((e: Error) => {
            if (!this.mounted) return;
            this.setState((s) => ({ folders: { ...s.folders, [path]: { open: true, loading: false, error: e.message } } }));
        });
    }

    private onQuery(query: string) {
        // Results of an earlier query never land after the text changed.
        this.searchSeq++;
        this.setState({ query, results: null, searchError: null });
        window.clearTimeout(this.searchTimer);
        if (query.trim().length < 2) {
            this.setState({ results: null, searching: false, searchError: null });
            return;
        }
        this.searchTimer = window.setTimeout(() => {
            const seq = ++this.searchSeq;
            this.setState({ searching: true });
            this.props.search(query.trim()).then((results) => {
                if (this.mounted && seq === this.searchSeq) this.setState({ results, searching: false, searchError: null });
            }).catch((e: Error) => {
                if (this.mounted && seq === this.searchSeq) this.setState({ searching: false, searchError: e.message });
            });
        }, 300);
    }

    private renderTag(node: TagNode, depth: number, showPath = false, tabStop = false) {
        const on = this.props.onPaths.has(node.path.toLowerCase());
        const info = node.info;
        const label = info?.friendlyName || node.name;
        const title = `${label !== node.name ? `${label}\n` : ''}${node.path}${info?.description ? `\n${info.description}` : ''}${info?.historyProvider ? `\nHistorian: ${info.historyProvider}` : ''}`
            + `${info && !info.history ? '\nNot historised: live values only' : ''}\n${on ? 'On the chart: untick to remove' : 'Click to add to the chart, or drag it onto the chart'}`;
        return (
            <li key={node.path} role="none">
                <div role="treeitem" aria-level={depth + 1} aria-selected={on} tabIndex={tabStop ? 0 : -1}
                    className={`pcu-tree__row pcu-tree__tag${on ? ' pcu-tree__tag--on' : ''}`}
                    style={{ paddingLeft: 6 + depth * 16 }} title={title} data-testid="pcu-tag" data-path={node.path} aria-pressed={on}
                    aria-disabled={this.props.readOnly || undefined}
                    draggable={!this.props.readOnly}
                    onDragStart={(e) => { e.dataTransfer.setData('application/x-pcu-tag', node.path); e.dataTransfer.setData('text/plain', node.path); e.dataTransfer.effectAllowed = 'copy'; }}
                    onClick={() => { if (on) this.props.onRevealTag?.(node.path); else if (!this.props.readOnly) this.props.onToggleTag(node); }}
                    onKeyDown={(e) => this.treeKey(e, () => { if (!this.props.readOnly) this.props.onToggleTag(node); })}>
                    {this.guides(depth)}
                    <span className="pcu-tree__caret" aria-hidden="true" />
                    <input type="checkbox" className="pcu-tree__check pcu-tree__check--live" checked={on} tabIndex={-1} aria-hidden="true"
                        disabled={this.props.readOnly} data-testid="pcu-tag-check"
                        onClick={(e) => e.stopPropagation()} onChange={() => this.props.onToggleTag(node)} />
                    {tagIcon(info)}
                    <span className="pcu-tree__name">
                        {label}
                        {showPath && <span className="pcu-tree__path">{node.path}</span>}
                    </span>
                    {info?.unit && <span className="pcu-tree__unit">{info.unit}</span>}
                    {info && !info.history && <span className="pcu-tree__flag" title="Not historised">live</span>}
                    {on && <span className="pcu-sr">on the chart</span>}
                </div>
            </li>
        );
    }

    /** Thin vertical lines that show which folder a row is in, as in a file tree. */
    private guides(depth: number) {
        return Array.from({ length: depth }, (_, i) => (
            <span key={i} className="pcu-tree__guide" style={{ left: 14 + i * 16 }} aria-hidden="true" />
        ));
    }

    /** Arrow keys move through the tree, Right and Left open and close a folder, Enter or Space picks. */
    private treeKey(e: React.KeyboardEvent<HTMLElement>, pick: () => void, folder?: { open: boolean; toggle(): void }) {
        const rows = Array.from((e.currentTarget.closest('.pcu-tree-wrap, .pcu-tree-results') ?? document)
            .querySelectorAll<HTMLElement>('[role=treeitem]'));
        const i = rows.indexOf(e.currentTarget as HTMLElement);
        const focus = (k: number) => { const r = rows[Math.max(0, Math.min(rows.length - 1, k))]; if (r) r.focus(); };
        if (e.key === 'ArrowDown') { e.preventDefault(); focus(i + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); focus(i - 1); }
        else if (e.key === 'Home') { e.preventDefault(); focus(0); }
        else if (e.key === 'End') { e.preventDefault(); focus(rows.length - 1); }
        else if (e.key === 'ArrowRight' && folder && !folder.open) { e.preventDefault(); folder.toggle(); }
        else if (e.key === 'ArrowLeft' && folder && folder.open) { e.preventDefault(); folder.toggle(); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
    }

    private renderNodes(nodes: TagNode[], depth: number): React.ReactNode {
        return (
            <ul className="pcu-tree" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Tags' : undefined}>
                {nodes.map((n) => {
                    if (!n.folder) return this.renderTag(n, depth);
                    const f = this.state.folders[n.path];
                    const open = !!f?.open;
                    const provider = /^\[[^\]]+\]$/.test(n.path) || (depth === 0 && /^\[[^\]]+\]/.test(n.name));
                    const toggle = () => this.toggleFolder(n.path);
                    return (
                        <li key={n.path} role="none">
                            <div role="treeitem" aria-level={depth + 1} aria-expanded={open} tabIndex={depth === 0 ? 0 : -1}
                                className="pcu-tree__row pcu-tree__folder" style={{ paddingLeft: 6 + depth * 16 }}
                                data-testid="pcu-folder" data-path={n.path} title={n.path}
                                onClick={toggle} onKeyDown={(e) => this.treeKey(e, toggle, { open, toggle })}>
                                {this.guides(depth)}
                                <span className={`pcu-tree__caret${open ? ' pcu-tree__caret--open' : ''}`} aria-hidden="true">
                                    <svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 1.5L7 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                                </span>
                                {provider ? ICONS.provider : open ? ICONS.folderOpen : ICONS.folder}
                                <span className="pcu-tree__name">{n.name}</span>
                                {f?.loading && <span className="pcu-spinner" aria-label="Loading" />}
                            </div>
                            {open && f.error && <div className="pcu-error" style={{ paddingLeft: 40 + depth * 16 }}>{f.error}</div>}
                            {open && f.children && (f.children.length
                                ? this.renderNodes(f.children, depth + 1)
                                : <div className="pcu-muted pcu-small" style={{ paddingLeft: 40 + depth * 16 }}>Empty folder</div>)}
                        </li>
                    );
                })}
            </ul>
        );
    }

    private renderTags() {
        const p = this.props;
        const s = this.state;
        return (
            <div className="pcu-panel__body">
                <input type="search" className="pcu-input pcu-search" placeholder="Search tags by name or path" value={s.query}
                    aria-label="Search tags" data-testid="pcu-search" onChange={(e) => this.onQuery(e.target.value)} />
                {!s.results && !s.searching && <p className="pcu-muted pcu-small pcu-tree__help">Click a tag to put it on the chart, or drag it onto the chart. Untick it to take it off.</p>}
                {s.results ? (
                    <div>
                        {s.searching && <div className="pcu-muted">Searching…</div>}
                        {s.results.items.length === 0 && !s.searching && <div className="pcu-muted">No tags match "{s.query}".
                            {/* (A path typed outside the tags this chart may show: say so, not only "no match".) */}
                            {/^\[|\//.test(s.query) && s.roots && s.roots.length > 0 && <> This chart shows tags under {s.roots.map((r) => r.path).join(', ')} only.</>}</div>}
                        <ul className="pcu-tree pcu-tree-results" role="tree" aria-label="Matching tags">{s.results.items.map((n, i) => this.renderTag(n, 0, true, i === 0))}</ul>
                        {!s.results.complete && <div className="pcu-muted">Showing the first matches. Type more to narrow down.</div>}
                    </div>
                ) : s.searching ? <div className="pcu-muted">Searching…</div> : (
                    <div className="pcu-tree-wrap">
                        {s.rootsError && <div className="pcu-error">{s.rootsError}</div>}
                        {!s.roots && !s.rootsError && <div className="pcu-muted">Loading tags…</div>}
                        {s.roots && this.renderNodes(s.roots, 0)}
                    </div>
                )}
                {s.searchError && <div className="pcu-error">{s.searchError}</div>}
                {p.bound.some((b) => !s.query.trim() || b.name.toLowerCase().includes(s.query.trim().toLowerCase())) && (
                    <div className="pcu-section">
                        <h4 className="pcu-h">Bound pens</h4>
                        <ul className="pcu-tree pcu-tree-results" role="tree" aria-label="Bound pens">
                            {p.bound.filter((b) => !s.query.trim() || b.name.toLowerCase().includes(s.query.trim().toLowerCase())).map((b, bi) => {
                                const on = p.onBound.has(b.id);
                                return (
                                    <li key={b.id} role="none">
                                        <div role="treeitem" tabIndex={bi === 0 ? 0 : -1} aria-selected={on} aria-pressed={on}
                                            className={`pcu-tree__row pcu-tree__tag${on ? ' pcu-tree__tag--on' : ''}`}
                                            aria-disabled={p.readOnly || undefined} data-testid="pcu-bound" data-id={b.id}
                                            style={{ paddingLeft: 6 }}
                                            title={`${plural(b.points, 'point')}${b.skipped ? `, ${plural(b.skipped, 'row')} without a readable time` : ''}\nFrom a binding on this view`}
                                            onClick={() => { if (on) p.onRevealBound?.(b.id); else if (!p.readOnly) p.onToggleBound(b.id); }}
                                            onKeyDown={(e) => this.treeKey(e, () => { if (!p.readOnly) p.onToggleBound(b.id); })}>
                                            <input type="checkbox" className="pcu-tree__check pcu-tree__check--live" checked={on} tabIndex={-1} aria-hidden="true"
                                                disabled={p.readOnly} data-testid="pcu-bound-check"
                                                onClick={(e) => e.stopPropagation()} onChange={() => p.onToggleBound(b.id)} />
                                            {ICONS.bound}
                                            <span className="pcu-tree__name">{b.name}</span>
                                            {b.unit && <span className="pcu-tree__unit">{b.unit}</span>}
                                            {on && <span className="pcu-sr">on the chart</span>}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                )}
                {!p.readOnly && (
                    <button type="button" className="pcu-btn pcu-btn--wide" data-testid="pcu-add-calc" onClick={p.onAddCalc}>
                        + Calculated pen
                    </button>
                )}
            </div>
        );
    }

    private renderPen(r: PenRow, i: number, count: number) {
        const p = this.props;
        const open = this.state.editing === r.pen.id;
        const plots = Math.max(1, p.plotCount);
        return (
            <li key={r.pen.id} className="pcu-pen" data-testid="pcu-pen" data-id={r.pen.id} data-plot={r.plot}
                draggable={!p.readOnly && !r.discrete}
                onDragStart={(e) => { e.dataTransfer.setData('application/x-pcu-pen', r.pen.id); e.dataTransfer.effectAllowed = 'move'; }}>
                <div className="pcu-pen__row">
                    <input type="checkbox" checked={r.pen.visible} aria-label={`Show ${r.name}`}
                        onChange={(e) => p.onPenChange(r.pen.id, { visible: e.target.checked })} />
                    {/* A step lane with states has a colour per state, not one: its swatch shows them and opens their editor. */}
                    {r.discrete && r.states && r.states.length > 0 ? (
                        <button type="button" className="pcu-pen__color pcu-pen__color--states" data-testid="pcu-pen-states-swatch"
                            aria-label={`State colours of ${r.name}`} title="A colour per state: click to set them" disabled={p.readOnly}
                            style={{ background: stateStripes(r.states.map((st) => st.color)) }}
                            onClick={() => this.setState({ editing: open ? null : r.pen.id })} />
                    ) : (
                        <input type="color" className="pcu-pen__color" value={toHex(r.pen.color)} aria-label={`Colour of ${r.name}`}
                            disabled={p.readOnly} onChange={(e) => p.onPenChange(r.pen.id, { color: e.target.value })} />
                    )}
                    <button type="button" className="pcu-pen__name" title={`${r.source}\nClick for its settings${!p.readOnly && !r.discrete ? '; drag onto another plot to move it' : ''}`}
                        aria-expanded={open} onClick={() => this.setState({ editing: open ? null : r.pen.id })}>
                        {r.name}{r.unit ? <span className="pcu-tree__unit"> {r.unit}</span> : null}
                        <span className="pcu-pen__src">{r.source}</span>
                    </button>
                    {!p.readOnly && (
                        <button type="button" className="pcu-icon" aria-label={`Remove ${r.name}`} title="Remove from the chart"
                            data-testid="pcu-pen-remove" onClick={() => p.onPenRemove(r.pen.id)}>×</button>
                    )}
                </div>
                {r.error && <div className="pcu-error">{r.error}</div>}
                {!r.error && <div className="pcu-pen__stat">{!r.pen.visible ? 'Hidden: click its legend entry or tick it to show it' : r.bars && r.pen.bars
                    ? `${plural(r.bars.count, 'bar')}, ${barQualifier(r.pen.bars)}${r.bars.running ? ' (the last one so far)' : ''}` : r.points ? `${plural(r.points, 'point')}${r.aggregated
                    ? (r.calculated ? ', calculated from aggregated data: zoom in for raw' : ', aggregated to the chart width')
                    : r.reduced ? ', changes reduced to the chart width: zoom in for every change'
                        : r.calculated ? ', calculated from raw data' : ', raw'}`
                    : r.heldFrom ? `No samples in this range: ${r.heldFrom}` : 'No data in this range'}</div>}
                {!r.error && r.overrun && <div className="pcu-error">Live values came faster than the chart can take; some were skipped.</div>}
                {open && !p.readOnly && (
                    <div className="pcu-pen__edit">
                        <label>Name <input className="pcu-input" value={r.pen.name ?? ''} placeholder={r.name}
                            onChange={(e) => p.onPenChange(r.pen.id, { name: e.target.value || undefined })} /></label>
                        <label>Unit <input className="pcu-input" value={r.pen.unit ?? ''} placeholder={r.unit}
                            onChange={(e) => p.onPenChange(r.pen.id, { unit: e.target.value || undefined })} /></label>
                        <label>Format <input className="pcu-input" value={r.pen.format ?? ''} placeholder={r.format || '#,##0.##'}
                            onChange={(e) => p.onPenChange(r.pen.id, { format: e.target.value || undefined })} /></label>
                        {!r.discrete && (
                            <label>Plot <select className="pcu-input" value={r.plot || 1} data-testid="pcu-pen-plot"
                                onChange={(e) => p.onPenPlot(r.pen.id, parseInt(e.target.value, 10))}>
                                {Array.from({ length: plots }, (_, k) => <option key={k + 1} value={k + 1}>Plot {k + 1}</option>)}
                                <option value={plots + 1}>New plot below</option>
                            </select></label>
                        )}
                        <label>Axis <select className="pcu-input" value={r.pen.axis}
                            onChange={(e) => p.onPenChange(r.pen.id, { axis: e.target.value as AxisSide })}>
                            <option value="auto">Automatic</option><option value="left">Left</option><option value="right">Right</option>
                        </select></label>
                        <label>Show as <select className="pcu-input" value={r.showAs ?? (r.discrete ? 'lane' : 'line')} data-testid="pcu-pen-show-as"
                            onChange={(e) => p.onPenChange(r.pen.id, showAsPatch(e.target.value as ShowAs))}>
                            {SHOW_AS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select></label>
                        {r.showAs === 'bar' && this.renderBars(r)}
                        {/* A step lane's states, each with its colour: set here for this chart, or as the configuration or binding says. */}
                        {r.discrete && r.states && r.states.length > 0 && (
                            <fieldset className="pcu-states" data-testid="pcu-pen-states">
                                <legend>State colours</legend>
                                {r.states.map((st) => (
                                    <div key={st.key} className="pcu-states__row">
                                        <input type="color" value={st.color} aria-label={`Colour of ${st.key}`} data-testid="pcu-state-color"
                                            onChange={(e) => p.onPenChange(r.pen.id, { stateColors: { ...(r.pen.stateColors ?? {}), [st.key]: e.target.value } })} />
                                        <span className="pcu-states__name">{st.key}</span>
                                        {st.own && <button type="button" className="pcu-link" title="Back to the configuration's or the automatic colour"
                                            onClick={() => {
                                                const next = { ...(r.pen.stateColors ?? {}) };
                                                delete next[st.key];
                                                p.onPenChange(r.pen.id, { stateColors: Object.keys(next).length ? next : undefined });
                                            }}>Reset</button>}
                                    </div>
                                ))}
                            </fieldset>
                        )}
                        <div className="pcu-row">
                            <button type="button" className="pcu-btn" disabled={i === 0} onClick={() => p.onPenMove(r.pen.id, -1)}>Up</button>
                            <button type="button" className="pcu-btn" disabled={i === count - 1} onClick={() => p.onPenMove(r.pen.id, 1)}>Down</button>
                            {r.pen.kind === 'calc' && <button type="button" className="pcu-btn" onClick={() => p.onEditCalc(r.pen.id)}>Expression…</button>}
                        </div>
                    </div>
                )}
            </li>
        );
    }

    /**
     * A pen shown as bars: one bar per so many minutes, hours, ... (or Automatic: a bar per point
     * as the chart reads the pen), and what each bar is of the values stored in its period.
     */
    private renderBars(r: PenRow) {
        const p = this.props;
        const spec = r.pen.bars;
        const set = (next: Partial<BarSpec> | null) => p.onPenChange(r.pen.id, {
            bars: next === null ? undefined : { every: spec?.every ?? 1, unit: spec?.unit ?? 'hour', value: spec?.value ?? 'avg', ...next }
        });
        // (Bars per period are read from a tag's history; a bound or calculated pen has bars per point.)
        if (r.pen.kind !== 'tag') return null;
        return (
            <fieldset className="pcu-bars" data-testid="pcu-pen-bars">
                <legend>Bars</legend>
                <label htmlFor={`pcu-bars-unit-${r.pen.id}`}>One bar per</label>
                <span className="pcu-bars__per">
                    {spec && <input className="pcu-input pcu-bars__every" type="number" min={1} max={999} value={spec.every}
                        aria-label="How many per bar" data-testid="pcu-bars-every"
                        onChange={(e) => {
                            const n = Math.round(Number(e.target.value));
                            if (Number.isFinite(n) && n >= 1 && n <= 999) set({ every: n });
                        }} />}
                    <select id={`pcu-bars-unit-${r.pen.id}`} className="pcu-input" value={spec?.unit ?? 'auto'} data-testid="pcu-bars-unit"
                        onChange={(e) => set(e.target.value === 'auto' ? null : { unit: e.target.value as BarUnit, every: spec?.every ?? 1 })}>
                        <option value="auto">Automatic</option>
                        {BAR_UNITS.map((u) => <option key={u} value={u}>{spec?.every === 1 ? u : unitChoice(u)}</option>)}
                    </select>
                </span>
                <span className="pcu-bars__label">Each bar is</span>
                {spec ? (
                    <select className="pcu-input" value={spec.value} aria-label="Each bar is" data-testid="pcu-bars-value"
                        onChange={(e) => set({ value: e.target.value as BarValue })}>
                        {BAR_VALUES.map((v) => <option key={v} value={v}>{barValueChoice(v)}</option>)}
                    </select>
                ) : <span className="pcu-bars__auto">the average of its slice</span>}
                <p className="pcu-bars__help">
                    {spec
                        ? `Bars start on the ${spec.unit === 'week' ? 'Monday' : spec.unit === 'month' ? 'first of the month' : spec.unit === 'day' ? 'day at 00:00' : spec.unit}`
                            + ` in ${p.tz}. ${spec.value === 'sum' ? `Sum adds the values stored in each ${periodWords(spec)}: right for amounts logged per event (a count, a batch weight). For a rate such as m³/h, pick the average.`
                                : spec.value === 'median' ? 'The median reads every stored value, so a long range takes longer.'
                                    : spec.value === 'count' ? 'Count is how many values were stored in each period.' : ''}`
                        : 'As the chart reads the pen: a bar per stored value, or per slice of the chart\'s width when there are more. Pick a period for a sum, median or count.'}
                </p>
            </fieldset>
        );
    }

    private renderPens() {
        const p = this.props;
        if (p.pens.length === 0) {
            return <div className="pcu-panel__body"><p className="pcu-muted">No pens yet. Add tags from the Tags tab.</p></div>;
        }
        // Grouped as the chart draws them: plot by plot, then the step lanes, then hidden pens.
        const groups: Array<{ key: string; title: string; plot: number; rows: PenRow[] }> = [];
        const groupOf = (r: PenRow) => (r.discrete ? 'lanes' : r.plot ? `plot${r.plot}` : 'hidden');
        const order = (k: string) => (k === 'lanes' ? 1000 : k === 'hidden' ? 2000 : parseInt(k.slice(4), 10));
        for (const r of p.pens) {
            const k = groupOf(r);
            let g = groups.find((x) => x.key === k);
            if (!g) {
                g = { key: k, plot: r.plot, rows: [],
                    title: k === 'lanes' ? 'Step lanes' : k === 'hidden' ? 'Hidden' : `Plot ${r.plot}${r.plotUnits ? ` · ${r.plotUnits}` : ''}` };
                groups.push(g);
            }
            g.rows.push(r);
        }
        groups.sort((a, b) => order(a.key) - order(b.key));
        const grouped = p.plotCount > 1 || groups.length > 1;
        const notesHere = p.notes.length;
        const drop = (plot: number) => !p.readOnly && plot > 0 ? {
            onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('application/x-pcu-pen')) e.preventDefault(); },
            onDrop: (e: React.DragEvent) => {
                const id = e.dataTransfer.getData('application/x-pcu-pen');
                if (id) { e.preventDefault(); p.onPenPlot(id, plot); }
            }
        } : {};
        return (
            <div className="pcu-panel__body">
                {notesHere > 0 && (
                    <button type="button" className="pcu-link pcu-small" data-testid="pcu-notes-jump"
                        onClick={(e) => e.currentTarget.closest('.pcu-panel__body')?.querySelector('[data-testid=pcu-notes]')?.scrollIntoView({ behavior: 'smooth' })}>
                        {plural(notesHere, 'note')} in this range ↓</button>
                )}
                {groups.map((g) => (
                    <div key={g.key} className={`pcu-plotgroup${grouped ? ' pcu-plotgroup--framed' : ''}`} data-testid="pcu-plot-group"
                        data-plot={g.plot} {...drop(g.key.startsWith('plot') ? g.plot : 0)}>
                        {grouped && <h4 className="pcu-h pcu-plotgroup__title">{g.title.split(' · ')[0]}
                    {g.title.includes(' · ') && <span className="pcu-plotgroup__units"> · {g.title.split(' · ')[1]}</span>}</h4>}
                        <ul className="pcu-pens">
                            {g.rows.map((r) => this.renderPen(r, p.pens.indexOf(r), p.pens.length))}
                        </ul>
                    </div>
                ))}
                {!p.readOnly && p.pens.some((r) => !r.discrete) && (
                    <div className="pcu-plotgroup pcu-plotgroup--new" data-testid="pcu-plot-new" {...drop(Math.max(1, p.plotCount) + 1)}>
                        Drop a pen here for a new plot below
                    </div>
                )}
                {this.renderNotes()}
            </div>
        );
    }

    private renderNotes() {
        const p = this.props;
        if (p.notes.length === 0 && !p.notesError) return null;
        return (
            <div className="pcu-section" data-testid="pcu-notes">
                <h4 className="pcu-h">Notes in this range</h4>
                {p.notesError && <div className="pcu-error pcu-small">{p.notesError}</div>}
                <ul className="pcu-notes">
                    {p.notes.slice().sort((a, b) => a.t - b.t).map((n) => (
                        <li key={n.id} data-testid="pcu-note-item">
                            <span className="pcu-notes__dot" style={{ background: n.color ?? '#52514e' }} aria-hidden="true" />
                            <button type="button" className="pcu-notes__body" disabled={!n.historian || !p.canNote || n.readOnly}
                                title={n.readOnly ? 'From the view (a binding): change it at its source'
                                    : n.historian ? (p.canNote ? 'Click to change or delete' : 'From the historian: you may not change notes here') : 'Kept with this chart'}
                                onClick={() => p.onNoteOpen(n.id)}>
                                <span className="pcu-notes__time">{formatLong(n.t, p.tz)}{n.t2 ? ` to ${formatLong(n.t2, p.tz)}` : ''}</span>
                                <span className="pcu-notes__text">{n.text}</span>
                                <span className="pcu-notes__pen">{n.pen || 'This chart'}</span>
                                {/* (The reason in words, not a tooltip a finger cannot open.) */}
                                {(n.readOnly || (n.historian && !p.canNote)) && <span className="pcu-notes__why" data-testid="pcu-note-why">
                                    {n.readOnly ? 'Change it where the binding reads it' : p.signedIn ? 'From the historian: your role may not change it here' : 'From the historian: sign in to change notes'}</span>}
                            </button>
                            {!n.historian && !p.readOnly && <button type="button" className="pcu-icon" aria-label="Remove note" onClick={() => p.onNoteRemove(n.id)}>×</button>}
                        </li>
                    ))}
                </ul>
            </div>
        );
    }

    private renderCharts() {
        const p = this.props;
        const f = this.state.chartFilter.toLowerCase();
        const sort = this.state.chartSort;
        const matches = (c: ChartSummary) => !f || `${c.title} ${c.folder} ${c.owner}`.toLowerCase().includes(f);
        const list = (p.charts ?? []).filter(matches);
        const mine = list.filter((c) => c.mine);
        const shared = list.filter((c) => !c.mine);
        const canStar = !!p.canStar;
        const groups = (items: ChartSummary[], key: (c: ChartSummary) => string) => {
            const m = new Map<string, ChartSummary[]>();
            items.forEach((c) => {
                const k = key(c);
                if (!m.has(k)) m.set(k, []);
                m.get(k)!.push(c);
            });
            return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
        };
        // The star of a row: what a click does in its tooltip, with the count of a shared chart.
        const star = (id: string, title: string | null, starred: boolean, stars: number | null | undefined) => {
            const count = starsText(stars);
            return (
                <button type="button" className={`pcu-star${starred ? ' pcu-star--on' : ''}${canStar ? '' : ' pcu-star--off'}`}
                    data-testid="pcu-chart-star" data-id={id} aria-pressed={canStar ? starred : undefined}
                    aria-label={`${canStar ? 'Favourite' : starAction(false, false)}${title ? `: ${title}` : ''}${count ? `. ${count}` : ''}`}
                    title={[starAction(starred, canStar), count].filter(Boolean).join('\n')}
                    onClick={() => p.onStar?.(id, !starred)}>
                    {starIcon(starred)}
                    {!!stars && <span className="pcu-star__count" data-testid="pcu-chart-stars" aria-hidden="true">{stars.toLocaleString('en')}</span>}
                </button>
            );
        };
        const item = (c: ChartSummary, where?: string) => (
            <li key={c.id} className="pcu-chartrow">
                <button type="button" className={`pcu-chart${c.id === p.currentChartId ? ' pcu-chart--current' : ''}`}
                    data-testid="pcu-chart-item" data-id={c.id} onClick={() => p.onOpenChart(c.id)}
                    title={`${c.title}\n${c.visibility === 'roles' ? `Shared with ${c.roles.join(', ')}` : c.visibility === 'everyone'
                        ? 'Shared with everyone' : 'Private'}${c.mine ? '' : `\nBy ${c.owner}`}${c.folder ? `\nIn ${c.folder}` : ''}`}>
                    <span className="pcu-chart__vis" aria-hidden="true">{VIS_ICON[c.visibility] ?? null}</span>
                    <span className="pcu-chart__title">{c.title}</span>
                    {where && <span className="pcu-chart__owner">{where}</span>}
                </button>
                {star(c.id, c.title, !!c.starred, c.stars)}
            </li>
        );
        // A star whose chart cannot be opened: why, never the title (the gateway does not send it).
        const gone = (fav: Favourite<ChartSummary>) => {
            const u = unavailable(fav.status);
            return (
                <li key={fav.id} className="pcu-chartrow">
                    <div className="pcu-chart pcu-chart--gone" data-testid="pcu-fav-gone" data-id={fav.id} data-status={fav.status}>
                        <span className="pcu-chart__vis" aria-hidden="true">{GONE_ICON}</span>
                        <span className="pcu-chart__title">{u.title}<span className="pcu-chart__why">{u.why}</span></span>
                    </div>
                    {star(fav.id, u.title, true, null)}
                </li>
            );
        };
        const section = (title: string, items: ChartSummary[], key: (c: ChartSummary) => string, testId: string) => (
            <div className="pcu-section" data-testid={testId}>
                <h4 className="pcu-h">{title}</h4>
                {items.length === 0 ? <p className="pcu-muted">None.</p> : sort === 'stars'
                    // Most starred: one list, each chart with its folder (and owner) beside it.
                    ? <ul className="pcu-charts">{byStars(items).map((c) => item(c, key(c)))}</ul>
                    : groups(items, key).map(([folder, cs]) => (
                        <div key={folder || '-'} className="pcu-folder">
                            {folder && <div className="pcu-folder__name">{ICONS.folder} {folder}</div>}
                            <ul className={`pcu-charts${folder ? ' pcu-charts--nested' : ''}`}>{cs.map((c) => item(c))}</ul>
                        </div>
                    ))}
            </div>
        );
        const favs = favouriteRows(p.favourites ?? [], sort, matches, !!f);
        return (
            <div className="pcu-panel__body">
                <input type="search" className="pcu-input pcu-search" placeholder="Filter charts" value={this.state.chartFilter}
                    aria-label="Filter saved charts" onChange={(e) => this.setState({ chartFilter: e.target.value })} />
                <div className="pcu-chartbar">
                    {p.charts && p.charts.length > 0 && <div className="pcu-chartsort" role="group" aria-label="Sort the charts">
                        {(['name', 'stars'] as ChartSort[]).map((k) => (
                            <button key={k} type="button" className={`pcu-chartsort__opt${sort === k ? ' pcu-chartsort__opt--on' : ''}`}
                                aria-pressed={sort === k} data-testid={`pcu-chart-sort-${k}`}
                                title={k === 'stars' ? 'Shared charts by how many people starred them' : 'By folder and title'}
                                onClick={() => this.setState({ chartSort: k })}>{SORT_LABEL[k]}</button>
                        ))}
                    </div>}
                    <div className="pcu-spacer" />
                    <button type="button" className="pcu-btn" onClick={p.onRefreshCharts} title="Read the list again" aria-label="Refresh the list">↻ Refresh</button>
                </div>
                {p.chartsError && <div className="pcu-error">{p.chartsError}</div>}
                {!p.charts && !p.chartsError && <div className="pcu-muted">Loading charts…</div>}
                {p.charts && <div className="pcu-section" data-testid="pcu-favourites">
                    <h4 className="pcu-h">Favourites</h4>
                    {!canStar ? <p className="pcu-muted pcu-small" data-testid="pcu-fav-signin">Sign in to star charts and keep them here.</p>
                        : favs.length === 0 ? <p className="pcu-muted pcu-small" data-testid="pcu-fav-empty">{f ? 'None match.'
                            : <>Star a chart ({starIcon(false)}) to keep it here.</>}</p>
                            : <ul className="pcu-charts">{favs.map((x) => x.chart ? item(x.chart, x.chart.mine ? undefined : x.chart.owner) : gone(x))}</ul>}
                </div>}
                {p.charts && section('My charts', mine, (c) => c.folder, 'pcu-charts-mine')}
                {p.charts && section('Shared with me', shared, (c) => c.folder ? `${c.owner} / ${c.folder}` : c.owner, 'pcu-charts-shared')}
            </div>
        );
    }

    render() {
        const p = this.props;
        const tab = (t: Tab, label: string) => (
            <button type="button" role="tab" aria-selected={p.tab === t} className={`pcu-tab${p.tab === t ? ' pcu-tab--on' : ''}`}
                data-testid={`pcu-tab-${t}`} onClick={() => p.onTab(t)}>{label}</button>
        );
        return (
            <aside className="pcu-panel" style={{ width: p.width }} aria-label="Side panel">
                <div className="pcu-tabs" role="tablist">
                    {!p.readOnly && tab('tags', 'Tags')}
                    {tab('pens', `Pens (${p.pens.length})`)}
                    {tab('charts', 'Charts')}
                    <button type="button" className="pcu-icon pcu-panel__close" aria-label="Close the side panel" onClick={p.onClose}>×</button>
                </div>
                {p.tab === 'tags' && !p.readOnly && this.renderTags()}
                {p.tab === 'pens' && this.renderPens()}
                {p.tab === 'charts' && this.renderCharts()}
            </aside>
        );
    }
}

/** A colour as #rrggbb for the colour input. */
export /** A swatch's background with the first four state colours side by side. */
function stateStripes(colors: string[]): string {
    const cs = colors.slice(0, 4);
    const step = 100 / cs.length;
    return `linear-gradient(to right, ${cs.map((c, k) => `${c} ${k * step}% ${(k + 1) * step}%`).join(', ')})`;
}

function toHex(c: string): string {
    if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c.slice(1).split('').map((x) => x + x).join('').toLowerCase();
    return '#2a78d6';
}

const ICON_PROPS = { viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true } as const;

/** A favourite whose chart cannot be opened. */
const GONE_ICON = <svg {...VIS_SVG}><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M3.8 12.2l8.4-8.4" stroke="currentColor" strokeWidth="1.3" /></svg>;

const ICONS = {
    provider: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--provider"><ellipse cx="8" cy="3.8" rx="5.5" ry="2.1" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M2.5 3.8v8.4c0 1.2 2.5 2.1 5.5 2.1s5.5-.9 5.5-2.1V3.8M2.5 8c0 1.2 2.5 2.1 5.5 2.1s5.5-.9 5.5-2.1" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>,
    folder: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--folder"><path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.5 1.6h5.7c.7 0 1.2.5 1.2 1.2v6.4c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z" fill="currentColor" opacity="0.85" /></svg>,
    folderOpen: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--folder"><path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.4l1.5 1.6h5c.7 0 1.2.5 1.2 1.2v.9H4.3L2.2 12.6l-.7-.4z" fill="currentColor" opacity="0.6" /><path d="M4.1 7h10.6l-2 6.4H2z" fill="currentColor" opacity="0.85" /></svg>,
    number: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M4 11l2.2-6M7.8 11L10 5M3.6 7.2h7.6M3.2 9h7.6" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" /></svg>,
    bool: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><rect x="1.5" y="4.5" width="13" height="7" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="11" cy="8" r="2" fill="currentColor" /></svg>,
    text: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M4.5 11l2-6 2 6M5.2 9h2.6M10 8.2h2.2M10 10.2h2.2" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" /></svg>,
    bound: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><path d="M6.5 9.5l3-3M5 7.5L3.6 8.9a2.3 2.3 0 003.3 3.3L8.3 11M11 8.5l1.4-1.4a2.3 2.3 0 00-3.3-3.3L7.7 5.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>,
    tag: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><path d="M2 3.2v4.3l6.3 6.3 5.5-5.5L7.5 2H3.2C2.5 2 2 2.5 2 3.2z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /><circle cx="5" cy="5" r="1.1" fill="currentColor" /></svg>
};

/** A tag's icon by its data type: number, boolean, text, or a plain tag when not known. */
function tagIcon(info: TagNodeInfo | undefined): React.ReactElement {
    const t = (info?.dataType ?? '').toLowerCase();
    if (t.startsWith('bool')) return ICONS.bool;
    if (t.includes('string') || t.includes('text') || t === 'document') return ICONS.text;
    if (/int|float|double|long|short|byte|number/.test(t)) return ICONS.number;
    return ICONS.tag;
}

/** "1 point", "1,348 points". */
export function plural(n: number, word: string): string {
    return `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;
}
