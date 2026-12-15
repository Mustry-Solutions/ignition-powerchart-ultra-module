import * as React from 'react';
import { Translation } from './translation';
import { EditorBox } from '../chart/editor';
import { themedCss } from '../chart/ink';
import { MULTI_SHOW_AS, MultiField, MultiValues, Shared, shared } from '../chart/multiEdit';
import type { PenRow } from '../chart/penRows';
import { SHOW_AS } from '../chart/showAs';
import { AxisSide, LINE_WIDTHS, PEN_DASHES, PenDash } from '../chart/state';
import { LINE_WIDTH_WORDS } from './PenEditor';
import { EditorSheet, SheetSection } from './Sheet';
import { stateStripes, toHex } from './SidePanel';

export interface MultiPenEditorProps {
    /** The picked pens, in the chart's order. */
    rows: PenRow[];
    box: EditorBox;
    /** One setting changed: set on every picked pen it applies to (multiEdit.applyToPicked). */
    onChange<F extends MultiField>(field: F, value: MultiValues[F]): void;
    onClose(): void;
}

/** A select's value for a setting the pens differ in: an option no pen has, shown as Mixed. */
const MIXED = '';

/**
 * The settings of several pens at once (Editing 3 pens): Show as, colour, line width and dash, axis
 * and whether they are shown. A setting the pens differ in says Mixed; only a setting changed here
 * is set, on every picked pen it applies to, and each pen keeps every other setting as it has it.
 * Every change applies at once, as in a pen's own settings.
 */
