import * as React from 'react';
import { MAX_PLOTS, PenState } from '../chart/state';
import type { TagNodeInfo } from '../chart/penFacts';
import { barQualifier } from '../chart/bars';
import type { NoteRow, PenRow } from '../chart/penRows';

import { formatLong } from '../chart/format';
import { NOTE_COLOR, themedCss } from '../chart/ink';
import { starClass, starFailure, starIcon } from './Star';
import { watchCover } from './pageCover';
import { groupPens, penGroup, showGroups } from '../chart/penGroups';
import { ChartSort, clearable, Favourite, favouriteRows, byStars, goneWhen, SORT_LABEL, starAction, starsText, StarStatus, unavailable } from '../chart/favourites';
import { cutMiddle } from '../chart/names';
import { textMeasurer } from './measure';
import type { ChartSummary } from './SavedCharts';
import { TagTree, TREE_ICONS, treeKey } from './TagTree';
import { TagListing, TagNode, TagTreeLoader } from './TagTreeLoader';

export type { TagNodeInfo };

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
    /** The gateway listed fewer charts than there are. */
    chartsTruncated?: boolean;
    /** Per chart, a star change on its way or refused. */
    starStatus?: Record<string, StarStatus>;
    currentChartId: string | null;
    /**
     * Changes when the chart switches to another configuration (other providers, roots and tags):
     * the tag tree and search start again, and answers asked before are not shown.
     */
    generation?: number;
    /**
     * The chart's hideTagsWithoutHistory prop (null: the configuration's), which the gateway applies:
     * a change starts the tag tree again and searches the query typed again.
     */
    hideTagsWithoutHistory?: boolean | null;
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

interface State {
    /** Counts the changes of the tag tree and search (TagTreeLoader), so the panel draws them. */
    tagTree: number;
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

/**
 * Side panel: tag browser with search (TagTree), the chart's pens, and saved charts with folders.
 * It keeps the tag tree and search while it is open, whichever tab shows.
 */
export class SidePanel extends React.Component<SidePanelProps, State> {
    state: State = { tagTree: 0, chartFilter: '', chartSort: 'name', listW: 0 };
    private tags = new TagTreeLoader({
        browse: (path) => this.props.browse(path),
        search: (query) => this.props.search(query),
        changed: () => { if (this.mounted) this.setState((s) => ({ tagTree: s.tagTree + 1 })); }
    });
    private measureTitle = textMeasurer('13px "Noto Sans", "Segoe UI", system-ui, sans-serif');

    private readWidth() {
        const w = this.aside.current?.clientWidth ?? 0;
        if (w && Math.abs(w - this.state.listW) > 2) this.setState({ listW: w });
    }
    private mounted = false;
    private aside = React.createRef<HTMLElement>();
    private unwatch: () => void = () => undefined;

    componentDidMount(): void {
        this.mounted = true;
        this.tags.start();
        // (Its lists scroll their last rows above anything the page floats over the panel's bottom.)
        this.unwatch = watchCover(() => this.aside.current, () => this.aside.current);
        this.readWidth();
    }

    componentDidUpdate(prev: SidePanelProps): void {
        this.readWidth();
        // (Another configuration: the tag tree and search start again. The chart's own choice of listing
        // tags without history: the tree starts again, and the query typed is searched again.)
        if (prev.generation !== this.props.generation) this.tags.restart();
        else if (prev.hideTagsWithoutHistory !== this.props.hideTagsWithoutHistory) this.tags.restart(true);
    }

    componentWillUnmount(): void {
        this.unwatch();
        this.mounted = false;
        this.tags.close();
    }

