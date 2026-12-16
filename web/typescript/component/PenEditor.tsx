import * as React from 'react';
import { Translation } from './translation';
import { BindingChoice, sourceChange, SourceChange } from '../chart/penSource';
import { derived } from '../chart/calc';
import { barsHelp, barValueChoices, everyFor, MAX_EVERY, startBars, unitChoice } from '../chart/bars';
import { scaleText, typedScale } from '../chart/axes';
import { withStateColor } from '../chart/discrete';
import { EditorBox } from '../chart/editor';
import { themedCss } from '../chart/ink';
import { LimitSource, ResolvedLimits } from '../chart/limits';
import { hasLineSettings, hasStateColours, SHOW_AS, ShowAs, showAsPatch } from '../chart/showAs';
import { AxisScale, AxisSide, BAR_UNITS, BarSpec, BarUnit, BarValue, DEFAULT_LINE_WIDTH, LINE_WIDTHS, PEN_DASHES, PenDash, PenState } from '../chart/state';
import { LimitPen, LimitsEditor } from './LimitsEditor';
import { EditorSheet, SheetSection } from './Sheet';
import { penStat, stateStripes, toHex } from './SidePanel';
import type { PenRow } from '../chart/penRows';

export interface PenEditorProps {
    row: PenRow;
    pens: PenState[];
    bindings: BindingChoice[];
    checkPath(path: string): Promise<string | null>;
    onSource(change: SourceChange): void;
    /** Where the pen is in the chart's list (the legend's order), and how many there are. */
    index: number;
    count: number;
    /** Plots on the chart now. */
    plotCount: number;
    /** Why the pen cannot go to a new plot below, if so (axes.newPlotRefusal). */
    newPlotRefusal?: string | null;
    tz: string;
    box: EditorBox;
    /** What the pen's tag or binding offers as limits (undefined while a tag's info is read). */
    limitSource?: LimitSource;
    /** Its limits as drawn now, or null when it shows none. */
    limits: ResolvedLimits | null;
    /** Limits were switched on: their tag is read again now. */
    onLimitsShown(): void;
    /** Why the pen's limits are not drawn on it as it is drawn now, if so. */
    limitsNotApplied?: string;
    /** The chart's range does not reach now: limits read from the tag are its setpoints now (see LimitsEditor). */
    limitsInPast?: boolean;
    /** The chart's other pens a level of its limits may follow. */
    limitPens?: LimitPen[];
    /** The chart's own drag scope (penDrag.ts). */
    dragScope?: string;
    /** A limit or an axis range could not be applied before leaving this pen. */
    onDiscarded?(text: string): void;
    /**
     * The axis the pen is drawn on (none for a step lane, a hidden pen or bars of a count or sum): its
     * range now, whether it was set by hand, its unit and how many pens it shows.
     */
    axis?: { min: number; max: number; manual: boolean; unit: string; pens: number };
    /** The pen's axis scaled by hand to a scale typed, or (null) back to automatic. */
    onAxisScale(scale: AxisScale | null): void;
    onChange(patch: Partial<PenState>): void;
    onPlot(plot: number): void;
    onMove(dir: -1 | 1): void;
    onRemove(): void;
    /** A calculated pen: opens its expression in the calculated pen editor. */
    onEditExpression(): void;
    onStep(dir: -1 | 1): void;
    onClose(): void;
}

type SourceProps = Pick<PenEditorProps, 'row' | 'pens' | 'bindings' | 'checkPath' | 'onSource'> & { onDirty(dirty: boolean): void };
interface SourceState { draft: string | null; checking: boolean; error: string | null }

