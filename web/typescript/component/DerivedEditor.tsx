import * as React from 'react';
import { Translate, Translation } from './translation';
import { PEN_DRAG } from './penDrag';
import { EditorBox } from '../chart/editor';
import { FUNCTIONS, OPERATORS, renameReference } from '../chart/expr';
import { inputNameOk, MAX_INPUTS, PenInput } from '../chart/state';
import { EditorSheet } from './Sheet';

/** What the editor of a calculated pen or a condition makes. */
export interface DerivedDraft {
    name: string;
    /** A calculated pen's unit; empty: none. */
    unit: string;
    expr: string;
    inputs: PenInput[];
    /** A condition: periods shorter than this are left out, and gaps shorter than this bridged (ms). */
    minMs: number;
    bridgeMs: number;
}

/** A pen of the chart an input can be, as the editor shows it. */
export interface InputChoice {
    id: string;
    /** As the legend names it. */
    name: string;
    color: string;
    unit?: string;
    /** Where it comes from (a tag's path, a binding, an expression). */
    source?: string;
    kind: string;
    visible: boolean;
    /** It uses the pen being edited (also through others): it cannot be one of its inputs. */
    cycles: boolean;
}

/** What the expression gives over the chart's data now: a reading to show, or why it cannot be worked out. */
export type DraftCheck = { ok: true; text: string; note?: string } | { ok: false; error: string };

interface Props {
    kind: 'calc' | 'cond';
    editing: boolean;
    /** The chart's other pens. */
    pens: InputChoice[];
    initial: DerivedDraft;
    /** The name an input of this pen is called by, none of `taken`. */
    nameFor(penId: string, taken: string[]): string;
    check(d: DerivedDraft): DraftCheck;
    /** What the check is worked out over (the chart's data): a new one works it out again. */
    dataKey: unknown;
    /** The unit its expression gives from its inputs' units ('' for none known). */
    unitOf(d: DerivedDraft): string;
    box: EditorBox;
    backLabel?: string;
    onToggleVisible(penId: string): void;
    onSubmit(d: DerivedDraft): void;
    onClose(): void;
}

interface State extends DerivedDraft {
    /** The unit followed the expression, not typed. */
    autoUnit: boolean;
    /** An input whose name is being typed: its text as typed (applied once it is a name an input may have). */
    naming: { index: number; text: string } | null;
    /** Over the expression with something to drop. */
    dropping: boolean;
    /** Why an input could not be added (it uses this pen). */
    refusal: Parameters<Translate> | null;
    /** A condition's durations as typed, with the unit picked (kept while a number is half typed). */
    typedMs: Record<'minMs' | 'bridgeMs', { n: string; unit: string }>;
}

