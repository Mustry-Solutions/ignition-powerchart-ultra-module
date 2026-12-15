import * as React from 'react';
import { Translation } from './translation';
import { FittedLabel, fitLabel, fullLabel, PenLabel, shortestLabel, wrapLabel } from '../chart/names';
import { textMeasurer } from './measure';
import { rowsOutOfView } from '../chart/traceLayout';
import { LegendPen, ReadoutRow } from '../chart/legend';
import { LOAD_TEXT_ROOM } from '../chart/loadTimes';
import { themedCss } from '../chart/ink';

export type LegendMode = 'full' | 'clean' | 'phone';

interface Props {
    pens: LegendPen[];
    /** The folders every path pen shares, said once in the head (not in a clean legend). */
    prefix: string;
    mode: LegendMode;
    /** Width of the legend's grid, px. */
    width: number;
    /** Rows shown while folded. */
    rows: number;
    /** Height the expanded legend's grid may take (full display), px. */
    expandMax: number;
    /** Height the popover may take (clean display), px. */
    popMax: number;
    /** Right of the head: comparisons, the alarm count, the notes error. */
    head?: React.ReactNode;
    /** A clean tile's chart error, in the head. */
    error?: string | null;
    onToggle(id: string): void;
    /** Alt-click: only this pen (again: every pen). */
    onSolo(id: string): void;
    /** The pen pointed at (emphasised on the chart), or null. */
    onPoint(id: string | null): void;
    /** Opens a pen's settings (none: the legend only shows and hides pens). */
    onEdit?(id: string): void;
    /** The pen whose settings are open: marked. */
    editing?: string | string[] | null;
    /** Told the legend's height when it changes (a phone's readout takes the same room, so the plot keeps its size). */
    onHeight?(px: number): void;
}

interface State {
    /** Full display: every pen, the plot giving way. */
    expanded: boolean;
    /** Clean display: the list of every pen over the tile. */
    pop: boolean;
    /** Phone: the Pens sheet. */
    sheet: boolean;
    /** The item that takes the keyboard focus (one tab stop for the grid). */
    focus: number;
    font: string;
}

const GAP = 8;
const FONT = '12px "Noto Sans", "Segoe UI", system-ui, sans-serif';
export const LEGEND_ROW = { full: 22, clean: 20, phone: 36 } as const;
const ROW_GAP = { full: 2, clean: 0, phone: 2 } as const;

const DASH: Record<string, string | undefined> = { dashed: '5 3', dotted: '0.1 3.4' };

const PENCIL = (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
        <path d="M10.6 2.6l2.8 2.8-7.7 7.7-3.4.6.6-3.4z M9.2 4l2.8 2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
);

/** The edit button's width beside an item where it always shows (a phone, a touch screen), px. */
const EDIT_W = { full: 26, clean: 0, phone: 32 } as const;

const CHAIN = (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path d="M6.5 9.5l3-3M7 4.6l1.2-1.2a2.6 2.6 0 013.7 3.7L10.7 8.3M9 11.4l-1.2 1.2a2.6 2.6 0 01-3.7-3.7L5.3 7.7" fill="none"
            stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
);

/**
 * A fill or stroke: as an attribute, or through style for a theme's custom property (ink.themedCss),
 * which an attribute does not take.
 */
function paint(kind: 'fill' | 'stroke', color: string): { fill?: string; stroke?: string; style?: React.CSSProperties } {
    return color.startsWith('var(') || color.startsWith('color-mix(') ? { style: { [kind]: color } } : { [kind]: color };
}

/**
 * A pen's swatch, or while its data is on its way a spinner in its colour in the same place (shown
 * only once the read takes a moment, so a quick read does not flicker): the legend's columns never
 * move. Said to a screen reader by the toolbar's status and the item's tooltip (on a phone's Pens sheet its
 * row's description), not in the item's name, which stays the same.
 */
export function LoadSwatch(props: { pen: Pick<LegendPen, 'color' | 'dash' | 'width' | 'style' | 'laneColors' | 'noData' | 'loading'> }) {
    const { pen } = props;
    return (
        <span className={`pcu-legend__swatchbox${pen.loading ? ' pcu-legend__swatchbox--loading' : ''}`}
            data-testid={pen.loading ? 'pcu-legend-loading' : undefined}>
            <Swatch pen={pen} />
            {pen.loading && <span className="pcu-legend__spin" style={{ borderTopColor: themedCss(pen.color) }} aria-hidden="true" />}
        </span>
    );
}

