import * as React from 'react';
import { PenState } from '../chart/state';
import type { TagNodeInfo } from '../chart/penFacts';
import { barQualifier } from '../chart/bars';
import { ShowAs } from '../chart/showAs';

import { formatLong } from '../chart/format';
import { starClass, starFailure, starIcon } from './Star';
import { watchCover } from './overlays';
import { groupPens, penGroup, showGroups } from '../chart/penGroups';
import { ChartSort, clearable, Favourite, favouriteRows, byStars, goneWhen, SORT_LABEL, starAction, starsText, StarStatus, unavailable } from '../chart/favourites';
import { cutMiddle } from '../chart/names';
import { textMeasurer } from './measure';
import type { ChartSummary } from './SavedCharts';

/** A screen used by touch only (no pointer that hovers): it is tapped, not clicked, and nothing is dragged. */
const touchOnly = (): boolean => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(hover: none)').matches;

export type { TagNodeInfo };

/** A folder's children as the gateway shows them: a big folder only its first ones, by name. */
export interface TagListing {
    items: TagNode[];
    /** More children than shown. */
    truncated?: boolean;
    /** How many are shown at most. */
    shown?: number;
}

export interface TagNode {
    path: string;
    name: string;
    folder: boolean;
    hasChildren: boolean;
    info?: TagNodeInfo;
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
    bars?: { count: number; running: boolean;
        /** The last one, still filling, beyond the plot: its value and where ("102,138.9, above the plot"). */
        beyond?: string };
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
    /** Why favourites are unavailable now (their table could not be created), if they are. */
    favouritesProblem?: string | null;
    /** Per chart, a star change on its way or refused. */
    starStatus?: Record<string, StarStatus>;
    currentChartId: string | null;
    /**
     * Changes when the chart switches to another configuration (other providers, roots and tags):
     * the tag tree and search start again, and answers asked before are not shown.
     */
    generation?: number;
    browse(path: string | null): Promise<TagListing>;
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
    /** Opens a pen's settings. */
    onPenEdit(id: string): void;
    /** The pen whose settings are open, marked in the list. */
    editingPen?: string | null;
    onPenChange(id: string, patch: Partial<PenState>): void;
    onPenRemove(id: string): void;
    onPenPlot(id: string, plot: number): void;
    onNoteRemove(id: string): void;
    onNoteOpen(id: string): void;
    onOpenChart(id: string): void;
    onRefreshCharts(): void;
    /** Stars a chart or takes the star off (or, when the user may not star, says why). */
    onStar?(id: string, on: boolean): void;
    /** Takes the stars off these charts (deleted, or no chart has the id). */
    onClearRemoved?(ids: string[]): void;
    onClose(): void;
    /** Out of sight while an editor takes its place (it keeps its state: open folders, search). */
    hidden?: boolean;
}

