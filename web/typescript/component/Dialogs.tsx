import * as React from 'react';
import { CALC_PRESETS } from '../chart/calc';
import { formatLong } from '../chart/format';

interface ModalProps {
    title: string;
    onClose(): void;
    children: React.ReactNode;
    footer: React.ReactNode;
    testId?: string;
}

/** A modal dialog inside the component: Escape closes it, the first field gets focus. */
export class Modal extends React.Component<ModalProps> {
    private box: HTMLDivElement | null = null;

    componentDidMount(): void {
        const first = this.box?.querySelector<HTMLElement>('input, select, textarea, button');
        first?.focus();
    }

    render() {
        return (
            <div className="pcu-modal" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) this.props.onClose(); }}
                onKeyDown={(e) => { if (e.key === 'Escape') this.props.onClose(); }}>
                <div className="pcu-modal__box" role="dialog" aria-modal="true" aria-label={this.props.title}
                    data-testid={this.props.testId} ref={(el) => { this.box = el; }}>
                    <h3 className="pcu-modal__title">{this.props.title}</h3>
                    <div className="pcu-modal__body">{this.props.children}</div>
                    <div className="pcu-modal__footer">{this.props.footer}</div>
                </div>
            </div>
        );
    }
}

export type SaveMode = 'save' | 'copy' | 'rename' | 'share';

export interface SaveValues {
    title: string;
    folder: string;
    visibility: 'private' | 'everyone' | 'roles';
    roles: string[];
}

interface SaveProps {
    mode: SaveMode;
    initial: SaveValues;
    canShare: boolean;
    folders: string[];
    roleSuggestions: string[];
    busy: boolean;
    error: string | null;
    onSubmit(v: SaveValues): void;
    onClose(): void;
}

interface SaveState {
    title: string;
    folder: string;
    visibility: SaveValues['visibility'];
    roles: string;
}

const TITLES: Record<SaveMode, string> = { save: 'Save chart', copy: 'Save a copy', rename: 'Rename chart', share: 'Share chart' };

export class SaveDialog extends React.Component<SaveProps, SaveState> {
    constructor(props: SaveProps) {
        super(props);
        this.state = {
            title: props.initial.title,
            folder: props.initial.folder,
            visibility: props.initial.visibility,
            roles: props.initial.roles.join(', ')
        };
    }

    private submit = () => {
        const roles = this.state.roles.split(',').map((r) => r.trim()).filter(Boolean);
        this.props.onSubmit({ title: this.state.title, folder: this.state.folder, visibility: this.state.visibility, roles });
    };

    render() {
        const { mode, canShare } = this.props;
        const s = this.state;
        const showTitle = mode !== 'share';
        const showShare = mode !== 'rename';
        const invalid = (showTitle && !s.title.trim()) || (s.visibility === 'roles' && !s.roles.trim());
        return (
            <Modal title={TITLES[mode]} onClose={this.props.onClose} testId="pcu-save-dialog" footer={<>
                <button type="button" className="pcu-btn" onClick={this.props.onClose}>Cancel</button>
                <button type="button" className="pcu-btn pcu-btn--primary" disabled={invalid || this.props.busy}
                    data-testid="pcu-dialog-ok" onClick={this.submit}>{this.props.busy ? 'Saving…' : mode === 'share' ? 'Apply' : 'Save'}</button>
            </>}>
                <form onSubmit={(e) => { e.preventDefault(); if (!invalid) this.submit(); }}>
                    {showTitle && (
                        <>
                            <label className="pcu-form__row">Title
                                <input className="pcu-input" value={s.title} maxLength={200} data-testid="pcu-dialog-title"
                                    onChange={(e) => this.setState({ title: e.target.value })} /></label>
                            <label className="pcu-form__row">Folder
                                <input className="pcu-input" value={s.folder} maxLength={200} list="pcu-folders" placeholder="Optional, such as Line 1/Pumps"
                                    data-testid="pcu-dialog-folder" onChange={(e) => this.setState({ folder: e.target.value })} />
                                <datalist id="pcu-folders">{this.props.folders.map((f) => <option key={f} value={f} />)}</datalist>
                            </label>
                        </>
                    )}
                    {showShare && (
                        <fieldset className="pcu-form__row pcu-fieldset">
                            <legend>Who can open it</legend>
                            <label className="pcu-check"><input type="radio" name="vis" checked={s.visibility === 'private'}
                                data-testid="pcu-vis-private" onChange={() => this.setState({ visibility: 'private' })} /> Only me (and admins)</label>
                            <label className="pcu-check"><input type="radio" name="vis" checked={s.visibility === 'everyone'} disabled={!canShare}
                                data-testid="pcu-vis-everyone" onChange={() => this.setState({ visibility: 'everyone' })} /> Everyone, signed in or not</label>
                            <label className="pcu-check"><input type="radio" name="vis" checked={s.visibility === 'roles'} disabled={!canShare}
                                data-testid="pcu-vis-roles" onChange={() => this.setState({ visibility: 'roles' })} /> Users with these roles</label>
                            {s.visibility === 'roles' && (
                                <input className="pcu-input" value={s.roles} placeholder="Engineer, Operator" list="pcu-roles"
                                    data-testid="pcu-dialog-roles" onChange={(e) => this.setState({ roles: e.target.value })} />
                            )}
                            <datalist id="pcu-roles">{this.props.roleSuggestions.map((r) => <option key={r} value={r} />)}</datalist>
                            {!canShare && <p className="pcu-muted">You may save private charts only.</p>}
                        </fieldset>
                    )}
                    {this.props.error && <div className="pcu-error" role="alert">{this.props.error}</div>}
                    <button type="submit" hidden />
                </form>
            </Modal>
        );
    }
}