/** A pen's swatch, 20 x 10: its line in its dash, an area, bars, a dot, or a lane's state colours. */
export function Swatch(props: { pen: Pick<LegendPen, 'color' | 'dash' | 'width' | 'style' | 'laneColors' | 'noData'>; compareDash?: number[] }) {
    const { pen, compareDash } = props;
    const c = themedCss(pen.color);
    let inner: React.ReactNode;
    if (compareDash) {
        inner = <line x1="0" y1="5" x2="20" y2="5" {...paint('stroke', c)} strokeWidth="2" strokeDasharray={compareDash.join(' ')} />;
    } else if (pen.noData) {
        inner = <rect x="1.5" y="2" width="17" height="6" rx="1.5" fill="none" {...paint('stroke', c)} strokeWidth="1" />;
    } else if (pen.style === 'lane') {
        const colors = (pen.laneColors?.length ? pen.laneColors.map(themedCss) : [c]).slice(0, 4);
        const w = 20 / colors.length;
        inner = (
            <>
                {colors.map((x, i) => <rect key={i} x={i * w} y="1" width={w} height="8" {...paint('fill', x)} />)}
                <rect x="0" y="1" width="20" height="8" rx="1.5" fill="none" {...paint('stroke', 'color-mix(in srgb, var(--pcu-ink) 8%, transparent)')} />
            </>
        );
    } else if (pen.style === 'condition') {
        // (A condition's lane: its capsules on a thin line.)
        inner = (
            <>
                <line x1="0" y1="5" x2="20" y2="5" {...paint('stroke', c)} strokeWidth="1" opacity=".45" />
                <rect x="1" y="2" width="7" height="6" rx="1.5" {...paint('fill', c)} />
                <rect x="11" y="2" width="8" height="6" rx="1.5" {...paint('fill', c)} />
            </>
        );
    } else if (pen.style === 'area') {
        inner = (
            <>
                <rect x="0" y="2" width="20" height="8" {...paint('fill', c)} opacity=".25" />
                <line x1="0" y1="2" x2="20" y2="2" {...paint('stroke', c)} strokeWidth="2.5" />
            </>
        );
    } else if (pen.style === 'bar') {
        inner = (
            <>
                <rect x="2" y="3" width="6" height="7" rx="1" {...paint('fill', c)} />
                <rect x="11" y="0" width="6" height="10" rx="1" {...paint('fill', c)} />
            </>
        );
    } else if (pen.style === 'points') {
        inner = <circle cx="10" cy="5" r="3.5" {...paint('fill', c)} />;
    } else {
        // (As wide as its line is drawn, against the 2 px of a pen's own.)
        inner = <line x1="1.5" y1="5" x2="18.5" y2="5" {...paint('stroke', c)} strokeWidth={1.25 * (pen.width ?? 2)} strokeLinecap="round"
            strokeDasharray={DASH[pen.dash]} />;
    }
    return <svg className="pcu-legend__swatch" viewBox="0 0 20 10" width="20" height="10" aria-hidden="true">{inner}</svg>;
}

/** A fitted label, what was left out drawn lighter; one on more lines may break after each "/". */
export function LabelText(props: { fit: FittedLabel }) {
    const wrap = (props.fit.lines ?? 1) > 1;
    const text = (t: string) => (wrap ? t.split('/').map((x, k, all) => (
        <React.Fragment key={k}>{x}{k < all.length - 1 ? <>/<wbr /></> : null}</React.Fragment>)) : t);
    return <>{props.fit.parts.map((x, i) => (x.cut ? <span key={i} className="cut">{text(x.text)}</span> : <React.Fragment key={i}>{text(x.text)}</React.Fragment>))}</>;
}

/** The label's class: one on more lines wraps (its whole name readable, never cut). */
function labelClass(base: string, fit: FittedLabel): string {
    return (fit.lines ?? 1) > 1 ? `${base} ${base}--wrap` : base;
}

/** Height of one line of a label, px (the items' line height). */
const LINE_H = 16;

/** The kind glyph of a calculated (ƒ) or bound (a chain) pen. */
export function KindGlyph(props: { label: PenLabel }) {
    const t = React.useContext(Translation);
    if (props.label.kind === 'calc') return <span className="pcu-legend__kind" title={t('Calculated pen')}>ƒ</span>;
    if (props.label.kind === 'bound') return <span className="pcu-legend__kind" title={t('Bound pen')}>{CHAIN}</span>;
    return null;
}

interface Layout {
    cols: number;
    cell: number;
    /** Height of a row: taller when a label takes more lines. */
    rowH: number;
    items: Map<string, { fit: FittedLabel; qualifier?: string }>;
}

/** Legends made, for their element ids. */
let legends = 0;

/** Where the keyboard focus was before an update (`Legend.getSnapshotBeforeUpdate`). */
interface Focused {
    grid: boolean;
    sheet: boolean;
}

/**
 * The legend, under the time axis: a grid whose columns follow the pens' labels and the width only
 * (never a value or the time), so pointing at the chart or live data never changes its size.
 * Folded to a few rows; "+N more" opens the rest (in place, in a popover on a tile, in a sheet on
 * a phone).
 */