interface Folder {
    open: boolean;
    loading: boolean;
    error?: string;
    children?: TagNode[];
    /** Only the first ones shown (this many): search finds the others. */
    cut?: number;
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
    /** The panel's inner width as last drawn: a long chart title is cut to two lines of it. */
    listW: number;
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
        chartFilter: '', chartSort: 'name', listW: 0
    };
    private measureTitle = textMeasurer('13px "Noto Sans", "Segoe UI", system-ui, sans-serif');

    private readWidth() {
        const w = this.aside.current?.clientWidth ?? 0;
        if (w && Math.abs(w - this.state.listW) > 2) this.setState({ listW: w });
    }
    private searchTimer = 0;
    private searchSeq = 0;
    private mounted = false;
    private aside = React.createRef<HTMLElement>();
    private unwatch: () => void = () => undefined;

    componentDidMount(): void {
        this.mounted = true;
        this.loadRoots();
        // (Its lists scroll their last rows above anything the page floats over the panel's bottom.)
        this.unwatch = watchCover(() => this.aside.current, () => this.aside.current);
        this.readWidth();
    }

    componentDidUpdate(prev: SidePanelProps): void {
        this.readWidth();
        if (prev.generation !== this.props.generation) this.restart();
    }

    /** The tag tree and search as on a first open: roots read again, nothing open, no query. */
    private restart() {
        this.searchSeq++;
        window.clearTimeout(this.searchTimer);
        this.setState({ folders: {}, roots: null, rootsError: null, query: '', results: null, searching: false, searchError: null });
        this.loadRoots();
    }

    /** Whether an answer asked at `generation` may still be shown. */
    private current(generation: number | undefined): boolean {
        return this.mounted && generation === this.props.generation;
    }

    componentWillUnmount(): void {
        this.unwatch();
        this.mounted = false;
        window.clearTimeout(this.searchTimer);
    }

    private loadRoots() {
        const gen = this.props.generation;
        this.props.browse(null).then(({ items: roots }) => {
            if (!this.current(gen)) return;
            this.setState({ roots, rootsError: null });
            // A single root opens by itself.
            if (roots.length === 1 && roots[0].folder) this.toggleFolder(roots[0].path);
        }).catch((e: Error) => this.current(gen) && this.setState({ rootsError: e.message }));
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
        const gen = this.props.generation;
        this.props.browse(path).then(({ items: children, truncated, shown }) => {
            if (!this.current(gen)) return;
            const cut = truncated ? shown ?? children.length : undefined;
            this.setState((s) => ({ folders: { ...s.folders, [path]: { open: true, loading: false, children, cut } } }));
        }).catch((e: Error) => {
            if (!this.current(gen)) return;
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
            const gen = this.props.generation;
            this.setState({ searching: true });
            this.props.search(query.trim()).then((results) => {
                if (this.current(gen) && seq === this.searchSeq) this.setState({ results, searching: false, searchError: null });
            }).catch((e: Error) => {
                if (this.current(gen) && seq === this.searchSeq) this.setState({ searching: false, searchError: e.message });
            });
        }, 300);
    }

    private renderTag(node: TagNode, depth: number, showPath = false, tabStop = false) {
        const on = this.props.onPaths.has(node.path.toLowerCase());
        const info = node.info;
        // The tag's name leads, as the legend names its pen; its tooltip (a friendly name) is grey beside it.
        const friendly = info?.friendlyName && info.friendlyName !== node.name ? info.friendlyName : '';
        const title = `${node.name}${friendly ? ` (${friendly})` : ''}\n${node.path}${info?.description ? `\n${info.description}` : ''}${info?.historyProvider ? `\nHistorian: ${info.historyProvider}` : ''}`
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
                        {node.name}
                        {friendly && <span className="pcu-tree__friendly" data-testid="pcu-tag-friendly"> {friendly}</span>}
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
                            {open && f.cut !== undefined && (
                                <div className="pcu-muted pcu-small" style={{ paddingLeft: 40 + depth * 16 }} data-testid="pcu-folder-cut">
                                    {`First ${f.cut.toLocaleString('en-US')} shown: search to find the others.`}
                                </div>
                            )}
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
                {!s.results && !s.searching && <p className="pcu-muted pcu-small pcu-tree__help" data-testid="pcu-tree-help">{touchOnly()
                    // (A finger taps, and a tag is not dragged out of a sheet over the chart.)
                    ? 'Tap a tag to put it on the chart. Untick it to take it off.'
                    : 'Click a tag to put it on the chart, or drag it onto the chart. Untick it to take it off.'}</p>}
                {s.results ? (
                    <div>
                        {s.searching && <div className="pcu-muted">Searching…</div>}
                        {s.results.items.length === 0 && !s.searching
                            && <SearchNone query={s.query} complete={s.results.complete} roots={(s.roots ?? []).map((r) => r.path)} />}
                        <ul className="pcu-tree pcu-tree-results" role="tree" aria-label="Matching tags">{s.results.items.map((n, i) => this.renderTag(n, 0, true, i === 0))}</ul>
                        {!s.results.complete && s.results.items.length > 0 && <div className="pcu-muted">Showing the first matches. Type more to narrow down.</div>}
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

    private renderPen(r: PenRow) {
        const p = this.props;
        const open = p.editingPen === r.pen.id;
        return (
            <li key={r.pen.id} className={`pcu-pen${open ? ' pcu-pen--editing' : ''}`} data-testid="pcu-pen" data-id={r.pen.id} data-plot={r.plot}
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
                            aria-haspopup="dialog" onClick={() => p.onPenEdit(r.pen.id)} />
                    ) : (
                        <input type="color" className="pcu-pen__color" value={toHex(r.pen.color)} aria-label={`Colour of ${r.name}`}
                            disabled={p.readOnly} onChange={(e) => p.onPenChange(r.pen.id, { color: e.target.value })} />
                    )}
                    {p.readOnly ? (
                        <span className="pcu-pen__name" title={r.source}>
                            {r.name}{r.unit ? <span className="pcu-tree__unit"> {r.unit}</span> : null}
                            <span className="pcu-pen__src">{r.source}</span>
                        </span>
                    ) : (
                        <button type="button" className="pcu-pen__name" aria-haspopup="dialog" data-testid="pcu-pen-edit"
                            title={`${r.source}\nClick for its settings${!r.discrete ? '; drag onto another plot to move it' : ''}`}
                            onClick={() => p.onPenEdit(r.pen.id)}>
                            {r.name}{r.unit ? <span className="pcu-tree__unit"> {r.unit}</span> : null}
                            <span className="pcu-pen__src">{r.source}</span>
                        </button>
                    )}
                    {!p.readOnly && (
                        <button type="button" className="pcu-icon" aria-label={`Remove ${r.name}`} title="Remove from the chart"
                            data-testid="pcu-pen-remove" onClick={() => p.onPenRemove(r.pen.id)}>×</button>
                    )}
                </div>
                {r.error && <div className="pcu-error">{r.error}</div>}
                {!r.error && <div className="pcu-pen__stat">{penStat(r)}</div>}
                {!r.error && r.overrun && <div className="pcu-error">Live values came faster than the chart can take; some were skipped.</div>}
            </li>
        );
    }

    private renderPens() {
        const p = this.props;
        if (p.pens.length === 0) {
            return <div className="pcu-panel__body"><p className="pcu-muted">No pens yet. Add tags from the Tags tab.</p></div>;
        }
        // Grouped as the chart draws them: plot by plot, then the step lanes, then hidden pens.
        const groups = groupPens(p.pens, penGroup);
        const grouped = showGroups(p.plotCount, groups.length);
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
                {groups.map(({ group: g, items }) => {
                    const plot = g.key.startsWith('plot') ? g.order : 0;
                    return (
                        <div key={g.key} className={`pcu-plotgroup${grouped ? ' pcu-plotgroup--framed' : ''}`} data-testid="pcu-plot-group"
                            data-plot={plot} {...drop(plot)}>
                            {grouped && <h4 className="pcu-h pcu-plotgroup__title">{g.title}
                                {g.units && <span className="pcu-plotgroup__units"> · {g.units}</span>}</h4>}
                            <ul className="pcu-pens">
                                {items.map((r) => this.renderPen(r))}
                            </ul>
                        </div>
                    );
                })}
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
            const status = p.starStatus?.[id];
            // (On its way: what was asked, dimmed until the gateway answers. Refused: back as it was, "Not saved".)
            const doing = status ? starAction(starred, canStar, status) : '';
            return (
                <button type="button" className={`pcu-star${starred ? ' pcu-star--on' : ''}${canStar ? '' : ' pcu-star--off'}${starClass(status)}`}
                    data-testid="pcu-chart-star" data-id={id} aria-pressed={canStar ? starred : undefined} aria-busy={status && 'pending' in status ? true : undefined}
                    data-status={status ? ('pending' in status ? 'pending' : 'failed') : undefined}
                    aria-label={`${canStar ? 'Favourite' : starAction(false, false)}${title ? `: ${title}` : ''}${count ? `. ${count}` : ''}${doing ? `. ${doing}` : ''}`}
                    title={[starAction(starred, canStar, status), count].filter(Boolean).join('\n')}
                    onClick={() => p.onStar?.(id, !starred)}>
                    {starIcon(starred)}
                    {!!stars && <span className="pcu-star__count" data-testid="pcu-chart-stars" aria-hidden="true">{stars.toLocaleString('en')}</span>}
                    {starFailure(status)}
                </button>
            );
        };
        // A long title on two lines of the list, cut in the middle so titles that differ at their end stay apart
        // (its whole text in the tooltip). The room: the row less its icon, star and padding, on two lines.
        const nestedPad = 10;
        const titleRoom = this.state.listW ? Math.max(120, (this.state.listW - 16 - 20 - 6 - 46 - nestedPad) * 2 * 0.88) : 0;
        const shownTitle = (t: string) => titleRoom ? cutMiddle(t, titleRoom, this.measureTitle) : t;
        const item = (c: ChartSummary, where?: string) => (
            <li key={c.id} className="pcu-chartrow">
                <button type="button" className={`pcu-chart${c.id === p.currentChartId ? ' pcu-chart--current' : ''}`}
                    data-testid="pcu-chart-item" data-id={c.id} onClick={() => p.onOpenChart(c.id)}
                    title={`${c.title}\n${c.visibility === 'roles' ? `Shared with ${c.roles.join(', ')}` : c.visibility === 'everyone'
                        ? 'Shared with everyone' : 'Private'}${c.mine ? '' : `\nBy ${c.owner}`}${c.folder ? `\nIn ${c.folder}` : ''}`}>
                    <span className="pcu-chart__vis" aria-hidden="true">{VIS_ICON[c.visibility] ?? null}</span>
                    {/* (Who and where on a line of its own: a long title then leaves the owner whole.) */}
                    <span className="pcu-chart__text">
                        <span className="pcu-chart__title" data-testid="pcu-chart-title">{shownTitle(c.title)}</span>
                        {where && <span className="pcu-chart__owner" data-testid="pcu-chart-owner">{where}</span>}
                    </span>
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
                        <span className="pcu-chart__title">{u.title}<span className="pcu-chart__why">{u.why}</span>
                            {/* (When it was deleted and starred: two such rows are told apart, nothing of the chart is.) */}
                            <span className="pcu-chart__why" data-testid="pcu-fav-gone-when">{goneWhen(fav, p.tz, Date.now())}</span></span>
                    </div>
                    {star(fav.id, u.title, true, null)}
                </li>
            );
        };
        // Shared charts are grouped by owner (a person), then by the owner's folder.
        const byOwner = (c: ChartSummary) => c.folder ? `${c.owner} / ${c.folder}` : c.owner;
        const section = (title: string, items: ChartSummary[], shared: boolean, testId: string) => (
            <div className="pcu-section" data-testid={testId}>
                <h4 className="pcu-h">{title}</h4>
                {items.length === 0 ? <p className="pcu-muted">None.</p> : sort === 'stars'
                    // Most starred: one list, each chart with its folder (and owner) under its title.
                    ? <ul className="pcu-charts">{byStars(items).map((c) => item(c, shared ? byOwner(c) : c.folder))}</ul>
                    : groups(items, (c) => shared ? `${c.owner}\u0000${c.folder}` : c.folder).map(([k, cs]) => {
                        const folder = cs[0].folder;
                        return (
                            <div key={k || '-'} className="pcu-folder" data-testid="pcu-chart-group">
                                {shared ? (
                                    <div className="pcu-folder__name pcu-folder__name--owner" data-testid="pcu-chart-owner-head">
                                        {ICONS.person}<span>{cs[0].owner}</span>
                                        {folder && <span className="pcu-folder__sub">/ {folder}</span>}
                                    </div>
                                ) : folder && <div className="pcu-folder__name">{ICONS.folder} {folder}</div>}
                                <ul className={`pcu-charts${shared || folder ? ' pcu-charts--nested' : ''}`}>{cs.map((c) => item(c))}</ul>
                            </div>
                        );
                    })}
            </div>
        );
        const favs = favouriteRows(p.favourites ?? [], sort, matches, !!f);
        const clear = clearable(p.favourites ?? []);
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
                    {p.favouritesProblem ? <p className="pcu-error pcu-small" data-testid="pcu-fav-problem">{p.favouritesProblem}</p>
                        : !canStar ? <p className="pcu-muted pcu-small" data-testid="pcu-fav-signin">Sign in to star charts and keep them here.</p>
                        : favs.length === 0 ? <p className="pcu-muted pcu-small" data-testid="pcu-fav-empty">{f ? 'None match.'
                            : <>Star a chart with <span className="pcu-inline-star">{starIcon(false)}</span> to keep it here.</>}</p>
                            : <ul className="pcu-charts">{favs.map((x) => x.chart ? item(x.chart, x.chart.mine ? undefined : x.chart.owner) : gone(x))}</ul>}
                    {!f && canStar && clear.length > 0 && p.onClearRemoved && (
                        <button type="button" className="pcu-btn pcu-fav-clear" data-testid="pcu-fav-clear"
                            title="Take the stars off the charts that were deleted"
                            onClick={() => p.onClearRemoved!(clear)}>Clear removed ({clear.length})</button>
                    )}
                </div>}
                {p.charts && section('My charts', mine, false, 'pcu-charts-mine')}
                {p.charts && section('Shared with me', shared, true, 'pcu-charts-shared')}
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
            <aside ref={this.aside} className="pcu-panel" style={{ width: p.width }} aria-label="Side panel" hidden={p.hidden}>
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

