import * as React from 'react';
import { Translation } from './translation';
import { BrushGroup, BrushRow, STAT_COLUMNS, StatKey } from '../chart/brushStats';

/** What both views of the range brushes do. */
export interface BrushActions {
    onRemove(index: number): void;
    onClear(): void;
    /** Zooms the chart to a brush (with a margin), to read it raw or to read the data it lacks. */
    onShow(index: number): void;
}

const OUTSIDE = 'Outside the data the chart holds now: show it to work it out.';
const HIDDEN = 'Not in this view: it lies outside the periods shown.';

/** A brush only part of which the data held reaches over: its numbers are of that part. */
const PART = 'Of {0} only, the part the chart holds now: zoom to the brush for all of it.';

/** Why a row's numbers need a second look: missing time, uncertain values. */
function Flags({ row }: { row: BrushRow }) {
    if (!row.flags.length) return null;
    return <span className="pcu-brushes__flags" data-testid="pcu-brush-flags">{row.flags.join(', ')}</span>;
}

/** "≈" beside a pen whose numbers come from aggregated data; the note under the group says how. */
function Approx({ row }: { row: BrushRow }) {
    const t = React.useContext(Translation);
    return row.aggregated ? <span className="pcu-brushes__approx" title={t('From aggregated data: zoom in for raw values')}><span aria-hidden="true">≈</span><span className="pcu-sr">, {t('from aggregated data')}</span></span> : null;
}

/** The columns shown, in the table's order. */
const columnsOf = (keys: StatKey[]) => STAT_COLUMNS.filter((c) => keys.includes(c.key));

/** A cell, with why it is empty where the row has numbers. */
function Cell({ row, k }: { row: BrushRow; k: StatKey }) {
    const tip = row.tips?.[k];
    return <td data-stat={k} title={tip}>{row.cells[k] || (tip ? <span className="pcu-brushes__none"><span aria-hidden="true">·</span>
        <span className="pcu-sr">{tip}</span></span> : '')}</td>;
}

interface TableProps extends BrushActions {
    groups: BrushGroup[];
    /** The statistics shown, in the table's order. */
    columns: StatKey[];
    /** The user picked other columns (empty: back to the view's). */
    onColumns(keys: StatKey[]): void;
    /** The height the user dragged it to (null: as high as its rows, at most maxHeight). */
    height: number | null;
    /** Its most height unless dragged: the rest scrolls, the chart above keeps its room. */
    maxHeight: number;
    /** How high it may be dragged, and how low. */
    minHeight: number;
    maxDrag: number;
    /**
     * Dragged to a height. done: the drag ended, keep it (null: back to as high as its rows); not
     * done: the height while it moves (null: the drag was cancelled, nothing kept).
     */
    onHeight(height: number | null, done: boolean): void;
}

interface TableState {
    /** The Columns menu, open: where it is (from the section's left, opening up or down) and its most height. */
    menu: { left: number; up: boolean; max: number } | null;
}

/** A drag of the border shorter than this is a click: nothing changes. */
const DRAG_PX = 3;

/** Steps of the border from the keyboard, px. */
const KEY_STEP = 24;

/**
 * The range brushes' statistics under the chart: a group per brush (its number, span and length,
 * with Zoom to and ×), a row per visible pen in the legend's words with its unit, a row under it
 * per comparison, and a note under the group when numbers come from aggregated data. One header
 * of columns for all, kept in view while the groups scroll.
 */