export class MultiPenEditor extends React.Component<MultiPenEditorProps> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    private visible: HTMLInputElement | null = null;

    componentDidMount(): void {
        this.markMixed();
    }

    componentDidUpdate(): void {
        this.markMixed();
    }

    /** A checkbox for pens shown and hidden both shows neither (indeterminate, which only script sets). */
    private markMixed() {
        if (this.visible) this.visible.indeterminate = shared('visible', this.props.rows) === 'mixed';
    }

    render() {
        const t = this.context;
        const p = this.props;
        const rows = p.rows;
        const value = (s: Shared<string | number>): string => s && s !== 'mixed' ? String(s.value) : MIXED;
        const mixedOption = (s: Shared<unknown>) => s === 'mixed'
            ? <option value={MIXED} disabled>{t('Mixed')}</option> : null;
        const mixedNote = (s: Shared<unknown>, field: string) => s === 'mixed'
            ? <span className="pcu-multi__mixed" data-testid={`pcu-multi-mixed-${field}`}>{t('Mixed')}</span> : null;
        const showAs = shared('showAs', rows);
        const color = shared('color', rows);
        const width = shared('width', rows);
        const dash = shared('dash', rows);
        const axis = shared('axis', rows);
        const visible = shared('visible', rows);
        const head = (
            <div className="pcu-multi__who" data-testid="pcu-pens-editor-who">
                <ul className="pcu-multi__pens" aria-label={t('Pens being edited')}>
                    {rows.map((r) => (
                        <li key={r.pen.id} className="pcu-multi__pen" data-testid="pcu-pens-editor-pen" data-id={r.pen.id}>
                            <span className="pcu-pened__swatch" aria-hidden="true" style={{
                                background: r.discrete && r.states?.length ? stateStripes(r.states.map((s) => themedCss(s.color))) : r.pen.color }} />
                            <span className="pcu-multi__name">{r.name}</span>
                        </li>
                    ))}
                </ul>
                <p className="pcu-pened__help">{t('Only what you change here is set on every pen. Everything else stays as each pen has it.')}</p>
            </div>
        );
        return (
            <EditorSheet title={t('Editing {0} pens', rows.length)} box={p.box} onClose={p.onClose} testId="pcu-pens-editor" head={head}
                footer={<>
                    <span className="pcu-spacer" />
                    <span className="pcu-muted pcu-small pcu-flush pcu-sheet__cue">{t('Changes show on the chart at once.')}</span>
                    <button type="button" className="pcu-btn pcu-btn--primary" data-testid="pcu-pens-editor-done" onClick={p.onClose}>{t('Done')}</button>
                </>}>
                <SheetSection title={t('Appearance')}>
                    <div className="pcu-pened__pair">
                        {color && (
                            <label className="pcu-pened__field pcu-pened__field--color">{t('Colour')}
                                <span className="pcu-pened__color">
                                    <input type="color" value={color === 'mixed' ? '#888888' : toHex(color.value)} data-testid="pcu-pens-editor-color"
                                        onChange={(e) => p.onChange('color', e.target.value.toLowerCase())} />
                                    {color === 'mixed' ? mixedNote(color, 'color') : <span className="pcu-mono pcu-small">{toHex(color.value)}</span>}
                                </span>
                            </label>
                        )}
                        <label className="pcu-pened__field pcu-pened__shown">
                            <span className="pcu-check"><input type="checkbox" ref={(el) => { this.visible = el; }} data-testid="pcu-pens-editor-visible"
                                checked={visible !== 'mixed' && !!visible?.value} onChange={(e) => p.onChange('visible', e.target.checked)} />
                            {' '}{t('Shown on the chart')}{mixedNote(visible, 'visible')}</span>
                        </label>
                    </div>
                    {showAs && (
                        <label className="pcu-pened__field">{t('Show as')}
                            <select className="pcu-input" value={value(showAs)} data-testid="pcu-pens-show-as"
                                onChange={(e) => p.onChange('showAs', e.target.value as MultiValues['showAs'])}>
                                {mixedOption(showAs)}
                                {SHOW_AS.filter((o) => MULTI_SHOW_AS.includes(o.value)).map((o) => <option key={o.value} value={o.value}>{t(o.label)}</option>)}
                            </select></label>
                    )}
                    {(width || dash) && (
                        <div className="pcu-pened__pair">
                            {width && (
                                <label className="pcu-pened__field">{t('Line width')}
                                    <select className="pcu-input" value={value(width)} data-testid="pcu-pens-width"
                                        onChange={(e) => p.onChange('width', parseInt(e.target.value, 10))}>
                                        {mixedOption(width)}
                                        {LINE_WIDTHS.map((w) => <option key={w} value={w}>{t(LINE_WIDTH_WORDS[w])} ({w} px)</option>)}
                                    </select></label>
                            )}
                            {dash && (
                                <label className="pcu-pened__field">{t('Dash')}
                                    <select className="pcu-input" value={value(dash)} data-testid="pcu-pens-dash"
                                        onChange={(e) => p.onChange('dash', e.target.value as PenDash | 'auto')}>
                                        {mixedOption(dash)}
                                        <option value="auto">{t('Automatic')}</option>
                                        {PEN_DASHES.map((d) => <option key={d} value={d}>{t(d[0].toUpperCase() + d.slice(1))}</option>)}
                                    </select></label>
                            )}
                        </div>
                    )}
                    {rows.some((r) => r.discrete || r.pen.kind === 'cond') && (
                        <p className="pcu-pened__help" data-testid="pcu-pens-editor-lanes">{t('State lanes and conditions keep their own Show as, colour and axis.')}</p>
                    )}
                </SheetSection>
                {axis && (
                    <SheetSection title={t('Place')}>
                        <label className="pcu-pened__field">{t('Axis')}
                            <select className="pcu-input" value={value(axis)} data-testid="pcu-pens-axis"
                                onChange={(e) => p.onChange('axis', e.target.value as AxisSide)}>
                                {mixedOption(axis)}
                                <option value="auto">{t('Automatic')}</option><option value="left">{t('Left')}</option><option value="right">{t('Right')}</option>
                            </select></label>
                    </SheetSection>
                )}
            </EditorSheet>
        );
    }
}