/** Changing the source is explicit: typing a path must never subscribe to its partial names. */
class PenSource extends React.Component<SourceProps, SourceState> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;
    state: SourceState = { draft: null, checking: false, error: null };
    private request = 0;
    private field: HTMLTextAreaElement | HTMLSelectElement | null = null;

    componentWillUnmount() { this.request++; }

    private edit(draft: string | null) {
        this.request++;
        this.setState({ draft, checking: false, error: null });
        const pen = this.props.row.pen;
        this.props.onDirty(draft !== null && draft !== (pen.kind === 'tag' ? pen.path : pen.ref));
    }

    private cancel = () => {
        this.edit(null);
        this.field?.focus();
    };

    private apply = async () => {
        if (this.state.checking || this.state.draft === null) return;
        const { row, pens, bindings } = this.props;
        const change = sourceChange(row.pen, pens, bindings, this.state.draft);
        if (!change) return this.cancel();
        if ('error' in change) {
            this.setState({ error: change.error });
            this.field?.focus();
            return;
        }
        if ('path' in change) {
            const request = ++this.request;
            this.setState({ checking: true, error: null });
            const error = await this.props.checkPath(change.path);
            if (request !== this.request) return;
            if (error) {
                this.setState({ checking: false, error });
                this.field?.focus();
                return;
            }
        }
        this.cancel();
        this.props.onSource(change);
    };

    render() {
        const t = this.context;
        const { row: { pen }, bindings, pens } = this.props;
        const { draft, checking, error } = this.state;
        const tag = pen.kind === 'tag';
        const current = (tag ? pen.path : pen.ref) ?? '';
        const value = draft ?? current;
        const dirty = value !== current;
        const change = !tag && dirty && sourceChange(pen, pens, bindings, value);
        const swap = change && 'ref' in change && change.swap;
        const title = ({ name, id }: BindingChoice) => name && name !== id ? `${name} (${id})` : id;
        const name = (id: string) => title(bindings.find((b) => b.id === id) ?? { id, name: '' });
        const label = tag ? t('Tag path') : t('Bound source');
        return (
            <SheetSection title={label}>
                <div className="pcu-pened__source" onKeyDown={(e) => {
                    if (e.key === 'Escape' && dirty) { e.preventDefault(); e.stopPropagation(); this.cancel(); }
                }}>
                    {tag ? (
                        <textarea className="pcu-input pcu-mono" aria-label={label} data-testid="pcu-pen-path"
                            ref={(el) => { this.field = el; }} value={value} rows={2} spellCheck={false} aria-invalid={!!error}
                            onChange={(e) => this.edit(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                    e.preventDefault(); e.stopPropagation(); void this.apply();
                                }
                            }} />
                    ) : (
                        <select className="pcu-input" aria-label={label} data-testid="pcu-pen-binding"
                            ref={(el) => { this.field = el; }} value={value} title={name(value)} onChange={(e) => this.edit(e.target.value)}>
                            {!bindings.some((b) => b.id === current) && <option value={current} disabled>{t('{0} (missing)', current)}</option>}
                            {bindings.map((b) => <option key={b.id} value={b.id}>{title(b)}</option>)}
                        </select>
                    )}
                    {!tag && !swap && <div className="pcu-pened__help">{name(value)}</div>}
                    {swap && <div className="pcu-pened__help" data-testid="pcu-pen-source-swap">
                        {t('These pens will swap sources.')}
                        {[pen, swap].map((p) => <div key={p.id}>{t('Pen {0}', pens.indexOf(p) + 1)}
                            {p.name && ` (${p.name})`}{!p.visible && ` (${t('hidden')})`} → {name(p === pen ? value : current)}</div>)}
                    </div>}
                    {error && <div role="alert" className="pcu-error" data-testid="pcu-pen-source-error">{t(error)}</div>}
                    {dirty && <div className="pcu-pened__order">
                        <span className="pcu-spacer" />
                        <button type="button" className="pcu-btn" data-testid="pcu-pen-source-cancel" onClick={this.cancel}>{t('Cancel')}</button>
                        <button type="button" className="pcu-btn pcu-btn--primary" data-testid="pcu-pen-source-apply"
                            onClick={this.apply} disabled={checking}>{checking ? t('Checking…') : swap ? t('Swap sources') : t('Apply')}</button>
                    </div>}
                </div>
            </SheetSection>
        );
    }
}

export const LINE_WIDTH_WORDS: Record<number, string> = { 1: 'Thin', 2: 'Normal', 3: 'Thick', 4: 'Heavy' };

interface PenEditorState {
    sourceDirty: boolean;
    stateRefusal: string | null;
    /** The ends typed (null: the fields show the axis as it is; an end not typed keeps the axis's own, exactly). */
    scaleDraft: { min?: string; max?: string } | null;
    scaleRefusal: string | null;
}