export class Legend extends React.Component<Props, State> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;
    state: State = { expanded: false, pop: false, sheet: false, focus: 0, font: FONT };
    private root: HTMLDivElement | null = null;
    private layoutCache: { key: string; value: Layout } | null = null;
    /** The item that is the grid's tab stop as drawn: the one with the focus, else the last one shown. */
    private tabStop = 0;
    /** The start of its element ids, its own on a page of several charts. */
    private readonly uid = `pcu-legend-${++legends}`;
    private measureCache: { font: string; measure: (s: string) => number } | null = null;

    /**
     * The font labels are drawn in (an item's label, which is larger on a phone than in the grid),
     * read when the legend appears and when its mode changes: labels are measured in it.
     */
    private readFont() {
        const el = this.root?.querySelector('.pcu-legend__label') ?? this.root?.querySelector('.pcu-legend__grid') ?? this.root;
        if (el && typeof getComputedStyle === 'function') {
            const cs = getComputedStyle(el);
            const font = cs.fontSize && cs.fontFamily ? `${cs.fontWeight || 400} ${cs.fontSize} ${cs.fontFamily}` : '';
            if (font && font !== this.state.font) this.setState({ font });
        }
    }

    private height = 0;

    private tellHeight() {
        const h = this.root?.offsetHeight ?? 0;
        if (h && h !== this.height) {
            this.height = h;
            this.props.onHeight?.(h);
        }
    }

    componentDidMount(): void {
        this.readFont();
        this.tellHeight();
        document.addEventListener('pointerdown', this.onOutside, true);
        document.addEventListener('keydown', this.onEscape, true);
    }

    componentWillUnmount(): void {
        document.removeEventListener('pointerdown', this.onOutside, true);
        document.removeEventListener('keydown', this.onEscape, true);
    }

    /**
     * Where the keyboard focus was before an update: in the grid, which may fold its item away, or
     * in the phone's Pens sheet, which may close.
     */
    getSnapshotBeforeUpdate(): Focused {
        const a = document.activeElement;
        return { grid: !!this.grid()?.contains(a), sheet: !!this.root?.querySelector('.pcu-legend-sheet')?.contains(a) };
    }

    private grid(): HTMLElement | null {
        return this.root?.querySelector<HTMLElement>('.pcu-legend__grid') ?? null;
    }

    componentDidUpdate(prev: Props, prevState: State, was?: Focused): void {
        // (An item with the focus folded away, as a phone's first load time does to its last pen:
        // the focus goes to the button that shows it, else the tab stop, never out of the legend. Only
        // a focus dropped: one an editor took as it opened stays there.)
        const grid = this.grid();
        const dropped = !document.activeElement || document.activeElement === document.body;
        const back = () => (grid?.querySelector<HTMLElement>('.pcu-legend__more')
            ?? grid?.querySelectorAll<HTMLElement>('[data-legend-key]')[this.tabStop])?.focus();
        if (was?.grid && grid && dropped) back();
        // (The phone's Pens sheet is modal: opened, the focus goes to its Close, as when a row with
        // the focus went from it, as another chart's pens do; gone with the focus in it, closed or no
        // longer a phone's, back to the button that opened it. Closed with nothing focused, as a click
        // on its backdrop leaves it, back there too.)
        const close = () => this.root?.querySelector<HTMLElement>('[data-testid="pcu-legend-sheet-close"]')?.focus();
        const sheet = !!this.root?.querySelector('.pcu-legend-sheet');
        if (this.state.sheet && !prevState.sheet) close();
        else if (dropped && was?.sheet && sheet) close();
        else if (dropped && (was?.sheet || prevState.sheet) && !sheet) back();
        this.tellHeight();
        if (prev.mode !== this.props.mode || (!prev.pens.length && this.props.pens.length)) this.readFont();
        if (prev.mode !== this.props.mode && (this.state.expanded || this.state.pop || this.state.sheet)) {
            this.setState({ expanded: false, pop: false, sheet: false });
        }
    }

    private onOutside = (e: PointerEvent) => {
        if (!this.state.pop) return;
        const t = e.target as Element | null;
        if (t && t.closest && (t.closest('.pcu-legend-pop') || t.closest('.pcu-legend__more'))) return;
        this.setState({ pop: false });
    };

    /** Tab and Shift+Tab go round the sheet's controls, never to the chart behind it. */
    private onSheetKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== 'Tab') return;
        const stops = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button, input'));
        if (!stops.length) return;
        const at = stops.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at < 0 || at === stops.length - 1 ? 0 : at + 1);
        e.preventDefault();
        stops[next].focus();
    };

    private onEscape = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !(this.state.pop || this.state.sheet)) return;
        this.setState({ pop: false, sheet: false });
    };

    private measure(): (s: string) => number {
        if (!this.measureCache || this.measureCache.font !== this.state.font) {
            this.measureCache = { font: this.state.font, measure: textMeasurer(this.state.font) };
        }
        return this.measureCache.measure;
    }

    /** What an item takes besides its label: padding, swatch, glyph, unit, qualifier, status. */
    private chrome(p: LegendPen, qualifier: string | undefined, pad: number): number {
        const m = this.measure();
        return this.chromeBase(p, pad) + (p.unit ? 6 + m(p.unit) : 0) + (qualifier ? 6 + m(qualifier) : 0);
    }

    /**
     * The chrome without the unit and qualifier: what a label over more lines leaves (they flow after
     * it then). The load times stay beside the label either way, in room kept for the widest they
     * say, so a new read never moves the columns or wraps a label again.
     */
    private chromeBase(p: LegendPen, pad: number): number {
        const glyph = p.label.kind === 'calc' || p.label.kind === 'bound';
        return pad + 20 + (glyph ? 6 + 12 : 0) + 6 + (p.error ? 6 + 14 : 0) + 4 + (this.editAlways() ? EDIT_W[this.props.mode] : 0)
            + (this.timesBeside(p) ? 6 + this.measure()(LOAD_TEXT_ROOM) : 0);
    }

    /**
     * Whether an item says its load times after its unit: on a desktop while View > Load times is on.
     * A phone keeps its two columns for the labels and says them in its Pens sheet; a tooltip always.
     */
    private timesBeside(p: LegendPen): boolean {
        return p.load !== undefined && this.props.mode === 'full';
    }

    /**
     * A pen's label in `cell`: on one line with whole folders left out, else over more lines with its
     * unit and qualifier flowing after it (the whole row's width for the words, the name never cut).
     */
    private fitItem(p: LegendPen, cell: number, qualifier: string | undefined, pad: number): FittedLabel {
        const m = this.measure();
        const one = fitLabel(p.label, cell - this.chrome(p, qualifier, pad), m, true);
        if ((one.lines ?? 1) <= 1) return one;
        return wrapLabel(p.label, cell - this.chromeBase(p, pad), m, [p.unit, qualifier].filter(Boolean).join(' '));
    }

    /**
     * The edit button shows beside every item on a touch screen (no pointer to hover with); with a
     * mouse it shows over the item's end on hover and focus. A phone's legend has none: its room
     * goes to the labels, and a pen's settings open from the Pens sheet ("+N more" or the side panel).
     */
    private editAlways(): boolean {
        if (!this.props.onEdit || this.props.mode === 'clean' || this.props.mode === 'phone') return false;
        return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(hover: none)').matches;
    }

    /** Columns and each label fitted to its cell; laid out again only when what it depends on changes. */
    private layout(): Layout {
        const { pens, width, mode } = this.props;
        const key = JSON.stringify([width, mode, this.state.font, this.editAlways(), pens.map((p) => [p.id, fullLabel(p.label), p.label.kind, [...p.label.keep],
            p.unit, p.qualifier?.long, !!p.error, p.load !== undefined])]);
        if (this.layoutCache && this.layoutCache.key === key) return this.layoutCache.value;
        const m = this.measure();
        const pad = mode === 'clean' ? 8 : 12;
        const W = Math.max(60, width);
        const [lo, hi] = mode === 'clean' ? [120, 240] : [150, 260];
        const widest = Math.max(0, ...pens.map((p) => m(fullLabel(p.label)) + this.chrome(p, p.qualifier?.long, pad)));
        // At least two columns from 340 px wide (a phone too): labels are then fitted to the cell.
        const minCols = W >= 340 ? 2 : 1;
        // (Wider than the usual most when every pen still fits on one row uncut: nothing to cut then.)
        const natural = Math.max(lo, widest);
        const oneRow = pens.length * (natural + GAP) - GAP <= W;
        const col = Math.min(Math.round(oneRow ? natural : Math.max(lo, Math.min(hi, widest))), Math.floor((W - GAP * (minCols - 1)) / minCols));
        let cols = Math.max(1, Math.floor((W + GAP) / (Math.min(col, W) + GAP)));
        // Fewer columns while a pen's label would lose more than whole folders: the tag name, its
        // folder and the folder that tells pens apart must fit (one column on a narrow phone).
        const least = Math.max(0, ...pens.map((p) => (p.label.kind === 'path' ? m(shortestLabel(p.label)) : Math.min(m(p.label.text), 60))
            + this.chrome(p, p.qualifier?.short, pad)));
        while (cols > 1 && (W - GAP * (cols - 1)) / cols < least) cols--;
        const cell = (W - GAP * (cols - 1)) / cols;
        const items = new Map<string, { fit: FittedLabel; qualifier?: string }>();
        for (const p of pens) {
            // A qualifier that leaves the label too little room is shortened, never the label first.
            let qualifier = p.qualifier?.long;
            if (p.qualifier && m(fullLabel(p.label)) > cell - this.chrome(p, qualifier, pad)) qualifier = p.qualifier.short;
            items.set(p.id, { fit: this.fitItem(p, cell, qualifier, pad), qualifier });
        }
        // A label whose name is wider than its cell takes more lines: every row is that much taller.
        const lines = Math.max(1, ...[...items.values()].map((x) => x.fit.lines ?? 1));
        const rowH = Math.max(LEGEND_ROW[mode], lines > 1 ? lines * LINE_H + 6 : 0);
        const value = { cols, cell, rowH, items };
        this.layoutCache = { key, value };
        return value;
    }

    private onGridKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-legend-key]'));
        if (!items.length) return;
        const at = Math.max(0, items.indexOf(document.activeElement as HTMLElement));
        let next = at;
        if (e.key in keys) next = Math.max(0, Math.min(items.length - 1, at + keys[e.key]));
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = items.length - 1;
        else return;
        e.preventDefault();
        this.setState({ focus: next });
        items[next].focus();
        // (Moving through the items with the keys points at each pen in turn, as the mouse does.)
        const id = items[next].getAttribute('data-legend-key');
        const pen = this.props.pens.find((x) => x.id === id);
        this.props.onPoint(pen?.visible ? pen.id : null);
    };

    private tip(p: LegendPen): string {
        const t = this.context;
        if (this.props.mode === 'clean') return p.tip;
        return `${p.tip}\n${t(p.visible ? 'Click to hide. Alt-click to show only this pen.' : 'Hidden. Click to show. Alt-click to show only this pen.')}`
            + `${this.props.onEdit ? ' ' + t('The pencil opens its settings.') : ''}`;
    }

    private item(p: LegendPen, fit: FittedLabel, qualifier: string | undefined, index: number, wide = false) {
        const t = this.context;
        const { mode } = this.props;
        const cls = `pcu-legend__item${p.visible ? '' : ' pcu-legend__item--off'}${p.flash ? ' pcu-legend__item--flash' : ''}`
            + `${p.noData ? ' pcu-legend__item--nodata' : ''}${wide ? ' pcu-legend__item--row' : ''}`;
        // (A label over more lines has its unit and qualifier flowing after it.)
        const wrap = (fit.lines ?? 1) > 1;
        const unit = p.unit && <span className="pcu-legend__unit">{p.unit}</span>;
        const qual = qualifier && <span className="pcu-legend__qual">{qualifier}</span>;
        // (Its tooltip says the same in words, for a screen reader too.)
        // (Always the room kept for it, empty or not, its padding with it, so the label beside it
        // never moves.)
        const time = this.timesBeside(p) && <span className="pcu-legend__time" data-testid="pcu-legend-time" aria-hidden="true"
            style={{ flexBasis: 4 + this.measure()(LOAD_TEXT_ROOM) }}>{p.load}</span>;
        const content = (
            <>
                <LoadSwatch pen={p} />
                <KindGlyph label={p.label} />
                <span className={labelClass('pcu-legend__label', fit)}>
                    <LabelText fit={fit} />{wrap && unit ? <> {unit}</> : null}{wrap && qual ? <> {qual}</> : null}
                </span>
                {!wrap && unit}
                {!wrap && qual}
                {time}
                {p.error && <span className="pcu-legend__status" aria-label={t('Error')}>⚠</span>}
            </>
        );
        // Only a mouse points: a tap on a touch screen enters an item but never leaves it, which
        // would keep the pen forward after the finger lifted.
        const point = {
            onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') this.props.onPoint(p.visible ? p.id : null); },
            onPointerLeave: (e: React.PointerEvent) => { if (e.pointerType === 'mouse') this.props.onPoint(null); }
        };
        if (mode === 'clean') {
            return (
                <span key={p.id} className={`${cls} pcu-legend__item--static`} data-testid="pcu-legend-item" data-id={p.id}
                    title={this.tip(p)} {...point}>{content}</span>
            );
        }
        const toggle = (
            <button key={p.id} type="button" className={cls} aria-pressed={p.visible} data-testid="pcu-legend-item" data-id={p.id}
                data-legend-key={p.id} tabIndex={index === this.tabStop ? 0 : -1} title={this.tip(p)} {...point}
                onFocus={() => { if (this.state.focus !== index) this.setState({ focus: index }); }}
                onClick={(e) => (e.altKey ? this.props.onSolo(p.id) : this.props.onToggle(p.id))}>
                {content}
            </button>
        );
        const onEdit = this.props.onEdit;
        if (!onEdit || wide || mode === 'phone') return toggle;
        // The item and its edit button: Tab goes from the focused item to its button, then on.
        const e = this.props.editing;
        const editing = Array.isArray(e) ? e.includes(p.id) : e === p.id;
        return (
            <span key={p.id} className={`pcu-legend__cell${this.editAlways() ? ' pcu-legend__cell--always' : ''}${editing ? ' pcu-legend__cell--editing' : ''}`}
                {...point}>
                {toggle}
                <button type="button" className="pcu-legend__edit" data-testid="pcu-legend-edit" data-id={p.id}
                    tabIndex={index === this.tabStop ? 0 : -1} aria-haspopup="dialog" aria-label={t('Settings of {0}', fullLabel(p.label))}
                    title={t('Settings of this pen')} onClick={() => onEdit(p.id)}>{PENCIL}</button>
            </span>
        );
    }

    render() {
        const t = this.context;
        const { pens, prefix, mode, rows, head, error } = this.props;
        const s = this.state;
        const layout = this.layout();
        const capacity = layout.cols * rows;
        // (A phone says load times only in its Pens sheet: with them on and a pen's times there to
        // say, the legend always has a way there, in a free cell, else in place of its last pen.)
        const timesSheet = mode === 'phone' && pens.some((p) => !!p.load);
        const overflow = pens.length > capacity || (timesSheet && pens.length >= capacity && capacity > 1);
        const expanded = mode === 'full' && s.expanded && overflow;
        const shown = overflow && !expanded ? pens.slice(0, Math.max(0, capacity - 1)) : pens;
        this.tabStop = Math.min(s.focus, Math.max(0, shown.length - 1));
        const rowH = layout.rowH;
        const gap = ROW_GAP[mode];
        const folded = rows * rowH + (rows - 1) * gap;
        const prefixShown = mode !== 'clean' && !!prefix;
        const hasHead = prefixShown || !!head || !!error;
        // (A pen folded away that is loading: a spinner on the button that shows it.)
        const foldedLoading = !expanded && pens.slice(shown.length).some((p) => p.loading);
        const more = (overflow || timesSheet) && (
            <button type="button" className="pcu-legend__more" data-testid="pcu-legend-more"
                aria-describedby={foldedLoading ? `${this.uid}-more-loading` : undefined}
                aria-expanded={mode === 'full' ? expanded : mode === 'clean' ? s.pop : s.sheet}
                onClick={() => {
                    // (The items move under the pointer: none may stay emphasised by a leave that never comes.)
                    this.props.onPoint(null);
                    if (mode === 'full') this.setState({ expanded: !expanded });
                    else if (mode === 'clean') this.setState({ pop: !s.pop });
                    else this.setState({ sheet: true });
                }}>
                {foldedLoading && <span className="pcu-legend__spin" data-testid="pcu-legend-more-loading" aria-hidden="true" />}
                {expanded ? t('Show fewer') : overflow ? t('+{0} more', pens.length - shown.length) : t('Load times')}
                {/* (Its spinner said to a screen reader, its name the same.) */}
                {foldedLoading && <span id={`${this.uid}-more-loading`} hidden>{t('A pen it shows is loading')}</span>}
            </button>
        );
        return (
            <div ref={(el) => { this.root = el; }} className={`pcu-legend pcu-legend--${mode}${expanded ? ' pcu-legend--expanded' : ''}`}
                data-testid="pcu-legend" data-cols={layout.cols} data-rows={rows}
                onMouseLeave={() => this.props.onPoint(null)}>
                {hasHead && (
                    <div className="pcu-legend__head">
                        {prefixShown && (
                            <span className="pcu-legend__prefix" data-testid="pcu-legend-prefix" title={t('Every tag pen\'s path starts with {0}', prefix)}>
                                <bdi>{prefix}</bdi>
                            </span>
                        )}
                        {error && <span className="pcu-legend__error" title={error}>⚠ {error}</span>}
                        <span className="pcu-spacer" />
                        {head}
                    </div>
                )}
                {pens.length > 0 && (
                    <div className="pcu-legend__grid" role={mode === 'clean' ? undefined : 'group'} aria-label={t('Pens')}
                        onKeyDown={mode === 'clean' ? undefined : this.onGridKey}
                        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) this.props.onPoint(null); }}
                        style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`, gridAutoRows: rowH, rowGap: gap,
                            maxHeight: expanded ? Math.max(folded, this.props.expandMax) : folded }}>
                        {shown.map((p, i) => {
                            const it = layout.items.get(p.id)!;
                            return this.item(p, it.fit, it.qualifier, i);
                        })}
                        {more}
                    </div>
                )}
                {s.pop && mode === 'clean' && this.renderPopover()}
                {s.sheet && mode === 'phone' && this.renderSheet()}
            </div>
        );
    }

    /** Clean tile: every pen over the tile, which keeps its size. */
    private renderPopover() {
        const t = this.context;
        const { pens, prefix, width } = this.props;
        const m = this.measure();
        return (
            <div className="pcu-legend-pop" role="dialog" aria-label={t('Pens')} data-testid="pcu-legend-pop" style={{ maxHeight: this.props.popMax }}>
                <div className="pcu-legend-pop__head">
                    <span className="pcu-legend-pop__title">{t('{0} pens', pens.length)}{prefix ? <>, {t('in')} <bdi>{prefix}</bdi></> : null}</span>
                    <button type="button" className="pcu-icon" aria-label={t('Close')} data-testid="pcu-legend-pop-close"
                        onClick={() => this.setState({ pop: false })}>×</button>
                </div>
                {pens.map((p, i) => {
                    let qualifier = p.qualifier?.long;
                    const room = width - 16 - this.chrome(p, qualifier, 8);
                    if (p.qualifier && m(fullLabel(p.label)) > room) qualifier = p.qualifier.short;
                    return this.item(p, this.fitItem(p, width - 16, qualifier, 8), qualifier, i, true);
                })}
            </div>
        );
    }

    /** Phone: every pen, its label in full and its whole path under it, shown or hidden with a tap. */
    private renderSheet() {
        const t = this.context;
        // (Group by group, as the Pens tab lists them; the legend's own order within each.)
        const pens = this.props.pens.slice().sort((a, b) => (a.groupOrder ?? 0) - (b.groupOrder ?? 0));
        let group: string | undefined;
        return (
            <div className="pcu-sheet-scrim" onClick={() => this.setState({ sheet: false })}>
                <div className="pcu-legend-sheet" role="dialog" aria-modal="true" aria-label={t('Pens')} data-testid="pcu-legend-sheet"
                    onClick={(e) => e.stopPropagation()} onKeyDown={this.onSheetKey}>
                    <div className="pcu-legend-sheet__head">
                        <span>{t('Pens')}</span>
                        <button type="button" className="pcu-icon" aria-label={t('Close')} data-testid="pcu-legend-sheet-close"
                            onClick={() => this.setState({ sheet: false })}>×</button>
                    </div>
                    {pens.map((p, index) => {
                        const heading = p.group && p.group !== group ? p.group : null;
                        group = p.group;
                        return (
                            <React.Fragment key={p.id}>
                                {heading && <div className="pcu-legend-sheet__group">{heading}
                                    {p.groupUnits && <span className="pcu-plotgroup__units"> · {p.groupUnits}</span>}</div>}
                                <div className="pcu-legend-sheet__line">
                                <label className={`pcu-legend-sheet__row${p.visible ? '' : ' pcu-legend__item--off'}`} data-testid="pcu-legend-sheet-row" data-id={p.id}>
                                    <input type="checkbox" checked={p.visible} onChange={() => this.props.onToggle(p.id)}
                                    aria-describedby={p.loading || p.load ? `${this.uid}-load-${index}` : undefined} />
                                    <LoadSwatch pen={p} />
                                    <span className="pcu-legend-sheet__text">
                                        <span className="pcu-legend-sheet__label">
                                            <KindGlyph label={p.label} />{fullLabel(p.label)}
                                            {p.unit && <span className="pcu-legend__unit"> {p.unit}</span>}
                                            {p.qualifier && <span className="pcu-legend__qual"> {p.qualifier.long}</span>}
                                            {p.error && <span className="pcu-legend__status" title={p.error}> ⚠</span>}
                                            {p.load && <span className="pcu-legend__time" data-testid="pcu-legend-sheet-time" aria-hidden="true"> {p.load}</span>}
                                        </span>
                                        <span className="pcu-legend-sheet__path"><bdi>{p.label.kind === 'calc' ? t('Calculated pen')
                                            : p.label.kind === 'bound' ? p.tip.split('\n')[0] : p.label.full}</bdi></span>
                                    </span>
                                </label>
                                {/* (Its name stays as a read comes and goes: whether it loads and the times it shows describe it.) */}
                                {(p.loading || p.load) && (
                                    <span id={`${this.uid}-load-${index}`} hidden data-testid="pcu-legend-sheet-load">
                                        {p.loading ? (p.load ? t('Loading, last {0}', p.load) : t('Loading')) : p.load}
                                    </span>
                                )}
                                {this.props.onEdit && (
                                    <button type="button" className="pcu-legend-sheet__edit" data-testid="pcu-legend-sheet-edit" data-id={p.id}
                                        aria-haspopup="dialog" aria-label={t('Settings of {0}', fullLabel(p.label))}
                                        onClick={() => { this.setState({ sheet: false }); this.props.onEdit!(p.id); }}>{PENCIL}</button>
                                )}
                                </div>
                            </React.Fragment>
                        );
                    })}
                </div>
            </div>
        );
    }
}

interface ReadoutProps {
    /** The trace's time, such as "Fri 27 Nov, 11:06:00". */
    time: string;
    index: number;
    count: number;
    rows: ReadoutRow[];
    width: number;
    /** Its fixed height: 42% of the plot area. */
    height: number;
    onPrev(): void;
    onNext(): void;
    onClose(): void;
}

/**
 * On a phone, a pinned trace's values where the legend was: the same labels, a value column of a
 * fixed width. It opens on a tap, never on hover or live data, and keeps its height while open.
 */
export class Readout extends React.Component<ReadoutProps, { above: number; below: number }> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;
    private measure = textMeasurer(FONT);
    private measureValue = textMeasurer(`600 ${FONT}`);
    private list: HTMLDivElement | null = null;
    state = { above: 0, below: 0 };

    componentDidMount(): void { this.check(); }

    componentDidUpdate(prev: ReadoutProps): void {
        // A new trace (or another pinned one) opens at its first reading, not where the last was scrolled to:
        // at once, stopping a glide still on its way from a cue tapped just before.
        if (prev.time !== this.props.time) this.scrollRows(0, false);
        this.check();
    }

    componentWillUnmount(): void { this.stopGlide(); }

    /** The glide to a cue's rows on its way (an animation frame), else null. */
    private glide: number | null = null;

    private stopGlide = () => {
        if (this.glide !== null) cancelAnimationFrame(this.glide);
        this.glide = null;
    };

    /**
     * Scrolls the rows to `top`, gliding there in 220 ms (at once with reduced motion). The glide is
     * the readout's own, not the browser's smooth scroll: a scroll set while the browser's is on its
     * way does not stop it, so its last step would land after a reset to the first reading.
     */
    private scrollRows(top: number, glide: boolean) {
        const el = this.list;
        this.stopGlide();
        if (!el) return;
        const to = Math.max(0, Math.min(top, el.scrollHeight - el.clientHeight));
        const from = el.scrollTop;
        const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!glide || still || from === to) {
            el.scrollTop = to;
            return;
        }
        const start = performance.now();
        const step = (now: number) => {
            const k = Math.min(1, (now - start) / 220);
            el.scrollTop = from + (to - from) * (1 - (1 - k) ** 3);
            this.glide = k < 1 ? requestAnimationFrame(step) : null;
        };
        this.glide = requestAnimationFrame(step);
    }

    /** The rows out of view above and below: the cues at the top and the bottom say how many, until scrolled to them. */
    private check = () => {
        const el = this.list;
        if (!el) return;
        const heights = Array.from(el.children).map((c) => (c as HTMLElement).offsetHeight);
        const { above, below } = rowsOutOfView(heights, el.scrollTop, el.clientHeight);
        if (above !== this.state.above || below !== this.state.below) this.setState({ above, below });
    };

    private more = () => this.scrollRows(Infinity, true);

    private first = () => this.scrollRows(0, true);

    render() {
        const t = this.context;
        const { time, index, count, rows, width, height } = this.props;
        const { above, below } = this.state;
        const word = (n: number) => t(n === 1 ? '{0} more reading' : '{0} more readings', n);
        return (
            <div className="pcu-readout" data-testid="pcu-readout" style={{ height }}>
                <div className="pcu-readout__head">
                    <span className="pcu-readout__time" data-testid="pcu-readout-time">{time}</span>
                    <span className="pcu-readout__nav">
                        {count > 1 && <button type="button" aria-label={t('Previous pinned trace')} data-testid="pcu-readout-prev" onClick={this.props.onPrev}>‹</button>}
                        {count > 1 && <span className="pcu-readout__count">{t('{0} of {1}', index + 1, count)}</span>}
                        {count > 1 && <button type="button" aria-label={t('Next pinned trace')} data-testid="pcu-readout-next" onClick={this.props.onNext}>›</button>}
                        <button type="button" aria-label={t('Remove this x-trace')} data-testid="pcu-readout-close" onClick={this.props.onClose}>×</button>
                    </span>
                </div>
                <div className="pcu-readout__rows" ref={(el) => { this.list = el; }} onScroll={this.check}
                    // (A finger or the wheel on the rows takes over from a glide.)
                    onTouchStart={this.stopGlide} onWheel={this.stopGlide} onPointerDown={this.stopGlide}>
                    {rows.map((r) => {
                        // The whole value comes first: the label gets the room it leaves (less the row's
                        // padding, swatch and gaps).
                        const valueW = this.measureValue(r.value) + (r.state ? 13 : 0) + (r.limit ? 8 + this.measure(r.limit.name) * 0.85 + 10 : 0);
                        const room = Math.max(40, width - 20 - 20 - 16 - valueW);
                        return [(
                            <div key={r.pen.id} className={`pcu-readout__row${r.detail ? ' pcu-readout__row--two' : ''}`} data-testid="pcu-readout-row"
                                data-id={r.pen.id} title={r.title}>
                                <Swatch pen={r.pen} />
                                {((fit) => <span className={labelClass('pcu-readout__label', fit)}><LabelText fit={fit} /></span>)(
                                    fitLabel(r.pen.label, room, this.measure, true))}
                                <span className={`pcu-readout__value${r.noReading ? ' pcu-readout__value--none' : ''}`} data-testid="pcu-readout-value">
                                    {r.state && <i style={{ background: themedCss(r.state) }} />}
                                    {r.value}
                                    {r.limit && <span className="pcu-trace__limit" data-testid="pcu-readout-limit"><i style={{ color: r.limit.color }}>{r.limit.mark}</i>{r.limit.name}</span>}
                                </span>
                                {r.detail && <span className="pcu-readout__detail" data-testid="pcu-readout-detail">{r.detail}</span>}
                            </div>
                        ), ...(r.compare ?? []).map((c) => (
                            <div key={c.id} className="pcu-readout__row pcu-readout__row--compare" data-testid="pcu-readout-compare"
                                data-id={c.id} title={c.title}>
                                <Swatch pen={{ color: c.color, dash: 'solid', style: 'line' }}
                                    compareDash={c.dash} />
                                <span className="pcu-readout__label pcu-readout__when">{c.when}</span>
                                <span className={`pcu-readout__value${c.noReading ? ' pcu-readout__value--none' : ''}`} data-testid="pcu-readout-value">
                                    {c.state && <i style={{ background: themedCss(c.state) }} />}
                                    {c.value}
                                </span>
                            </div>
                        ))];
                    })}
                </div>
                {above > 0 && (
                    <button type="button" className="pcu-readout__more pcu-readout__more--above" data-testid="pcu-readout-above" onClick={this.first}>
                        {word(above)} ↑</button>
                )}
                {below > 0 && (
                    <button type="button" className="pcu-readout__more" data-testid="pcu-readout-more" onClick={this.more}>
                        {word(below)} ↓</button>
                )}
            </div>
        );
    }
}