export class BrushTable extends React.Component<TableProps, TableState> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;
    state: TableState = { menu: null };
    private root = React.createRef<HTMLElement>();
    private menuButton = React.createRef<HTMLButtonElement>();
    private menuList = React.createRef<HTMLDivElement>();
    private border = React.createRef<HTMLDivElement>();
    private drag: { y: number; h: number; id: number; to: number | null } | null = null;
    private frame = 0;

    componentDidMount(): void {
        document.addEventListener('pointerdown', this.outside, true);
        this.measured();
    }

    componentDidUpdate(): void {
        this.measured();
    }

    componentWillUnmount(): void {
        document.removeEventListener('pointerdown', this.outside, true);
        cancelAnimationFrame(this.frame);
        // (Gone while its border was dragged, say the last brush was cleared on another chart: no height held.)
        if (this.drag) this.props.onHeight(null, false);
    }

    /** The border says the height the table has, its own or the one dragged to. */
    private measured() {
        const h = this.root.current?.getBoundingClientRect().height;
        if (h !== undefined && this.border.current) this.border.current.setAttribute('aria-valuenow', String(Math.round(h)));
    }

    // ----- the Columns menu -----

    private outside = (e: PointerEvent) => {
        if (!this.state.menu) return;
        const t = e.target as Node;
        if (this.menuList.current?.contains(t) || this.menuButton.current?.contains(t)) return;
        this.setState({ menu: null });
    };

    private onMenuKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            this.setState({ menu: null });
            this.menuButton.current?.focus();
            return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const items = Array.from(this.menuList.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        items[next].focus();
    };

    /** The focus left the menu (Tab, a click elsewhere): it closes. */
    private onMenuBlur = (e: React.FocusEvent<HTMLDivElement>) => {
        const to = e.relatedTarget as Node | null;
        if (to && (this.menuList.current?.contains(to) || this.menuButton.current?.contains(to))) return;
        if (to) this.setState({ menu: null });
    };

    /**
     * Opens the menu under its button's left edge, upward over the chart when there is more room
     * there than below (within the component, which clips what reaches past it), as high as that room.
     */
    private toggleMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
        if (this.state.menu) {
            this.setState({ menu: null });
            return;
        }
        const byKeyboard = e.detail === 0;
        const section = this.root.current;
        const button = this.menuButton.current;
        if (!section || !button) return;
        const box = section.getBoundingClientRect();
        const b = button.getBoundingClientRect();
        const outer = (section.closest('.pcu') ?? document.documentElement).getBoundingClientRect();
        const above = box.top - outer.top - 8;
        const below = outer.bottom - b.bottom - 8;
        const up = above >= below;
        this.setState({ menu: { left: Math.max(0, b.left - box.left), up, max: Math.max(120, Math.round(up ? above : below)) } }, () => {
            if (byKeyboard) this.menuList.current?.querySelector<HTMLButtonElement>('button')?.focus();
        });
    };

    private toggleColumn(key: StatKey) {
        const on = this.props.columns.includes(key);
        // (One column at least: a table of names alone says nothing.)
        if (on && this.props.columns.length === 1) return;
        this.props.onColumns(on ? this.props.columns.filter((k) => k !== key) : STAT_COLUMNS.map((c) => c.key)
            .filter((k) => k === key || this.props.columns.includes(k)));
    }

    // ----- the border between the chart and the table -----

    private clamp(h: number) {
        return Math.round(Math.max(this.props.minHeight, Math.min(this.props.maxDrag, h)));
    }

    private onBorderDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || !this.root.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        this.drag = { y: e.clientY, h: this.root.current.getBoundingClientRect().height, id: e.pointerId, to: null };
    };

    private onBorderMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const d = this.drag;
        if (!d || d.id !== e.pointerId) return;
        if (d.to === null && Math.abs(e.clientY - d.y) < DRAG_PX) return;
        d.to = this.clamp(d.h + d.y - e.clientY);
        // (One height a frame: every move would draw the whole chart again.)
        if (!this.frame) {
            this.frame = requestAnimationFrame(() => {
                this.frame = 0;
                if (this.drag?.to != null) this.props.onHeight(this.drag.to, false);
            });
        }
    };

    private onBorderUp = (e: React.PointerEvent<HTMLDivElement>) => {
        const d = this.drag;
        if (!d || d.id !== e.pointerId) return;
        this.drag = null;
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        // (Cancelled, the capture lost, or a click that did not move: nothing kept.)
        if (e.type !== 'pointerup' || d.to === null) {
            this.props.onHeight(null, false);
            return;
        }
        this.props.onHeight(this.clamp(d.h + d.y - e.clientY), true);
    };

    private onBorderKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Enter' || e.key === 'Delete' || e.key === 'Backspace') {
            // (The table's own height again, as a double click gives it.)
            e.preventDefault();
            this.props.onHeight(null, true);
            return;
        }
        const now = this.root.current?.getBoundingClientRect().height ?? this.props.maxHeight;
        const to = e.key === 'ArrowUp' ? now + KEY_STEP : e.key === 'ArrowDown' ? now - KEY_STEP
            : e.key === 'Home' ? this.props.maxDrag : e.key === 'End' ? this.props.minHeight : undefined;
        if (to === undefined) return;
        e.preventDefault();
        this.props.onHeight(this.clamp(to), true);
    };

    render() {
        const t = this.context;
        const { groups, maxHeight, height } = this.props;
        const columns = columnsOf(this.props.columns);
        return (
            <section ref={this.root} className="pcu-brushes" data-testid="pcu-brush-table" aria-label={t('Range brush statistics')}
                style={height !== null ? { height } : { maxHeight }}>
                {/* (The border with the chart: drag it, or the arrow keys, for another height; a double click or Enter gives the table its own again.) */}
                <div ref={this.border} className="pcu-brushes__border" role="separator" aria-orientation="horizontal" tabIndex={0}
                    aria-label={t('Height of the range statistics: arrow keys to change it, Enter for the table\'s own')}
                    aria-valuemin={this.props.minHeight} aria-valuemax={this.props.maxDrag} data-testid="pcu-brush-resize"
                    title={t('Drag for another height; double click for the table\'s own')}
                    onPointerDown={this.onBorderDown} onPointerMove={this.onBorderMove} onPointerUp={this.onBorderUp}
                    onPointerCancel={this.onBorderUp} onLostPointerCapture={this.onBorderUp} onKeyDown={this.onBorderKey}
                    onDoubleClick={() => this.props.onHeight(null, true)} />
                {this.state.menu && (
                    <div ref={this.menuList} className="pcu-menu__list pcu-brushes__menu" role="menu" aria-label={t('Columns')} data-testid="pcu-brush-columns-menu"
                        style={this.state.menu.up ? { left: this.state.menu.left, bottom: '100%', top: 'auto', maxHeight: this.state.menu.max }
                            : { left: this.state.menu.left, top: 30, bottom: 'auto', maxHeight: this.state.menu.max }}
                        onKeyDown={this.onMenuKey} onBlur={this.onMenuBlur}>
                        <div className="pcu-menu__head">{t('Columns')}</div>
                        {STAT_COLUMNS.map((c) => {
                            const on = this.props.columns.includes(c.key);
                            return (
                                <button key={c.key} type="button" role="menuitemcheckbox" aria-checked={on} data-testid="pcu-brush-column" data-stat={c.key}
                                    disabled={on && this.props.columns.length === 1} title={t(c.tip)} onClick={() => this.toggleColumn(c.key)}>
                                    <span className="pcu-menu__check" aria-hidden="true">{on ? '✓' : ''}</span>{t(c.name)}
                                    {c.label !== c.name && <span className="pcu-brushes__abbr">{t(c.label)}</span>}
                                </button>
                            );
                        })}
                        <div className="pcu-menu__sep" role="separator" />
                        <button type="button" role="menuitem" data-testid="pcu-brush-columns-reset" onClick={() => this.props.onColumns([])}>
                            <span className="pcu-menu__check" aria-hidden="true" />{t('The view\'s columns')}</button>
                    </div>
                )}
                <div className="pcu-brushes__scroll">
                    <table className="pcu-brushes__table">
                        <thead>
                            <tr>
                                <th scope="col" className="pcu-brushes__pen">
                                    <span className="pcu-brushes__title">{t('Range statistics')}</span>
                                    <button type="button" ref={this.menuButton} className="pcu-brushes__clear" data-testid="pcu-brush-columns"
                                        aria-haspopup="menu" aria-expanded={!!this.state.menu} title={t('Which statistics the table shows')}
                                        onClick={this.toggleMenu} onKeyDown={(e) => {
                                            if (!this.state.menu) return;
                                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') this.onMenuKey(e as unknown as React.KeyboardEvent<HTMLDivElement>);
                                            else if (e.key === 'Escape') { e.stopPropagation(); this.setState({ menu: null }); }
                                        }}>{t('Columns')}<span aria-hidden="true" className="pcu-caret">▾</span></button>
                                    <button type="button" className="pcu-brushes__clear" data-testid="pcu-brush-clear"
                                        title={t('Remove every range brush')} onClick={this.props.onClear}>{t('Clear all')}</button>
                                </th>
                                {columns.map((c) => <th key={c.key} scope="col" title={t(c.tip)} data-stat={c.key}>{t(c.label)}</th>)}
                            </tr>
                        </thead>
                        {groups.map((g) => (
                            <tbody key={`${g.brush.start}-${g.brush.end}`} data-testid="pcu-brush-group" data-index={g.index + 1}>
                                <tr className="pcu-brushes__group">
                                    <th colSpan={columns.length + 1} scope="rowgroup">
                                        <span className="pcu-brushes__head">
                                            <span className="pcu-brush__num"><span className="pcu-sr">{t('Range brush')} </span>{g.index + 1}</span>
                                            <span className="pcu-brushes__span" data-testid="pcu-brush-span">{g.words}</span>
                                            <span className="pcu-brushes__length">{g.length}</span>
                                            {!g.hidden && <button type="button" className="pcu-brushes__act" data-testid="pcu-brush-show"
                                                aria-label={t('Zoom to range brush {0}', g.index + 1)}
                                                title={t('Zoom the chart to this brush')} onClick={() => this.props.onShow(g.index)}>{t('Zoom to')}</button>}
                                            <button type="button" className="pcu-brushes__act pcu-brushes__x" data-testid="pcu-brush-close"
                                                aria-label={t('Remove range brush {0}', g.index + 1)} title={t('Remove this brush')}
                                                onClick={() => this.props.onRemove(g.index)}>×</button>
                                        </span>
                                    </th>
                                </tr>
                                {g.hidden ? (
                                    <tr><td colSpan={columns.length + 1} className="pcu-brushes__message" data-testid="pcu-brush-hidden">{t(HIDDEN)}</td></tr>
                                ) : g.outside ? (
                                    <tr><td colSpan={columns.length + 1} className="pcu-brushes__message" data-testid="pcu-brush-outside">
                                        {t(OUTSIDE)} <button type="button" className="pcu-brushes__link" aria-label={t('Show range brush {0}', g.index + 1)}
                                            onClick={() => this.props.onShow(g.index)}>{t('Show it')}</button>
                                    </td></tr>
                                ) : g.part && (
                                    <tr><td colSpan={columns.length + 1} className="pcu-brushes__message" data-testid="pcu-brush-partial">
                                        {t(PART, g.part)}</td></tr>
                                )}
                                {!g.outside && g.rows.map((r) => (
                                    <tr key={r.id} className={r.compare ? 'pcu-brushes__row pcu-brushes__row--compare' : 'pcu-brushes__row'}
                                        data-testid="pcu-brush-row" data-pen={r.id}>
                                        <th scope="row" className="pcu-brushes__pen" title={[r.name, r.unit].filter(Boolean).join(', ')}>
                                            <span className="pcu-brushes__name">
                                                <i className="pcu-brushes__swatch" style={{ background: r.color }} aria-hidden="true" />
                                                <span className="pcu-brushes__label">{r.name}</span>
                                                {r.unit && <span className="pcu-brushes__unit">{r.unit}</span>}
                                                <Approx row={r} />
                                            </span>
                                            <Flags row={r} />
                                        </th>
                                        {r.message
                                            ? <td colSpan={columns.length} className="pcu-brushes__message">{r.message}</td>
                                            : columns.map((c) => <Cell key={c.key} row={r} k={c.key} />)}
                                    </tr>
                                ))}
                                {!g.outside && g.aggregated && (
                                    <tr className="pcu-brushes__note"><td colSpan={columns.length + 1} data-testid="pcu-brush-aggregated">
                                        ≈ {g.aggregated[0].toUpperCase()}{g.aggregated.slice(1)}: {t('zoom in for raw values.')}</td></tr>
                                )}
                            </tbody>
                        ))}
                    </table>
                </div>
            </section>
        );
    }
}

