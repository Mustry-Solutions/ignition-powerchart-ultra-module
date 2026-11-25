import * as React from 'react';
import { AxisSide, LineMode, Note, PenState } from '../chart/state';
import { formatLong } from '../chart/format';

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
}

export interface PenRow {
    pen: PenState;
    name: string;
    unit: string;
    format: string;
    source: string;
    discrete: boolean;
    error?: string;
    points: number;
    aggregated: boolean;
    /** A discrete lane with its changes reduced to the chart width. */
    reduced?: boolean;
    /** Live values were skipped because they came too fast. */
    overrun?: boolean;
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
    notes: Note[];
    tz: string;
    charts: ChartSummary[] | null;
    chartsError: string | null;
    currentChartId: string | null;
    browse(path: string | null): Promise<TagNode[]>;
    search(query: string): Promise<{ items: TagNode[]; complete: boolean }>;
    onTab(tab: Tab): void;
    onToggleTag(node: TagNode): void;
    onToggleBound(id: string): void;
    onAddCalc(): void;
    onEditCalc(id: string): void;
    onPenChange(id: string, patch: Partial<PenState>): void;
    onPenRemove(id: string): void;
    onPenMove(id: string, dir: -1 | 1): void;
    onNoteRemove(id: string): void;
    onOpenChart(id: string): void;
    onRefreshCharts(): void;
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
    editing: string | null;
}

const VIS_ICON: Record<string, string> = { private: '🔒', everyone: '👥', roles: '👤' };