    private renderTags() {
        const p = this.props;
        const q = this.tags.state.query.trim().toLowerCase();
        const bound = p.bound.filter((b) => !q || b.name.toLowerCase().includes(q));
        return (
            <div className="pcu-panel__body">
                <TagTree tree={this.tags} readOnly={p.readOnly} onPaths={p.onPaths} onToggleTag={p.onToggleTag} onRevealTag={p.onRevealTag} />
                {bound.length > 0 && (
                    <div className="pcu-section">
                        <h4 className="pcu-h">Bound pens</h4>
                        <ul className="pcu-tree pcu-tree-results" role="tree" aria-label="Bound pens">
                            {bound.map((b, bi) => {
                                const on = p.onBound.has(b.id);
                                return (
                                    <li key={b.id} role="none">
                                        <div role="treeitem" tabIndex={bi === 0 ? 0 : -1} aria-selected={on} aria-pressed={on}
                                            className={`pcu-tree__row pcu-tree__tag${on ? ' pcu-tree__tag--on' : ''}`}
                                            aria-disabled={p.readOnly || undefined} data-testid="pcu-bound" data-id={b.id}
                                            style={{ paddingLeft: 6 }}
                                            title={`${plural(b.points, 'point')}${b.skipped ? `, ${plural(b.skipped, 'row')} without a readable time` : ''}\nFrom a binding on this view`}
                                            onClick={() => { if (on) p.onRevealBound?.(b.id); else if (!p.readOnly) p.onToggleBound(b.id); }}
                                            onKeyDown={(e) => treeKey(e, () => { if (!p.readOnly) p.onToggleBound(b.id); })}>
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
                            style={{ background: stateStripes(r.states.map((st) => themedCss(st.color))) }}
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
                {!r.error && r.overrun && <div className="pcu-error">Live values came faster than the chart can take: some were skipped, and no history read since shows that all of them were stored.</div>}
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
                        {p.plotCount >= MAX_PLOTS ? `At most ${MAX_PLOTS} plots: drop a pen on one of them` : 'Drop a pen here for a new plot below'}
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
                            <span className="pcu-notes__dot" style={{ background: themedCss(n.color ?? NOTE_COLOR) }} aria-hidden="true" />
                            <button type="button" className="pcu-notes__body" disabled={!n.historian || !p.canNote || n.readOnly || !!n.fixed}
                                title={n.readOnly ? 'From the view (a binding): change it at its source' : n.fixed ? n.fixed
                                    : n.historian ? (p.canNote ? 'Click to change or delete' : 'From the historian: you may not change notes here') : 'Kept with this chart'}
                                onClick={() => p.onNoteOpen(n.id)}>
                                <span className="pcu-notes__time">{formatLong(n.t, p.tz)}{n.t2 ? ` to ${formatLong(n.t2, p.tz)}` : ''}</span>
                                <span className="pcu-notes__text">{n.text}</span>
                                <span className="pcu-notes__pen">{n.pen || 'This chart'}</span>
                                {/* (The reason in words, not a tooltip a finger cannot open.) */}
                                {(n.readOnly || n.fixed || (n.historian && !p.canNote)) && <span className="pcu-notes__why" data-testid="pcu-note-why">
                                    {n.readOnly ? 'Change it where the binding reads it' : n.fixed ? n.fixed
                                        : p.signedIn ? 'From the historian: your role may not change it here' : 'From the historian: sign in to change notes'}</span>}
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
                    title={`${c.title}\n${c.visibility === 'roles' ? (c.roles?.length ? `Shared with ${c.roles.join(', ')}` : 'Shared with roles') : c.visibility === 'everyone'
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
                {p.charts && p.chartsTruncated && <ChartsNotAll />}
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

/**
 * What the Charts tab says when the gateway listed fewer charts than there are: the filter looks
 * in the charts listed only, so how to reach another.
 */
export function ChartsNotAll(): JSX.Element {
    return (
        <p className="pcu-muted pcu-small" data-testid="pcu-charts-truncated" role="status">
            Not every chart is listed: there are more than the list holds. The filter looks in the charts listed only.
            Open another chart by its link, and star it to keep it under Favourites.
        </p>
    );
}

/** A colour as #rrggbb for the colour input. */
export /** A swatch's background with the first four state colours side by side. */
function stateStripes(colors: string[]): string {
    const cs = colors.slice(0, 4);
    const step = 100 / cs.length;
    return `linear-gradient(to right, ${cs.map((c, k) => `${c} ${k * step}% ${(k + 1) * step}%`).join(', ')})`;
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
    folder: TREE_ICONS.folder,
    bound: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><path d="M6.5 9.5l3-3M5 7.5L3.6 8.9a2.3 2.3 0 003.3 3.3L8.3 11M11 8.5l1.4-1.4a2.3 2.3 0 00-3.3-3.3L7.7 5.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>,
    person: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--person"><circle cx="8" cy="5.2" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M2.8 14c.4-3 2.5-4.6 5.2-4.6s4.8 1.6 5.2 4.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
};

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