let editors = 0;

/**
 * A pen's source is applied explicitly. Other settings show at once: colour, how it is shown
 * (with its bars or state colours), its name, unit and format, its plot, axis and place in the
 * list, its limits and, for a calculated pen, its expression.
 */
export class PenEditor extends React.Component<PenEditorProps, PenEditorState> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    state: PenEditorState = { sourceDirty: false, stateRefusal: null, scaleDraft: null, scaleRefusal: null };
    /** Its own ids: two charts on a page may edit a pen of the same id. */
    private readonly uid = `pcu-pened-${++editors}`;

    /** A state's colour set, or taken away (undefined), by the one rule a saved chart keeps (withStateColor). */
    private stateColor(st: NonNullable<PenRow['states']>[number], color: string | undefined) {
        const r = withStateColor(this.props.row.pen.stateColors, st, color);
        if ('refusal' in r) {
            this.setState({ stateRefusal: r.refusal });
            return;
        }
        if (this.state.stateRefusal) this.setState({ stateRefusal: null });
        this.props.onChange({ stateColors: r.stateColors });
    }

    componentDidUpdate(prev: PenEditorProps) {
        if (prev.row.pen.id !== this.props.row.pen.id && (this.state.sourceDirty || this.state.stateRefusal || this.state.scaleDraft || this.state.scaleRefusal)) {
            this.setState({ sourceDirty: false, stateRefusal: null, scaleDraft: null, scaleRefusal: null });
        }
    }

    /** The scale fields as typed: applied as the focus leaves the two of them or Enter is pressed, refused with why. */
    private applyScale(leaving = false) {
        const p = this.props;
        const draft = this.state.scaleDraft;
        if (!draft || !p.axis) return;
        const shown = this.scaleShown();
        // (An end typed as it is shown is no change, unless the field shows it rounded and the number typed is another:
        // 1 typed over a minimum of 1.0000001 shown as 1 sets 1.)
        const same = (end: 'min' | 'max') => {
            const typed = draft[end];
            return typed === undefined || (typed === shown[end] && (typed === '' || Number(typed) === p.axis![end]));
        };
        if (same('min') && same('max')) {
            this.setState({ scaleDraft: null, scaleRefusal: null });
            return;
        }
        // (An end not typed is the axis's own, not its six digits in the field.)
        const r = typedScale(draft.min ?? '', draft.max ?? '', p.axis);
        if ('refusal' in r) {
            const t = this.context;
            if (leaving) p.onDiscarded?.(t('Axis of {0} unchanged. {1}', p.row.name, t(r.refusal)));
            else this.setState({ scaleRefusal: r.refusal });
            return;
        }
        this.setState({ scaleDraft: null, scaleRefusal: null });
        p.onAxisScale(r.scale);
    }

    /** What the scale fields show when nothing is typed: a scale set by hand, else nothing (the range now in grey). */
    private scaleShown(): { min: string; max: string } {
        const a = this.props.axis;
        return a?.manual ? { min: scaleText(a.min), max: scaleText(a.max) } : { min: '', max: '' };
    }

    render() {
        const t = this.context;
        const p = this.props;
        const r = p.row;
        const id = r.pen.id;
        const lane = hasStateColours(r);
        const head = (
            <div className="pcu-pened__who" data-testid="pcu-pen-editor-who">
                {lane
                    ? <span className="pcu-pened__swatch" style={{ background: stateStripes(r.states!.map((s) => themedCss(s.color))) }} aria-hidden="true" />
                    : <span className="pcu-pened__swatch" style={{ background: r.pen.color }} aria-hidden="true" />}
                <span className="pcu-pened__text">
                    <span className="pcu-pened__name" data-testid="pcu-pen-editor-name">{r.name}{r.unit && <span className="pcu-tree__unit"> {r.unit}</span>}</span>
                    {r.source !== r.name && !derived(r.pen) && <span className="pcu-pened__src" title={r.source}><bdi>{r.source}</bdi></span>}
                    {/* (A calculated pen's expression where a tag pen shows its path: "= Line1/Flow / 60".) */}
                    {derived(r.pen) && r.source !== r.name && (
                        <span className="pcu-pened__src pcu-pened__src--calc" data-testid="pcu-pen-editor-src" title={r.source}>= {r.source.replace(/^(Calculated|Condition): /, '')}</span>
                    )}
                    {r.error
                        ? <span className="pcu-error pcu-pened__stat" data-testid="pcu-pen-editor-stat">{r.error}</span>
                        : <span className="pcu-pened__stat" data-testid="pcu-pen-editor-stat">{penStat(r, t)}</span>}
                </span>
            </div>
        );
        const limits = this.renderLimits();
        // Keyboard navigation can close or switch the editor without a blur on the scale fields.
        const leave = (dir?: -1 | 1) => {
            if (this.state.sourceDirty) p.onDiscarded?.(t('Source unchanged for {0}.', r.name));
            this.applyScale(true);
            if (dir) p.onStep(dir);
            else p.onClose();
        };
        return (
            <EditorSheet title={t('Pen settings')} box={p.box} onClose={() => leave()} testId="pcu-pen-editor" head={head}
                nav={{ index: p.index, count: p.count, noun: 'pen', onPrev: () => leave(-1), onNext: () => leave(1) }}
                returnFocus={(opener) => {
                    // Back to the pen now edited, where the editor was opened from: its row or legend entry.
                    const root = opener?.closest('.pcu');
                    if (opener?.closest('.pcu-legend')) return root?.querySelector<HTMLElement>(`.pcu-legend [data-testid=pcu-legend-edit][data-id="${id}"]`)
                        ?? root?.querySelector<HTMLElement>(`.pcu-legend [data-testid=pcu-legend-item][data-id="${id}"]`);
                    if (opener?.closest('.pcu-panel')) return root?.querySelector<HTMLElement>(`[data-testid=pcu-pen][data-id="${id}"] .pcu-pen__name`);
                    return opener;
                }}
                footer={<>
                    <button type="button" className="pcu-btn pcu-btn--quiet-danger pcu-pened__action" data-testid="pcu-pen-editor-remove" onClick={p.onRemove}>{t('Remove from chart')}</button>
                    <span className="pcu-spacer" />
                    {!this.state.sourceDirty && <span className="pcu-muted pcu-small pcu-flush pcu-sheet__cue" data-testid="pcu-pen-editor-cue">
                        {t('Style changes show at once.')}</span>}
                    <button type="button" className="pcu-btn pcu-btn--primary pcu-pened__action" data-testid="pcu-pen-editor-done" onClick={() => leave()}>
                        {this.state.sourceDirty ? t('Discard edit') : t('Done')}</button>
                </>}>
                {!derived(r.pen) && <PenSource key={id} row={r} pens={p.pens} bindings={p.bindings}
                    checkPath={p.checkPath} onSource={p.onSource} onDirty={(sourceDirty) => this.setState({ sourceDirty })} />}
                <SheetSection title={t('Appearance')}>
                    <div className="pcu-pened__pair">
                        {!lane && (
                            <label className="pcu-pened__field pcu-pened__field--color">{t('Colour')}
                                <span className="pcu-pened__color">
                                    <input type="color" value={toHex(r.pen.color)} data-testid="pcu-pen-editor-color"
                                        onChange={(e) => p.onChange({ color: e.target.value })} />
                                    <span className="pcu-mono pcu-small">{toHex(r.pen.color)}</span>
                                </span>
                            </label>
                        )}
                        <label className="pcu-pened__field pcu-pened__shown">
                            <span className="pcu-check"><input type="checkbox" checked={r.pen.visible} data-testid="pcu-pen-editor-visible"
                                onChange={(e) => p.onChange({ visible: e.target.checked })} /> {t('Shown on the chart')}</span>
                        </label>
                    </div>
                    <label className="pcu-pened__field">{t('Show as')}
                        <select className="pcu-input" value={r.showAs ?? (r.discrete ? 'lane' : 'line')} data-testid="pcu-pen-show-as"
                            onChange={(e) => p.onChange(showAsPatch(e.target.value as ShowAs, r.pen.kind))}>
                            {SHOW_AS.map((o) => <option key={o.value} value={o.value}>{t(o.label)}</option>)}
                        </select></label>
                    {r.showAs === 'bar' && this.renderBars()}
                    {hasLineSettings(r) && this.renderLine()}
                    {/* A step lane's states, each with its colour: set here for this chart, or as the configuration or binding says. */}
                    {lane && (
                        <fieldset className="pcu-states" data-testid="pcu-pen-states">
                            <legend>{t('State colours')}</legend>
                            {r.states!.map((st) => (
                                <div key={st.key} className="pcu-states__row">
                                    <input type="color" value={st.color} aria-label={t('Colour of {0}', st.label)} data-testid="pcu-state-color"
                                        onChange={(e) => this.stateColor(st, e.target.value)} />
                                    <span className="pcu-states__name">{st.label}</span>
                                    {st.own && <button type="button" className="pcu-link" title={t('Back to the configuration\'s or the automatic colour')}
                                        onClick={() => this.stateColor(st, undefined)}>{t('Reset')}</button>}
                                </div>
                            ))}
                            {this.state.stateRefusal && <p className="pcu-error" role="alert" data-testid="pcu-state-refusal">{t(this.state.stateRefusal)}</p>}
                        </fieldset>
                    )}
                </SheetSection>
                <SheetSection title={t('Label')}>
                    <label className="pcu-pened__field">{t('Name')}
                        <input className="pcu-input" value={r.pen.name ?? ''} placeholder={r.name} data-testid="pcu-pen-editor-name-input"
                            onChange={(e) => p.onChange({ name: e.target.value || undefined })} /></label>
                    <div className="pcu-pened__pair">
                        <label className="pcu-pened__field">{t('Unit')}
                            <input className="pcu-input" value={r.pen.unit ?? ''} placeholder={r.unit || t('None')} data-testid="pcu-pen-editor-unit"
                                onChange={(e) => p.onChange({ unit: e.target.value || undefined })} /></label>
                        <label className="pcu-pened__field">{t('Number format')}
                            <input className="pcu-input pcu-mono" value={r.pen.format ?? ''} placeholder={r.format || '#,##0.##'} spellCheck={false}
                                data-testid="pcu-pen-editor-format" onChange={(e) => p.onChange({ format: e.target.value || undefined })} /></label>
                    </div>
                    <p className="pcu-pened__help">{t('Left empty, the pen keeps its own (shown in grey).')}</p>
                </SheetSection>
                <SheetSection title={t('Place')}>
                    <div className="pcu-pened__pair">
                        {!r.discrete && (
                            <label className="pcu-pened__field">{t('Plot')}
                                <select className="pcu-input" value={r.plot || 1} data-testid="pcu-pen-plot"
                                    onChange={(e) => p.onPlot(parseInt(e.target.value, 10))}>
                                    {Array.from({ length: Math.max(1, p.plotCount) }, (_, k) => <option key={k + 1} value={k + 1}>{t('Plot')} {k + 1}</option>)}
                                    <option value={Math.max(1, p.plotCount) + 1} disabled={!!p.newPlotRefusal}>{t('New plot below')}</option>
                                </select>
                                {p.newPlotRefusal && <span className="pcu-pened__help" data-testid="pcu-pen-plot-full">{t(p.newPlotRefusal)}</span>}</label>
                        )}
                        <label className="pcu-pened__field">{t('Axis')}
                            <select className="pcu-input" value={r.pen.axis} data-testid="pcu-pen-axis"
                                onChange={(e) => p.onChange({ axis: e.target.value as AxisSide })}>
                                <option value="auto">{t('Automatic')}</option><option value="left">{t('Left')}</option><option value="right">{t('Right')}</option>
                            </select></label>
                    </div>
                    {p.axis && this.renderScale(p.axis)}
                    <div className="pcu-pened__order">
                        <span className="pcu-pened__label">{t('In the legend')}</span>
                        <button type="button" className="pcu-btn" disabled={p.index === 0} data-testid="pcu-pen-up" onClick={() => p.onMove(-1)}>{t('Move up')}</button>
                        <button type="button" className="pcu-btn" disabled={p.index === p.count - 1} data-testid="pcu-pen-down" onClick={() => p.onMove(1)}>{t('Move down')}</button>
                    </div>
                </SheetSection>
                {limits && <SheetSection title={t('Limits')} testId="pcu-pen-limits">{limits}</SheetSection>}
                {derived(r.pen) && (
                    <SheetSection title={t(r.pen.kind === 'cond' ? 'Condition' : 'Calculation')}>
                        {/* (Its pens by name: the stored expression names them by id.) */}
                        <code className="pcu-pened__expr" data-testid="pcu-pen-editor-expr">{r.source.replace(/^(Calculated|Condition): /, '')}</code>
                        <button type="button" className="pcu-btn" data-testid="pcu-pen-editor-expression" onClick={p.onEditExpression}>
                            {t(r.pen.kind === 'cond' ? 'Edit the condition…' : 'Edit the expression…')}</button>
                    </SheetSection>
                )}
            </EditorSheet>
        );
    }

    /**
     * A line's width and dash. Its dash left Automatic is solid, or dashed and dotted for the second
     * and third pen of one colour, so colour is never the only cue (state.penDash).
     */
    private renderLine(): React.ReactNode {
        const t = this.context;
        const p = this.props;
        const pen = p.row.pen;
        return (
            <div className="pcu-pened__pair" data-testid="pcu-pen-line">
                <label className="pcu-pened__field">{t('Line width')}
                    <select className="pcu-input" value={pen.width ?? DEFAULT_LINE_WIDTH} data-testid="pcu-pen-width"
                        onChange={(e) => {
                            const w = parseInt(e.target.value, 10);
                            p.onChange({ width: w === DEFAULT_LINE_WIDTH ? undefined : w });
                        }}>
                        {LINE_WIDTHS.map((w) => <option key={w} value={w}>{t(LINE_WIDTH_WORDS[w])} ({w} px)</option>)}
                    </select></label>
                <label className="pcu-pened__field">{t('Dash')}
                    <select className="pcu-input" value={pen.dash ?? 'auto'} data-testid="pcu-pen-dash"
                        onChange={(e) => p.onChange({ dash: e.target.value === 'auto' ? undefined : e.target.value as PenDash })}>
                        <option value="auto">{t('Automatic')}</option>
                        {PEN_DASHES.map((d) => <option key={d} value={d}>{t(d[0].toUpperCase() + d.slice(1))}</option>)}
                    </select></label>
            </div>
        );
    }

    /**
     * The pen's axis typed: Min and Max (empty while the axis is automatic, its range now in grey),
     * applied once the focus leaves both fields or on Enter, and Automatic to give the axis back its own range.
     */
    private renderScale(axis: NonNullable<PenEditorProps['axis']>): React.ReactNode {
        const t = this.context;
        const shown = this.scaleShown();
        const draft = this.state.scaleDraft ?? {};
        const refusalId = `${this.uid}-scale-refusal`;
        const field = (end: 'min' | 'max', label: string) => (
            <label className="pcu-pened__field">{label}
                <input className="pcu-input pcu-mono" inputMode="decimal" spellCheck={false} value={draft[end] ?? shown[end]}
                    placeholder={scaleText(axis[end])} data-testid={`pcu-pen-scale-${end}`}
                    aria-invalid={!!this.state.scaleRefusal || undefined}
                    {...(this.state.scaleRefusal ? { 'aria-describedby': refusalId } : {})}
                    onChange={(e) => this.setState({ scaleDraft: { ...draft, [end]: e.target.value } })}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            this.applyScale();
                        }
                    }} /></label>
        );
        const others = axis.pens - 1;
        return (
            <div className="pcu-pened__scale" data-testid="pcu-pen-scale">
                {/* (Applied as the focus leaves both fields: Min typed above the old Max is not refused before Max is.) */}
                <div className="pcu-pened__pair" onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) this.applyScale();
                }}>
                    {field('min', t('Axis min'))}
                    {field('max', t('Axis max'))}
                </div>
                {this.state.scaleRefusal && <p className="pcu-error" role="alert" id={refusalId} data-testid="pcu-pen-scale-refusal">{t(this.state.scaleRefusal)}</p>}
                <p className="pcu-pened__help" data-testid="pcu-pen-scale-help">
                    {t(axis.manual ? 'Set by hand' : 'Automatic')}: {axis.unit ? t('the axis of {0}', axis.unit) : t('the axis')}
                    {others > 0 && (others === 1 ? t(', with one other pen on it') : t(', with {0} other pens on it', others))}.
                    {' '}{t('One end left empty keeps where it is.')}
                    {axis.manual && <> <button type="button" className="pcu-link" data-testid="pcu-pen-scale-auto"
                        onClick={() => {
                            this.setState({ scaleDraft: null, scaleRefusal: null });
                            this.props.onAxisScale(null);
                        }}>{t('Automatic')}</button></>}
                </p>
            </div>
        );
    }

    /**
     * The pen's limits (HiHi, Hi, Lo, LoLo), between Place and Calculation. None for a step lane:
     * its states have no levels.
     */
    private renderLimits(): React.ReactNode {
        const t = this.context;
        const p = this.props;
        const r = p.row;
        if (r.discrete) return null;
        return <LimitsEditor key={r.pen.id} pen={r.pen} kind={r.pen.kind} source={p.limitSource} resolved={p.limits} format={r.format || undefined}
            unit={r.unit} onChange={p.onChange} onShown={p.onLimitsShown} notApplied={p.limitsNotApplied} inPast={p.limitsInPast}
            onDiscarded={(why) => p.onDiscarded?.(t('Limits of {0} not changed: {1}.', r.name, why))} pens={p.limitPens} dragScope={p.dragScope} />;
    }

    /**
     * A pen shown as bars: one bar per so many minutes, hours, ... (or Automatic: a bar per point
     * as the chart reads the pen), and what each bar is of the values stored in its period.
     */
    private renderBars() {
        const t = this.context;
        const p = this.props;
        const r = p.row;
        const spec = r.pen.bars;
        const set = (next: Partial<BarSpec> | null) => p.onChange({
            bars: next === null ? undefined : { ...(spec ?? startBars(next.unit ?? 'hour', next.every ?? 1)), ...next }
        });
        // (Bars per period are read from a tag's history; a bound or calculated pen has bars per point.)
        if (r.pen.kind !== 'tag') return null;
        const help = barsHelp(spec, r.unit, p.tz);
        return (
            <fieldset className="pcu-bars" data-testid="pcu-pen-bars">
                <legend>{t('Bars')}</legend>
                <label htmlFor={`${this.uid}-bars-unit`}>{t('One bar per')}</label>
                <span className="pcu-bars__per">
                    {spec && <input className="pcu-input pcu-bars__every" type="number" min={1} max={MAX_EVERY[spec.unit]} value={spec.every}
                        aria-label={t('How many per bar')} data-testid="pcu-bars-every"
                        onChange={(e) => {
                            const n = Math.round(Number(e.target.value));
                            if (Number.isFinite(n) && n >= 1 && n <= MAX_EVERY[spec.unit]) set({ every: n });
                        }} />}
                    <select id={`${this.uid}-bars-unit`} className="pcu-input" value={spec?.unit ?? 'auto'} data-testid="pcu-bars-unit"
                        onChange={(e) => set(e.target.value === 'auto' ? null
                            : { unit: e.target.value as BarUnit, every: everyFor(e.target.value as BarUnit, spec?.every ?? 1) })}>
                        <option value="auto">{t('Automatic')}</option>
                        {BAR_UNITS.map((u) => <option key={u} value={u}>{t(spec?.every === 1 ? u : unitChoice(u))}</option>)}
                    </select>
                </span>
                <span className="pcu-bars__label">{t('Each bar is')}</span>
                {spec ? (
                    <select className="pcu-input" value={spec.value} aria-label={t('Each bar is')} data-testid="pcu-bars-value"
                        onChange={(e) => set({ value: e.target.value as BarValue })}>
                        {barValueChoices(r.unit).map((c) => <option key={c.value} value={c.value}>{t(c.label)}</option>)}
                    </select>
                ) : <span className="pcu-bars__auto">{t('the average of its slice')}</span>}
                <p className="pcu-bars__help" data-testid="pcu-bars-help">{spec ? help : t(help)}</p>
            </fieldset>
        );
    }
}