/** A stored reference by pen id, as a pen row dragged from the Pens tab drops it: {#p3}. */
const ID_REF = /\{\s*#([a-z]{1,8}\d{1,30})\s*\}/g;

/** The units a condition's durations are typed in. */
const DURATION_UNITS: Array<{ key: string; ms: number; label: string }> = [
    { key: 's', ms: 1000, label: 's' }, { key: 'min', ms: 60_000, label: 'min' }, { key: 'h', ms: 3_600_000, label: 'h' }];

function durationParts(ms: number): { n: string; unit: string } {
    if (ms <= 0) return { n: '0', unit: 'min' };
    const u = [...DURATION_UNITS].reverse().find((x) => ms % x.ms === 0) ?? DURATION_UNITS[0];
    return { n: String(ms / u.ms), unit: u.key };
}

/** Ready-made starts, filled in with the inputs' names: what an expression of each kind looks like. */
const STARTS: Record<'calc' | 'cond', Array<{ label: string; expr: (a: string, b: string) => string; inputs: number }>> = {
    calc: [
        { label: 'Rate per hour', expr: (a) => `derivative({${a}}, 3600)`, inputs: 1 },
        { label: 'Change per point', expr: (a) => `delta({${a}})`, inputs: 1 },
        { label: 'Scale and offset', expr: (a) => `{${a}} * 1 + 0`, inputs: 1 },
        { label: 'Sum', expr: (a, b) => `{${a}} + {${b}}`, inputs: 2 },
        { label: 'Difference', expr: (a, b) => `{${a}} - {${b}}`, inputs: 2 },
        { label: 'Setpoint line', expr: () => '50', inputs: 0 }
    ],
    cond: [
        { label: 'Above a value', expr: (a) => `{${a}} > 80`, inputs: 1 },
        { label: 'Equals a state', expr: (a) => `{${a}} = "Running"`, inputs: 1 },
        { label: 'Between two values', expr: (a) => `{${a}} >= 20 && {${a}} <= 40`, inputs: 1 },
        { label: 'Both true', expr: (a, b) => `{${a}} > 0 && {${b}} > 0`, inputs: 2 }
    ]
};

/**
 * The editor of a calculated pen or a condition: its name, its inputs (any of the chart's other
 * pens, each with the name its expression calls it by), its expression in Ignition's expression
 * language with a reference of what it can use, and what it gives over the chart's data now. An
 * input, or a pen row from the Pens tab, dragged into the expression is put in where it is dropped;
 * a click on an input puts it in at the cursor.
 */
export class DerivedEditor extends React.Component<Props, State> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    private expr = React.createRef<HTMLTextAreaElement>();
    /** Where the cursor was in the expression when it last had the focus. */
    private caret: [number, number] | null = null;

    constructor(props: Props) {
        super(props);
        this.state = { ...props.initial, autoUnit: !props.initial.unit, naming: null, dropping: false, refusal: null,
            typedMs: { minMs: durationParts(props.initial.minMs), bridgeMs: durationParts(props.initial.bridgeMs) } };
    }

    private draft(s: State = this.state): DerivedDraft {
        return { name: s.name, unit: s.unit, expr: s.expr, inputs: s.inputs, minMs: s.minMs, bridgeMs: s.bridgeMs };
    }

    /** A change of the expression or the inputs, with the unit following unless one was typed. */
    private change(patch: Partial<DerivedDraft>) {
        this.setState((s) => {
            const next = { ...s, ...patch, refusal: null };
            return this.props.kind === 'calc' && s.autoUnit ? { ...next, unit: this.props.unitOf(this.draft(next)) } : next;
        });
    }

    /** The pen as an input (its name; added with a new name when it is not one yet), or why it cannot be one. */
    private inputFor(penId: string, inputs: PenInput[]): { name: string; inputs: PenInput[] } | { refusal: Parameters<Translate> } {
        const there = inputs.find((i) => i.pen === penId);
        if (there) return { name: there.name, inputs };
        const pen = this.props.pens.find((p) => p.id === penId);
        if (!pen) return { refusal: ['That pen is not on this chart.'] };
        if (pen.cycles) return { refusal: [this.props.kind === 'cond'
            ? '{0} uses this condition: it cannot be one of its inputs too.'
            : '{0} uses this pen: it cannot be one of its inputs too.', pen.name] };
        if (inputs.length >= MAX_INPUTS) return { refusal: ['At most {0} inputs.', MAX_INPUTS] };
        const name = this.props.nameFor(penId, inputs.map((i) => i.name));
        return { name, inputs: [...inputs, { pen: penId, name }] };
    }

    private addInput(penId: string) {
        const r = this.inputFor(penId, this.state.inputs);
        if ('refusal' in r) this.setState({ refusal: r.refusal });
        else this.change({ inputs: r.inputs });
    }

    /** Text put in the expression at the cursor (or where it was last), the cursor after it. */
    private insert(text: string) {
        const el = this.expr.current;
        const [a, b] = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : this.caret ?? [this.state.expr.length, this.state.expr.length];
        const expr = this.state.expr.slice(0, a) + text + this.state.expr.slice(b);
        this.change({ expr });
        const at = a + text.length;
        requestAnimationFrame(() => {
            const t = this.expr.current;
            if (!t) return;
            t.focus();
            t.setSelectionRange(at, at);
            this.caret = [at, at];
        });
    }

    /**
     * The expression as typed or dropped: a pen dropped from the Pens tab comes as {#id}, which is
     * that pen's input by its name (made an input first when it is not one).
     */
    private typed(expr: string) {
        let inputs = this.state.inputs;
        let refusal: State['refusal'] = null;
        const out = expr.replace(ID_REF, (_all: string, id: string) => {
            const r = this.inputFor(id, inputs);
            if ('refusal' in r) {
                refusal = r.refusal;
                return '';
            }
            inputs = r.inputs;
            return `{${r.name}}`;
        });
        this.change({ expr: out, inputs });
        if (refusal) this.setState({ refusal });
    }

    private renameInput(index: number, text: string) {
        const was = this.state.inputs[index];
        const name = text.trim();
        const clash = this.state.inputs.some((i, k) => k !== index && i.name.toLowerCase() === name.toLowerCase());
        if (!was || !inputNameOk(name) || clash) {
            this.setState({ naming: { index, text } });
            return;
        }
        // (Renaming an input renames it in the expression.)
        const inputs = this.state.inputs.map((i, k) => (k === index ? { ...i, name } : i));
        this.setState({ naming: null });
        this.change({ inputs, expr: renameReference(this.state.expr, was.name, name) });
    }

    private start(i: number) {
        const st = STARTS[this.props.kind][i];
        let inputs = this.state.inputs;
        // (A start of two pens with one input takes the first other pen as the second.)
        while (inputs.length < st.inputs) {
            const next = this.props.pens.find((p) => !p.cycles && !inputs.some((x) => x.pen === p.id));
            if (!next) break;
            const r = this.inputFor(next.id, inputs);
            if ('refusal' in r) break;
            inputs = r.inputs;
        }
        const a = inputs[0]?.name ?? 'A';
        const b = inputs[1]?.name ?? a;
        this.change({ inputs, expr: st.expr(a, b) });
    }

    private checkCache: { key: string; data: unknown; value: DraftCheck } | null = null;

    /** The check of a draft, worked out again only for another draft or other data (it may go over millions of values). */
    private checked(d: DerivedDraft): DraftCheck {
        const key = JSON.stringify([d.expr, d.inputs, d.minMs, d.bridgeMs, d.unit, this.props.kind]);
        const c = this.checkCache;
        if (c && c.key === key && c.data === this.props.dataKey) return c.value;
        const value = this.props.check(d);
        this.checkCache = { key, data: this.props.dataKey, value };
        return value;
    }

    private submit = () => {
        const d = this.draft();
        if (!this.blocked(d)) this.props.onSubmit({ ...d, name: d.name.trim(), unit: d.unit.trim(), expr: d.expr.trim() });
    };

    /** Why it cannot be added or applied yet, else null. */
    private blocked(d: DerivedDraft): string | null {
        if (!d.expr.trim()) return this.props.kind === 'cond' ? 'Write when the condition is true.' : 'Write an expression.';
        if (this.state.naming) return 'An input name is not one an input may have.';
        const c = this.checked(d);
        if (!c.ok) return c.error;
        if (!d.name.trim()) return this.props.kind === 'cond' ? 'Name the condition to add it.' : 'Name the pen to add it.';
        return null;
    }

    private renderInputs() {
        const t = this.context;
        const s = this.state;
        const p = this.props;
        const pen = (id: string) => p.pens.find((x) => x.id === id);
        const free = p.pens.filter((x) => !s.inputs.some((i) => i.pen === x.id));
        return (
            <div className="pcu-form__row pcu-derived__inputs" data-testid="pcu-derived-inputs">
                <span className="pcu-derived__label" id="pcu-derived-inputs-label">{t('Inputs')}
                    <span className="pcu-muted pcu-small"> · {t('drag one into the expression, or click it; a pen from the Pens tab can be dragged in too')}</span></span>
                {s.inputs.length === 0 && <p className="pcu-muted pcu-small" data-testid="pcu-derived-noinputs">
                    {t(p.kind === 'cond' ? 'None yet: add the pens the condition looks at.' : 'None: a calculation of numbers alone is a constant, such as a setpoint line.')}</p>}
                <ul className="pcu-derived__list" aria-labelledby="pcu-derived-inputs-label">
                    {s.inputs.map((inp, k) => {
                        const src = pen(inp.pen);
                        const naming = s.naming?.index === k ? s.naming.text : null;
                        return (
                            <li key={inp.pen} className="pcu-derived__input" data-testid="pcu-derived-input" data-pen={inp.pen}>
                                <span className="pcu-derived__swatch" style={{ background: src?.color ?? 'var(--pcu-line)' }} aria-hidden="true" />
                                <button type="button" className="pcu-derived__pen" draggable data-testid="pcu-derived-insert"
                                    title={`${src?.source ?? src?.name ?? t('Removed from the chart')}\n${t('Click to put {0} in at the cursor, or drag it into the expression', `{${inp.name}}`)}`}
                                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', `{${inp.name}}`); e.dataTransfer.effectAllowed = 'copy'; }}
                                    onClick={() => this.insert(`{${inp.name}}`)}>
                                    <span className="pcu-derived__grip" aria-hidden="true">⠿</span>
                                    <span className="pcu-derived__penname">{src ? src.name : t('(no longer on the chart)')}</span>
                                </button>
                                <input className={`pcu-input pcu-mono pcu-derived__ref${naming !== null ? ' pcu-invalid' : ''}`} value={naming ?? inp.name}
                                    aria-label={src ? t('Name of {0} in the expression', src.name) : t('Name of the input in the expression')} data-testid="pcu-derived-ref"
                                    title={t('The name the expression calls it by, in braces. Renaming it renames it in the expression.')}
                                    onChange={(e) => this.renameInput(k, e.target.value)} />
                                {src && src.kind !== 'cond' && (
                                    <button type="button" className={`pcu-icon pcu-derived__eye${src.visible ? '' : ' pcu-derived__eye--off'}`}
                                        aria-pressed={src.visible} data-testid="pcu-derived-visible"
                                        aria-label={t(src.visible ? 'Hide {0} on the chart (it is still read)' : 'Show {0} on the chart', src.name)}
                                        title={t(src.visible ? 'Shown on the chart: click to hide it (it is still read for this one)' : 'Hidden: read only as an input. Click to show it')}
                                        onClick={() => p.onToggleVisible(inp.pen)}>{src.visible ? EYE : EYE_OFF}</button>
                                )}
                                <button type="button" className="pcu-icon" aria-label={t('Remove the input {0}', inp.name)} data-testid="pcu-derived-remove"
                                    title={t('Remove this input (the expression keeps its name until you change it)')}
                                    onClick={() => this.change({ inputs: s.inputs.filter((_, j) => j !== k) })}>×</button>
                            </li>
                        );
                    })}
                </ul>
                {free.length > 0 && s.inputs.length < MAX_INPUTS && (
                    <select className="pcu-input" value="" data-testid="pcu-derived-add" aria-label={t('Add an input')}
                        onChange={(e) => { if (e.target.value) this.addInput(e.target.value); }}>
                        <option value="">+ {t('Add an input from the chart\'s pens…')}</option>
                        {free.map((x) => <option key={x.id} value={x.id} disabled={x.cycles}>
                            {x.name}{x.unit ? ` (${x.unit})` : ''}{x.kind === 'cond' && ` (${t('condition: 1 inside, 0 outside')})`}{x.cycles && `, ${t('uses this one')}`}</option>)}
                    </select>
                )}
                {s.refusal && <div className="pcu-error" role="alert" data-testid="pcu-derived-refusal">{t(...s.refusal)}</div>}
            </div>
        );
    }

    private renderReference() {
        const t = this.context;
        const row = (f: { name: string; signature: string; does: string; example: string }) => (
            <tr key={f.name}>
                <td><button type="button" className="pcu-link pcu-mono" title={t('Put {0} in at the cursor', `${f.name}( )`)}
                    onClick={() => this.insert(`${f.name}()`)}>{f.signature}</button></td>
                <td>{t(f.does)}<br /><code className="pcu-derived__example">{f.example}</code></td>
            </tr>
        );
        const all = [...FUNCTIONS.values()];
        return (
            <details className="pcu-derived__help" data-testid="pcu-derived-ref-help">
                <summary>{t('Functions and operators')}</summary>
                <p className="pcu-small">{t('Ignition\'s expression language. Name an input in braces: {0}.', `{${this.state.inputs[0]?.name ?? 'Flow'}}`)}</p>
                <table className="pcu-derived__table">
                    <tbody>
                        {OPERATORS.map((o) => <tr key={o.ops}><td><code>{o.ops}</code></td><td>{t(o.does)}</td></tr>)}
                    </tbody>
                </table>
                <h5 className="pcu-derived__h">{t('Ignition\'s functions')}</h5>
                <table className="pcu-derived__table"><tbody>{all.filter((f) => f.from === 'ignition').map(row)}</tbody></table>
                <h5 className="pcu-derived__h">{t('Trend functions')} <span className="pcu-muted">{t('(PowerChart Ultra\'s own: Ignition has none)')}</span></h5>
                <table className="pcu-derived__table"><tbody>{all.filter((f) => f.from === 'trend').map(row)}</tbody></table>
                <p className="pcu-small pcu-muted">{t('Over aggregated data each point is a slice\'s average (and its lowest and highest '
                    + 'value where the expression keeps their order): zoom in for raw values.')}</p>
            </details>
        );
    }

    private renderDuration(label: string, after: string, key: 'minMs' | 'bridgeMs', testId: string) {
        const t = this.context;
        const parts = this.state.typedMs[key];
        const set = (n: string, unit: string) => {
            const u = DURATION_UNITS.find((x) => x.key === unit) ?? DURATION_UNITS[1];
            const v = Number(n);
            this.setState((st) => ({ typedMs: { ...st.typedMs, [key]: { n, unit: u.key } } }));
            this.change({ [key]: n.trim() && Number.isFinite(v) && v > 0 ? Math.round(v * u.ms) : 0 } as Partial<DerivedDraft>);
        };
        return (
            <label className="pcu-derived__duration">{t(label)}
                <span className="pcu-derived__durrow">
                    <input className="pcu-input" type="number" min={0} step="any" value={parts.n} data-testid={testId}
                        onChange={(e) => set(e.target.value, parts.unit)} />
                    <select className="pcu-input" value={parts.unit} aria-label={t('{0}: unit', t(label))} onChange={(e) => set(parts.n, e.target.value)}>
                        {DURATION_UNITS.map((u) => <option key={u.key} value={u.key}>{t(u.label)}</option>)}
                    </select>
                    <span className="pcu-muted pcu-small">{t(after)}</span>
                </span>
            </label>
        );
    }

    render() {
        const t = this.context;
        const p = this.props;
        const s = this.state;
        const cond = p.kind === 'cond';
        const d = this.draft();
        const check = s.expr.trim() ? this.checked(d) : null;
        const blocked = this.blocked(d);
        const title = p.editing ? (cond ? 'Condition' : 'Calculated pen') : (cond ? 'Add a condition' : 'Add a calculated pen');
        return (
            <EditorSheet title={t(title)} box={p.box} onClose={p.onClose}
                backLabel={p.backLabel} testId="pcu-derived-editor"
                returnFocus={(opener) => opener ?? document.querySelector<HTMLElement>('[data-testid=pcu-add-menu]')}
                footer={<>
                    <button type="button" className="pcu-btn" onClick={p.onClose}>{t('Cancel')}</button>
                    <span className="pcu-spacer" />
                    {blocked && s.expr.trim() && check?.ok && <span className="pcu-muted pcu-small" data-testid="pcu-derived-blocked">{t(blocked)}</span>}
                    <button type="button" className="pcu-btn pcu-btn--primary" disabled={!!blocked} data-testid="pcu-dialog-ok" onClick={this.submit}>
                        {t(p.editing ? 'Apply' : 'Add')}</button>
                </>}>
                <p className="pcu-small pcu-derived__intro">{t(cond
                    ? 'A condition marks the periods where its expression is true, such as a pump running or a temperature above 80: a lane at the top of the chart, and Chain View and Capsule Time to look at those periods alone.'
                    : 'A calculated pen is a value worked out from other pens on the chart, with Ignition\'s expression language.')}</p>
                <label className="pcu-form__row">{t('Name')}
                    <input className="pcu-input" value={s.name} placeholder={t(cond ? 'Pump running' : 'Flow in l/s')} data-testid="pcu-derived-name"
                        onChange={(e) => this.setState({ name: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter') this.submit(); }} />
                </label>
                {this.renderInputs()}
                <div className="pcu-form__row">
                    <label htmlFor="pcu-derived-expr" className="pcu-derived__label">{t(cond ? 'True when' : 'Expression')}
                        <span className="pcu-muted pcu-small"> · {t('Ignition expression language')}</span></label>
                    <textarea id="pcu-derived-expr" ref={this.expr} className={`pcu-input pcu-mono${s.dropping ? ' pcu-derived__drop' : ''}`} rows={3}
                        value={s.expr} data-testid="pcu-derived-expr" spellCheck={false}
                        placeholder={cond ? `{${s.inputs[0]?.name ?? 'Status'}} = "Running"` : `{${s.inputs[0]?.name ?? 'Flow'}} * 1000 / 3600`}
                        onSelect={(e) => { this.caret = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]; }}
                        onDragOver={(e) => { if (!s.dropping) this.setState({ dropping: true }); if (e.dataTransfer.types.includes(PEN_DRAG)) e.preventDefault(); }}
                        onDragLeave={() => this.setState({ dropping: false })}
                        onDrop={() => this.setState({ dropping: false })}
                        onChange={(e) => this.typed(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) this.submit(); }} />
                    <div className="pcu-chips" role="group" aria-label={t('Start from')}>
                        <span className="pcu-muted pcu-small">{t('Start from')}:</span>
                        {STARTS[p.kind].map((st, i) => (
                            <button key={st.label} type="button" className="pcu-chip" data-testid={`pcu-derived-start-${i}`}
                                disabled={st.inputs > 0 && !s.inputs.length && !p.pens.some((x) => !x.cycles)}
                                onClick={() => this.start(i)}>{t(st.label)}</button>
                        ))}
                    </div>
                    <div className={`pcu-derived__result${check && !check.ok ? ' pcu-derived__result--error' : ''}`} role="status" data-testid="pcu-derived-result">
                        {!check ? <span className="pcu-muted">{t('What it gives over the chart\'s data shows here.')}</span>
                            : check.ok ? <><span className="pcu-derived__ok" aria-hidden="true">✓</span> {check.text}
                                {check.note && <span className="pcu-muted"> · {check.note}</span>}</>
                                : <><span aria-hidden="true">⚠</span> {check.error}</>}
                    </div>
                </div>
                {this.renderReference()}
                {cond ? (
                    <div className="pcu-row pcu-derived__durations">
                        {this.renderDuration('Shorter than', 'left out', 'minMs', 'pcu-derived-min')}
                        {this.renderDuration('Gaps under', 'bridged', 'bridgeMs', 'pcu-derived-bridge')}
                    </div>
                ) : (
                    <label className="pcu-form__row">{t('Unit')}
                        <input className="pcu-input pcu-derived__unit" value={s.unit} data-testid="pcu-derived-unit"
                            placeholder={s.autoUnit ? t('none from its inputs') : ''}
                            onChange={(e) => this.setState({ unit: e.target.value, autoUnit: !e.target.value })} />
                    </label>
                )}
            </EditorSheet>
        );
    }
}

const EYE = <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" fill="none" stroke="currentColor" strokeWidth="1.3" /><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>;
const EYE_OFF = <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" fill="none" stroke="currentColor" strokeWidth="1.3" opacity="0.45" /><path d="M2.5 13.5l11-11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