/** Side panel: tag browser with search, the chart's pens, and saved charts with folders. */
export class SidePanel extends React.Component<SidePanelProps, State> {
    state: State = {
        folders: {}, roots: null, rootsError: null, query: '', results: null, searching: false, searchError: null,
        chartFilter: '', editing: null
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

    private renderTag(node: TagNode, depth: number, showPath = false) {
        const on = this.props.onPaths.has(node.path.toLowerCase());
        const info = node.info;
        const label = info?.friendlyName || node.name;
        return (
            <li key={node.path}>
                <button type="button" className={`pcu-tree__tag${on ? ' pcu-tree__tag--on' : ''}`}
                    style={{ paddingLeft: 8 + depth * 14 }} disabled={this.props.readOnly}
                    title={`${node.path}${info?.description ? `\n${info.description}` : ''}${info && !info.history
                        ? '\nNot historised: live values only' : ''}\n${on ? 'On the chart: click to remove' : 'Click to add to the chart'}`}
                    data-testid="pcu-tag" data-path={node.path} aria-pressed={on}
                    onClick={() => this.props.onToggleTag(node)}>
                    <span className="pcu-tree__mark" aria-hidden="true">{on ? '✓' : '+'}</span>
                    <span className="pcu-tree__name">
                        {label}
                        {label !== node.name && <span className="pcu-tree__sub"> {node.name}</span>}
                        {showPath && <span className="pcu-tree__path">{node.path}</span>}
                    </span>
                    {info?.unit && <span className="pcu-tree__unit">{info.unit}</span>}
                    {info && !info.history && <span className="pcu-tree__flag" title="Not historised">live</span>}
                    {on && <span className="pcu-sr">on the chart</span>}
                </button>
            </li>
        );
    }

    private renderNodes(nodes: TagNode[], depth: number): React.ReactNode {
        return (
            <ul className="pcu-tree" role="group">
                {nodes.map((n) => {
                    if (!n.folder) return this.renderTag(n, depth);
                    const f = this.state.folders[n.path];
                    return (
                        <li key={n.path}>
                            <button type="button" className="pcu-tree__folder" style={{ paddingLeft: 8 + depth * 14 }}
                                aria-expanded={!!f?.open} data-testid="pcu-folder" data-path={n.path}
                                onClick={() => this.toggleFolder(n.path)}>
                                <span className="pcu-tree__caret" aria-hidden="true">{f?.open ? '▾' : '▸'}</span>
                                {n.name}
                            </button>
                            {f?.open && f.loading && <div className="pcu-muted" style={{ paddingLeft: 22 + depth * 14 }}>Loading…</div>}
                            {f?.open && f.error && <div className="pcu-error" style={{ paddingLeft: 22 + depth * 14 }}>{f.error}</div>}
                            {f?.open && f.children && (f.children.length
                                ? this.renderNodes(f.children, depth + 1)
                                : <div className="pcu-muted" style={{ paddingLeft: 22 + depth * 14 }}>Empty</div>)}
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
                <input type="search" className="pcu-input pcu-search" placeholder="Search tags" value={s.query}
                    aria-label="Search tags" data-testid="pcu-search" onChange={(e) => this.onQuery(e.target.value)} />
                {s.results ? (
                    <div>
                        {s.searching && <div className="pcu-muted">Searching…</div>}
                        {s.results.items.length === 0 && !s.searching && <div className="pcu-muted">No tags match "{s.query}".</div>}
                        <ul className="pcu-tree">{s.results.items.map((n) => this.renderTag(n, 0, true))}</ul>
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
                {p.bound.length > 0 && (
                    <div className="pcu-section">
                        <h4 className="pcu-h">Bound pens</h4>
                        <ul className="pcu-tree">
                            {p.bound.map((b) => {
                                const on = p.onBound.has(b.id);
                                return (
                                    <li key={b.id}>
                                        <button type="button" className={`pcu-tree__tag${on ? ' pcu-tree__tag--on' : ''}`}
                                            disabled={p.readOnly} aria-pressed={on} data-testid="pcu-bound" data-id={b.id}
                                            title={`${b.points} point(s)${b.skipped ? `, ${b.skipped} row(s) without a readable time` : ''}`}
                                            onClick={() => p.onToggleBound(b.id)}>
                                            <span className="pcu-tree__mark" aria-hidden="true">{on ? '✓' : '+'}</span>
                                            <span className="pcu-tree__name">{b.name}</span>
                                            {b.unit && <span className="pcu-tree__unit">{b.unit}</span>}
                                        </button>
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

    private renderPens() {
        const p = this.props;
        if (p.pens.length === 0) {
            return <div className="pcu-panel__body"><p className="pcu-muted">No pens yet. Add tags from the Tags tab.</p></div>;
        }
        return (
            <div className="pcu-panel__body">
                <ul className="pcu-pens">
                    {p.pens.map((r, i) => {
                        const open = this.state.editing === r.pen.id;
                        return (
                            <li key={r.pen.id} className="pcu-pen" data-testid="pcu-pen" data-id={r.pen.id}>
                                <div className="pcu-pen__row">
                                    <input type="checkbox" checked={r.pen.visible} aria-label={`Show ${r.name}`}
                                        onChange={(e) => p.onPenChange(r.pen.id, { visible: e.target.checked })} />
                                    <input type="color" className="pcu-pen__color" value={toHex(r.pen.color)} aria-label={`Colour of ${r.name}`}
                                        disabled={p.readOnly} onChange={(e) => p.onPenChange(r.pen.id, { color: e.target.value })} />
                                    <button type="button" className="pcu-pen__name" title={r.source} aria-expanded={open}
                                        onClick={() => this.setState({ editing: open ? null : r.pen.id })}>
                                        {r.name}{r.unit ? <span className="pcu-tree__unit"> {r.unit}</span> : null}
                                        <span className="pcu-pen__src">{r.source}</span>
                                    </button>
                                    {!p.readOnly && (
                                        <button type="button" className="pcu-icon" aria-label={`Remove ${r.name}`} title="Remove from the chart"
                                            data-testid="pcu-pen-remove" onClick={() => p.onPenRemove(r.pen.id)}>×</button>
                                    )}
                                </div>
                                {r.error && <div className="pcu-error">{r.error}</div>}
                                {!r.error && <div className="pcu-pen__stat">{r.points ? `${r.points.toLocaleString('en')} point(s)${r.aggregated
                                    ? ', aggregated to the chart width' : r.reduced ? ', changes reduced to the chart width: zoom in for every change'
                                        : ', raw'}` : 'No data in this range'}</div>}
                                {!r.error && r.overrun && <div className="pcu-error">Live values came faster than the chart can take; some were skipped.</div>}
                                {open && !p.readOnly && (
                                    <div className="pcu-pen__edit">
                                        <label>Name <input className="pcu-input" value={r.pen.name ?? ''} placeholder={r.name}
                                            onChange={(e) => p.onPenChange(r.pen.id, { name: e.target.value || undefined })} /></label>
                                        <label>Unit <input className="pcu-input" value={r.pen.unit ?? ''} placeholder={r.unit}
                                            onChange={(e) => p.onPenChange(r.pen.id, { unit: e.target.value || undefined })} /></label>
                                        <label>Format <input className="pcu-input" value={r.pen.format ?? ''} placeholder={r.format || '#,##0.##'}
                                            onChange={(e) => p.onPenChange(r.pen.id, { format: e.target.value || undefined })} /></label>
                                        <label>Axis <select className="pcu-input" value={r.pen.axis}
                                            onChange={(e) => p.onPenChange(r.pen.id, { axis: e.target.value as AxisSide })}>
                                            <option value="auto">Automatic</option><option value="left">Left</option><option value="right">Right</option>
                                        </select></label>
                                        <label>Line <select className="pcu-input" value={r.pen.line}
                                            onChange={(e) => p.onPenChange(r.pen.id, { line: e.target.value as LineMode })}>
                                            <option value="linear">Straight between points</option><option value="step">Steps (hold value)</option>
                                        </select></label>
                                        <label className="pcu-check"><input type="checkbox" checked={r.discrete}
                                            onChange={(e) => p.onPenChange(r.pen.id, { discrete: e.target.checked })} /> Step lane (states)</label>
                                        <div className="pcu-row">
                                            <button type="button" className="pcu-btn" disabled={i === 0} onClick={() => p.onPenMove(r.pen.id, -1)}>Up</button>
                                            <button type="button" className="pcu-btn" disabled={i === p.pens.length - 1} onClick={() => p.onPenMove(r.pen.id, 1)}>Down</button>
                                            {r.pen.kind === 'calc' && <button type="button" className="pcu-btn" onClick={() => p.onEditCalc(r.pen.id)}>Expression…</button>}
                                        </div>
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
                {p.notes.length > 0 && (
                    <div className="pcu-section">
                        <h4 className="pcu-h">Notes</h4>
                        <ul className="pcu-notes">
                            {p.notes.map((n) => (
                                <li key={n.id}>
                                    <span className="pcu-notes__time">{formatLong(n.t, p.tz)}</span>
                                    <span className="pcu-notes__text">{n.text}</span>
                                    {!p.readOnly && <button type="button" className="pcu-icon" aria-label="Remove note" onClick={() => p.onNoteRemove(n.id)}>×</button>}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>
        );
    }

    private renderCharts() {
        const p = this.props;
        const f = this.state.chartFilter.toLowerCase();
        const list = (p.charts ?? []).filter((c) => !f || `${c.title} ${c.folder} ${c.owner}`.toLowerCase().includes(f));
        const mine = list.filter((c) => c.mine);
        const shared = list.filter((c) => !c.mine);
        const groups = (items: ChartSummary[], key: (c: ChartSummary) => string) => {
            const m = new Map<string, ChartSummary[]>();
            items.forEach((c) => {
                const k = key(c);
                if (!m.has(k)) m.set(k, []);
                m.get(k)!.push(c);
            });
            return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
        };
        const item = (c: ChartSummary) => (
            <li key={c.id}>
                <button type="button" className={`pcu-chart${c.id === p.currentChartId ? ' pcu-chart--current' : ''}`}
                    data-testid="pcu-chart-item" data-id={c.id} onClick={() => p.onOpenChart(c.id)}
                    title={`${c.title}\n${c.visibility === 'roles' ? `Shared with ${c.roles.join(', ')}` : c.visibility === 'everyone'
                        ? 'Shared with everyone' : 'Private'}${c.mine ? '' : `\nBy ${c.owner}`}`}>
                    <span aria-hidden="true">{VIS_ICON[c.visibility] ?? ''}</span>
                    <span className="pcu-chart__title">{c.title}</span>
                    {!c.mine && <span className="pcu-chart__owner">{c.owner}</span>}
                </button>
            </li>
        );
        const section = (title: string, items: ChartSummary[], key: (c: ChartSummary) => string) => (
            <div className="pcu-section">
                <h4 className="pcu-h">{title}</h4>
                {items.length === 0 ? <p className="pcu-muted">None.</p> : groups(items, key).map(([folder, cs]) => (
                    <div key={folder || '-'} className="pcu-folder">
                        {folder && <div className="pcu-folder__name">📁 {folder}</div>}
                        <ul className={`pcu-charts${folder ? ' pcu-charts--nested' : ''}`}>{cs.map(item)}</ul>
                    </div>
                ))}
            </div>
        );
        return (
            <div className="pcu-panel__body">
                <div className="pcu-row">
                    <input type="search" className="pcu-input pcu-search" placeholder="Filter charts" value={this.state.chartFilter}
                        aria-label="Filter saved charts" onChange={(e) => this.setState({ chartFilter: e.target.value })} />
                    <button type="button" className="pcu-btn" onClick={p.onRefreshCharts} title="Refresh the list">↻</button>
                </div>
                {p.chartsError && <div className="pcu-error">{p.chartsError}</div>}
                {!p.charts && !p.chartsError && <div className="pcu-muted">Loading charts…</div>}
                {p.charts && section('My charts', mine, (c) => c.folder)}
                {p.charts && section('Shared with me', shared, (c) => c.folder ? `${c.owner} / ${c.folder}` : c.owner)}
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
export function toHex(c: string): string {
    if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c.slice(1).split('').map((x) => x + x).join('').toLowerCase();
    return '#2a78d6';
}