export function ConfirmDialog(props: { title: string; text: string; ok: string; busy: boolean; error: string | null;
    onOk(): void; onClose(): void }) {
    return (
        <Modal title={props.title} onClose={props.onClose} testId="pcu-confirm" footer={<>
            <button type="button" className="pcu-btn" onClick={props.onClose}>Cancel</button>
            <button type="button" className="pcu-btn pcu-btn--danger" disabled={props.busy} data-testid="pcu-dialog-ok"
                onClick={props.onOk}>{props.ok}</button>
        </>}>
            <p>{props.text}</p>
            {props.error && <div className="pcu-error" role="alert">{props.error}</div>}
        </Modal>
    );
}

export interface CalcValues {
    name: string;
    unit: string;
    expr: string;
}

interface CalcProps {
    pens: Array<{ id: string; name: string }>;
    initial: CalcValues;
    editing: boolean;
    validate(expr: string): string | null;
    onSubmit(v: CalcValues): void;
    onClose(): void;
}

interface CalcState extends CalcValues {
    a: string;
    b: string;
}

export class CalcDialog extends React.Component<CalcProps, CalcState> {
    constructor(props: CalcProps) {
        super(props);
        this.state = { ...props.initial, a: props.pens[0]?.id ?? '', b: props.pens[1]?.id ?? props.pens[0]?.id ?? '' };
    }

    private preset(i: number) {
        const p = CALC_PRESETS[i];
        const a = this.state.a;
        const b = this.state.b;
        const nameOf = (id: string) => this.props.pens.find((x) => x.id === id)?.name ?? id;
        this.setState({ expr: p.expr(a, b), name: this.state.name || `${p.label.split(' (')[0]} of ${nameOf(a)}${p.inputs > 1 ? ` and ${nameOf(b)}` : ''}` });
    }

    render() {
        const s = this.state;
        const error = s.expr.trim() ? this.props.validate(s.expr) : 'Write an expression or pick one below.';
        const select = (value: string, onChange: (v: string) => void, label: string) => (
            <label>{label} <select className="pcu-input" value={value} onChange={(e) => onChange(e.target.value)}>
                {this.props.pens.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
        );
        return (
            <Modal title={this.props.editing ? 'Calculated pen' : 'Add a calculated pen'} onClose={this.props.onClose} testId="pcu-calc-dialog"
                footer={<>
                    <button type="button" className="pcu-btn" onClick={this.props.onClose}>Cancel</button>
                    <button type="button" className="pcu-btn pcu-btn--primary" disabled={!!error || !s.name.trim()} data-testid="pcu-dialog-ok"
                        onClick={() => this.props.onSubmit({ name: s.name.trim(), unit: s.unit.trim(), expr: s.expr.trim() })}>
                        {this.props.editing ? 'Apply' : 'Add'}</button>
                </>}>
                {this.props.pens.length > 0 && (
                    <div className="pcu-form__row">
                        <div className="pcu-row">{select(s.a, (a) => this.setState({ a }), 'A')}{select(s.b, (b) => this.setState({ b }), 'B')}</div>
                        <div className="pcu-chips">
                            {CALC_PRESETS.map((p, i) => (
                                <button key={p.label} type="button" className="pcu-chip" data-testid={`pcu-calc-preset-${i}`}
                                    onClick={() => this.preset(i)}>{p.label}</button>
                            ))}
                        </div>
                    </div>
                )}
                <label className="pcu-form__row">Expression
                    <textarea className="pcu-input pcu-mono" rows={3} value={s.expr} data-testid="pcu-calc-expr"
                        onChange={(e) => this.setState({ expr: e.target.value })} /></label>
                <p className="pcu-muted pcu-small">Pens in braces by id, such as {'{p1}'}. Operators + - * / ^ and derivative(x), derivative(x, 3600),
                    delta(x), offset(x, k), scale(x, k), sum(...), avg(...), min(...), max(...), abs(x).</p>
                {error && s.expr.trim() && <div className="pcu-error" role="alert">{error}</div>}
                <div className="pcu-row">
                    <label>Name <input className="pcu-input" value={s.name} data-testid="pcu-calc-name" onChange={(e) => this.setState({ name: e.target.value })} /></label>
                    <label>Unit <input className="pcu-input" value={s.unit} onChange={(e) => this.setState({ unit: e.target.value })} /></label>
                </div>
            </Modal>
        );
    }
}

export class NoteDialog extends React.Component<{ t: number; tz: string; onSubmit(text: string, color: string): void; onClose(): void },
    { text: string; color: string }> {
    state = { text: '', color: '#52514e' };

    render() {
        return (
            <Modal title="Add a note" onClose={this.props.onClose} testId="pcu-note-dialog" footer={<>
                <button type="button" className="pcu-btn" onClick={this.props.onClose}>Cancel</button>
                <button type="button" className="pcu-btn pcu-btn--primary" disabled={!this.state.text.trim()} data-testid="pcu-dialog-ok"
                    onClick={() => this.props.onSubmit(this.state.text.trim(), this.state.color)}>Add</button>
            </>}>
                <p className="pcu-muted">{formatLong(this.props.t, this.props.tz)}</p>
                <label className="pcu-form__row">Note
                    <input className="pcu-input" value={this.state.text} maxLength={300} data-testid="pcu-note-text"
                        onChange={(e) => this.setState({ text: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter' && this.state.text.trim()) this.props.onSubmit(this.state.text.trim(), this.state.color); }} />
                </label>
                <label className="pcu-form__row">Colour
                    <input type="color" value={this.state.color} onChange={(e) => this.setState({ color: e.target.value })} /></label>
            </Modal>
        );
    }
}
