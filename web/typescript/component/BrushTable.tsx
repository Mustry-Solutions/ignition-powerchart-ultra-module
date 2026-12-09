import * as React from 'react';
import { BrushGroup, BrushRow, STAT_COLUMNS } from '../chart/brushStats';

/** What both views of the range brushes do. */
export interface BrushActions {
    onRemove(index: number): void;
    onClear(): void;
    /** Zooms the chart to a brush (with a margin), to read it raw or to read the data it lacks. */
    onShow(index: number): void;
}

const OUTSIDE = 'Outside the data the chart holds now: show it to work it out.';

/** A brush only part of which the data held reaches over: its numbers are of that part. */
const partWords = (part: string) => `Of ${part} only, the part the chart holds now: zoom to the brush for all of it.`;

/** Why a row's numbers need a second look: missing time, uncertain values. */
function Flags({ row }: { row: BrushRow }) {
    if (!row.flags.length) return null;
    return <span className="pcu-brushes__flags" data-testid="pcu-brush-flags">{row.flags.join(', ')}</span>;
}

/** "≈" beside a pen whose numbers come from aggregated data; the note under the group says how. */
function Approx({ row }: { row: BrushRow }) {
    return row.aggregated ? <span className="pcu-brushes__approx" title="From aggregated data: zoom in for raw values"><span aria-hidden="true">≈</span><span className="pcu-sr">, from aggregated data</span></span> : null;
}

interface TableProps extends BrushActions {
    groups: BrushGroup[];
    /** Its most height: the rest scrolls, the chart above keeps its room. */
    maxHeight: number;
}

/**
 * The range brushes' statistics under the chart: a group per brush (its number, span and length,
 * with Zoom to and ×), a row per visible pen in the legend's words with its unit, a row under it
 * per comparison, and a note under the group when numbers come from aggregated data. One header
 * of columns for all, kept in view while the groups scroll.
 */
export class BrushTable extends React.Component<TableProps> {
    render() {
        const { groups, maxHeight } = this.props;
        return (
            <section className="pcu-brushes" data-testid="pcu-brush-table" aria-label="Range brush statistics" style={{ maxHeight }}>
                <div className="pcu-brushes__scroll">
                    <table className="pcu-brushes__table">
                        <thead>
                            <tr>
                                <th scope="col" className="pcu-brushes__pen">
                                    <span className="pcu-brushes__title">Range statistics</span>
                                    <button type="button" className="pcu-brushes__clear" data-testid="pcu-brush-clear"
                                        title="Remove every range brush" onClick={this.props.onClear}>Clear all</button>
                                </th>
                                {STAT_COLUMNS.map((c) => <th key={c.key} scope="col" title={c.tip}>{c.label}</th>)}
                            </tr>
                        </thead>
                        {groups.map((g) => (
                            <tbody key={`${g.brush.start}-${g.brush.end}`} data-testid="pcu-brush-group" data-index={g.index + 1}>
                                <tr className="pcu-brushes__group">
                                    <th colSpan={STAT_COLUMNS.length + 1} scope="rowgroup">
                                        <span className="pcu-brushes__head">
                                            <span className="pcu-brush__num"><span className="pcu-sr">Range brush </span>{g.index + 1}</span>
                                            <span className="pcu-brushes__span" data-testid="pcu-brush-span">{g.words}</span>
                                            <span className="pcu-brushes__length">{g.length}</span>
                                            <button type="button" className="pcu-brushes__act" data-testid="pcu-brush-show"
                                                aria-label={`Zoom to range brush ${g.index + 1}`}
                                                title="Zoom the chart to this brush" onClick={() => this.props.onShow(g.index)}>Zoom to</button>
                                            <button type="button" className="pcu-brushes__act pcu-brushes__x" data-testid="pcu-brush-close"
                                                aria-label={`Remove range brush ${g.index + 1}`} title="Remove this brush"
                                                onClick={() => this.props.onRemove(g.index)}>×</button>
                                        </span>
                                    </th>
                                </tr>
                                {g.outside ? (
                                    <tr><td colSpan={STAT_COLUMNS.length + 1} className="pcu-brushes__message" data-testid="pcu-brush-outside">
                                        {OUTSIDE} <button type="button" className="pcu-brushes__link" aria-label={`Show range brush ${g.index + 1}`}
                                            onClick={() => this.props.onShow(g.index)}>Show it</button>
                                    </td></tr>
                                ) : g.part && (
                                    <tr><td colSpan={STAT_COLUMNS.length + 1} className="pcu-brushes__message" data-testid="pcu-brush-partial">
                                        {partWords(g.part)}</td></tr>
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
                                            ? <td colSpan={STAT_COLUMNS.length} className="pcu-brushes__message">{r.message}</td>
                                            : STAT_COLUMNS.map((c) => <td key={c.key} data-stat={c.key}>{r.cells[c.key]}</td>)}
                                    </tr>
                                ))}
                                {!g.outside && g.aggregated && (
                                    <tr className="pcu-brushes__note"><td colSpan={STAT_COLUMNS.length + 1} data-testid="pcu-brush-aggregated">
                                        ≈ {g.aggregated[0].toUpperCase()}{g.aggregated.slice(1)}: zoom in for raw values.</td></tr>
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
    /** The brush shown (an index into groups). */
    index: number;
    height: number;
    onStep(direction: -1 | 1): void;
}

/**
 * A phone's view of the range brushes, in the legend's place as a pinned trace's readout is: one
 * brush at a time with ‹ and › between them, a row per pen with its six statistics in two lines
 * of three, and Zoom to and Remove all at its foot.
 */
export class BrushReadout extends React.Component<ReadoutProps> {
    render() {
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
                        {count > 1 && <button type="button" aria-label="Previous range brush" data-testid="pcu-brush-prev" onClick={() => this.props.onStep(-1)}>‹</button>}
                        {count > 1 && <span className="pcu-readout__count">{g.index + 1} of {count}</span>}
                        {count > 1 && <button type="button" aria-label="Next range brush" data-testid="pcu-brush-next" onClick={() => this.props.onStep(1)}>›</button>}
                        <button type="button" aria-label={`Remove range brush ${g.index + 1}`} data-testid="pcu-brush-close" onClick={() => this.props.onRemove(g.index)}>×</button>
                    </span>
                </div>
                <div className="pcu-readout__rows">
                    {g.outside && <div className="pcu-brushout__message" data-testid="pcu-brush-outside">{OUTSIDE}</div>}
                    {g.part && <div className="pcu-brushout__message" data-testid="pcu-brush-partial">{partWords(g.part)}</div>}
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
                                    {STAT_COLUMNS.map((c) => (
                                        <div key={c.key} data-stat={c.key}><dt>{c.label}</dt><dd>{r.cells[c.key] || '·'}</dd></div>
                                    ))}
                                </dl>
                            )}
                        </div>
                    ))}
                    {!g.outside && g.aggregated && <div className="pcu-brushout__note" data-testid="pcu-brush-aggregated">
                        ≈ {g.aggregated[0].toUpperCase()}{g.aggregated.slice(1)}: zoom in for raw values.</div>}
                    <div className="pcu-brushout__actions">
                        <span className="pcu-brushout__length">{g.length}</span>
                        <button type="button" className="pcu-btn" data-testid="pcu-brush-show" onClick={() => this.props.onShow(g.index)}>Zoom to this brush</button>
                        <button type="button" className="pcu-btn" data-testid="pcu-brush-clear" onClick={this.props.onClear}>
                            {count > 1 ? `Remove all ${count}` : 'Remove it'}</button>
                    </div>
                </div>
            </div>
        );
    }
}