interface ReadoutProps extends BrushActions {
    groups: BrushGroup[];
    /** The statistics shown, in the table's order. */
    columns: StatKey[];
    /** The brush shown (an index into groups). */
    index: number;
    height: number;
    onStep(direction: -1 | 1): void;
}

/**
 * A phone's view of the range brushes, in the legend's place as a pinned trace's readout is: one
 * brush at a time with ‹ and › between them, a row per pen with its statistics three to a line,
 * and Zoom to and Remove all at its foot.
 */
export class BrushReadout extends React.Component<ReadoutProps> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;
    render() {
        const t = this.context;
        const { groups, height } = this.props;
        const g = groups[Math.max(0, Math.min(groups.length - 1, this.props.index))];
        if (!g) return null;
        const count = groups.length;
        return (
            <div className="pcu-readout pcu-brushout" data-testid="pcu-brush-readout" style={{ height }}>
                <div className="pcu-readout__head">
                    <span className="pcu-brush__num">{g.index + 1}</span>
                    <span className="pcu-brushout__time" data-testid="pcu-brush-span" title={`${g.words}, ${g.length}`}>{g.words}</span>
                    <span className="pcu-readout__nav">
                        {count > 1 && <button type="button" aria-label={t('Previous range brush')} data-testid="pcu-brush-prev" onClick={() => this.props.onStep(-1)}>‹</button>}
                        {count > 1 && <span className="pcu-readout__count">{t('{0} of {1}', g.index + 1, count)}</span>}
                        {count > 1 && <button type="button" aria-label={t('Next range brush')} data-testid="pcu-brush-next" onClick={() => this.props.onStep(1)}>›</button>}
                        <button type="button" aria-label={t('Remove range brush {0}', g.index + 1)} data-testid="pcu-brush-close" onClick={() => this.props.onRemove(g.index)}>×</button>
                    </span>
                </div>
                <div className="pcu-readout__rows">
                    {g.outside && <div className="pcu-brushout__message" data-testid={g.hidden ? 'pcu-brush-hidden' : 'pcu-brush-outside'}>{t(g.hidden ? HIDDEN : OUTSIDE)}</div>}
                    {g.part && <div className="pcu-brushout__message" data-testid="pcu-brush-partial">{t(PART, g.part)}</div>}
                    {!g.outside && g.rows.map((r) => (
                        <div key={r.id} className={`pcu-brushout__row${r.compare ? ' pcu-brushout__row--compare' : ''}`} data-testid="pcu-brush-row" data-pen={r.id}>
                            <div className="pcu-brushes__name">
                                <i className="pcu-brushes__swatch" style={{ background: r.color }} aria-hidden="true" />
                                <span className="pcu-brushes__label">{r.name}</span>
                                {r.unit && <span className="pcu-brushes__unit">{r.unit}</span>}
                                <Approx row={r} />
                            </div>
                            <Flags row={r} />
                            {r.message ? <div className="pcu-brushout__message">{r.message}</div> : (
                                <dl className="pcu-brushout__stats">
                                    {columnsOf(this.props.columns).map((c) => (
                                        <div key={c.key} data-stat={c.key} title={r.tips?.[c.key]}><dt>{t(c.label)}</dt><dd>{r.cells[c.key] || '·'}</dd></div>
                                    ))}
                                </dl>
                            )}
                        </div>
                    ))}
                    {!g.outside && g.aggregated && <div className="pcu-brushout__note" data-testid="pcu-brush-aggregated">
                        ≈ {g.aggregated[0].toUpperCase()}{g.aggregated.slice(1)}: {t('zoom in for raw values.')}</div>}
                    <div className="pcu-brushout__actions">
                        <span className="pcu-brushout__length">{g.length}</span>
                        {!g.hidden && <button type="button" className="pcu-btn" data-testid="pcu-brush-show" onClick={() => this.props.onShow(g.index)}>{t('Zoom to this brush')}</button>}
                        <button type="button" className="pcu-btn" data-testid="pcu-brush-clear" onClick={this.props.onClear}>
                            {count > 1 ? t('Remove all {0}', count) : t('Remove it')}</button>
                    </div>
                </div>
            </div>
        );
    }
}