/**
 * What a search that found nothing says: no tag matches, or, when it stopped before it saw every
 * tag (a folder cut at its limit, its time up, a folder that could not be browsed), none in the
 * part it saw. A path typed outside the tags this chart may show says so too.
 */
export function SearchNone(p: { query: string; complete: boolean; roots: string[] }): JSX.Element {
    return (
        <div className="pcu-muted" data-testid="pcu-search-none">
            {p.complete ? <>No tags match "{p.query}".</>
                : <>No tags match "{p.query}" in the tags searched, but the search stopped before it saw every tag. Open the folders to look further.</>}
            {/^\[|\//.test(p.query) && p.roots.length > 0 && <> This chart shows tags under {p.roots.join(', ')} only.</>}
        </div>
    );
}

export function toHex(c: string): string {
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
    person: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--person"><circle cx="8" cy="5.2" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M2.8 14c.4-3 2.5-4.6 5.2-4.6s4.8 1.6 5.2 4.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>,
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

/** What a pen shows in the range: its points (raw or aggregated), bars, or why there are none. */
export function penStat(r: PenRow): string {
    if (!r.pen.visible) return 'Hidden: click its legend entry or tick it to show it';
    if (r.bars && r.pen.bars) return `${plural(r.bars.count, 'bar')}, ${barQualifier(r.pen.bars)}${r.bars.running ? ` (the last one so far${r.bars.beyond ? `: ${r.bars.beyond}` : ''})` : ''}`;
    if (r.points) {
        return `${plural(r.points, 'point')}${r.aggregated
            ? (r.calculated ? ', calculated from aggregated data: zoom in for raw' : ', aggregated to the chart width')
            : r.reduced ? ', changes reduced to the chart width: zoom in for every change'
                : r.calculated ? ', calculated from raw data' : ', raw'}`;
    }
    return r.heldFrom ? `No samples in this range: ${r.heldFrom}` : 'No data in this range';
}

/** "1 point", "1,348 points". */
export function plural(n: number, word: string): string {
    return `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;
}
