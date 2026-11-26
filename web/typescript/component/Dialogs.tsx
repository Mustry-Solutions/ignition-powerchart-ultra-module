import * as React from 'react';
import { CALC_PRESETS, unitOf } from '../chart/calc';
import { formatInput, fromInputValue } from '../chart/format';

interface ModalProps {
    title: string;
    onClose(): void;
    children: React.ReactNode;
    footer: React.ReactNode;
    testId?: string;
    /** A click beside the dialog closes it (only for dialogs with nothing to lose, such as a confirmation). */
    closeOnBackdrop?: boolean;
    /** Where the focus goes when the dialog closes, if what opened it is gone (a selector in the chart). */
    returnFocus?: string;
}

/** A modal dialog inside the component: Escape closes it, the first field gets focus. */
export class Modal extends React.Component<ModalProps> {
    private box: HTMLDivElement | null = null;
    /** What had the focus before: it gets it back when the dialog closes. */
    private opener: HTMLElement | null = null;

    /** The component the dialog belongs to: where the focus goes back to if its opener is gone. */
    private root: HTMLElement | null = null;

    componentDidMount(): void {
        this.opener = document.activeElement as HTMLElement | null;
        this.root = this.box?.closest<HTMLElement>('.pcu') ?? null;
        this.tabStops()[0]?.focus();
        document.addEventListener('focusin', this.keepFocus, true);
    }

    componentWillUnmount(): void {
        document.removeEventListener('focusin', this.keepFocus, true);
        // Back to what opened it; if that is gone (a menu item, the plot), the chart's first control.
        const root = this.root;
        const opener = this.opener;
        // (After the dialog's own change has drawn: Save replaces its button with Share.)
        window.setTimeout(() => {
            const back = opener && opener !== document.body && document.contains(opener) ? opener
                : (this.props.returnFocus ? root?.querySelector<HTMLElement>(this.props.returnFocus) : null)
                    ?? root?.querySelector<HTMLElement>('.pcu-toolbar button:not(:disabled)') ?? null;
            if (document.activeElement === document.body || !document.activeElement) back?.focus();
        }, 0);
    }

    /** What Tab stops at: one radio per group (the checked one), nothing disabled or hidden. */
    private tabStops(): HTMLElement[] {
        if (!this.box) return [];
        return Array.from(this.box.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], [tabindex="0"]'))
            .filter((x) => {
                const input = x as HTMLInputElement;
                if (input.disabled || x.offsetParent === null) return false;
                if (input.type === 'radio' && !input.checked) {
                    const group = this.box!.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${input.name}"]`);
                    return !Array.from(group).some((r) => r.checked);
                }
                return true;
            });
    }

    /** Focus that lands outside the open dialog (behind it) is brought back in. */
    private keepFocus = (e: FocusEvent) => {
        if (this.box && e.target instanceof Node && !this.box.contains(e.target)) this.tabStops()[0]?.focus();
    };

    /** Tab and Shift+Tab stay inside the dialog. */
    private trap = (e: React.KeyboardEvent) => {
        if (e.key !== 'Tab' || !this.box) return;
        const items = this.tabStops();
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
        else if (!e.shiftKey && (i === items.length - 1 || i < 0)) { e.preventDefault(); items[0].focus(); }
    };

    render() {
        return (
            <div className="pcu-modal" role="presentation"
                onPointerDown={(e) => { if (this.props.closeOnBackdrop && e.target === e.currentTarget) this.props.onClose(); }}
                // (A tap beside a dialog that stays open keeps the focus where it was, so Escape still works.)
                onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}
                onKeyDown={(e) => { if (e.key === 'Escape') this.props.onClose(); else this.trap(e); }}>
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
    /** Copies the chart's link (sharing: hand it to the people it is shared with). */
    onCopyLink?(): void;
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
    /** The chosen roles, shown as chips. */
    roles: string;
    /** A role being typed, not yet a chip (it counts when saving). */
    draft: string;
}

const TITLES: Record<SaveMode, string> = { save: 'Save chart', copy: 'Save a copy', rename: 'Rename chart', share: 'Share chart' };

export class SaveDialog extends React.Component<SaveProps, SaveState> {
    constructor(props: SaveProps) {
        super(props);
        this.state = {
            title: props.initial.title,
            folder: props.initial.folder,
            visibility: props.initial.visibility,
            roles: props.initial.roles.join(', '),
            draft: ''
        };
    }

    /** The chosen roles plus one still being typed. */
    private allRoles(): string[] {
        const split = (x: string) => x.split(',').map((r) => r.trim()).filter(Boolean);
        return [...new Set([...split(this.state.roles), ...split(this.state.draft)])];
    }

    /** The typed role becomes a chip (Enter or a comma). */
    private commitDraft(rest = '') {
        this.setState({ roles: this.allRoles().join(', '), draft: rest });
    }

    private submit = () => {
        this.props.onSubmit({ title: this.state.title, folder: this.state.folder, visibility: this.state.visibility, roles: this.allRoles() });
    };

    render() {
        const { mode, canShare } = this.props;
        const s = this.state;
        const showTitle = mode !== 'share';
        const showShare = mode !== 'rename';
        const invalid = (showTitle && !s.title.trim()) || (s.visibility === 'roles' && !this.allRoles().length);
        const sharingChanged = s.visibility !== this.props.initial.visibility || this.allRoles().join(', ') !== this.props.initial.roles.join(', ');
        return (
            <Modal title={TITLES[mode]} onClose={this.props.onClose} testId="pcu-save-dialog"
                returnFocus='[data-testid="pcu-share"], [data-testid="pcu-save"], [data-testid="pcu-title"]' footer={<>
                {mode === 'share' && this.props.onCopyLink && <button type="button" className="pcu-btn" data-testid="pcu-share-copy-link"
                    disabled={sharingChanged}
                    onClick={this.props.onCopyLink}
                    title={sharingChanged
                        ? 'Apply the new sharing first: the link opens the chart for whoever may then open it'
                        : 'The link opens the saved chart for everyone it is shared with'}>Copy link</button>}
                {mode === 'share' && this.props.onCopyLink && <span className="pcu-spacer" />}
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
                                <input className="pcu-input" value={s.draft} placeholder="Add a role, such as Engineer" list="pcu-roles"
                                    aria-label="Add a role" data-testid="pcu-dialog-roles"
                                    onChange={(e) => {
                                        const v = e.target.value;
                                        if (v.includes(',')) this.setState({ draft: v }, () => this.commitDraft(''));
                                        else this.setState({ draft: v });
                                    }}
                                    onKeyDown={(e) => { if (e.key === 'Enter' && s.draft.trim()) { e.preventDefault(); this.commitDraft(); } }}
                                    onBlur={() => { if (s.draft.trim()) this.commitDraft(); }} />
                            )}
                            {s.visibility === 'roles' && (() => {
                                // The user's own roles, one click each; several are separated by commas.
                                const chosen = s.roles.split(',').map((r) => r.trim()).filter(Boolean);
                                const left = this.props.roleSuggestions.filter((r) => !chosen.includes(r));
                                return (
                                    <div className="pcu-chips">
                                        {chosen.map((r) => (
                                            // (A chosen role shows as a chip too; its × takes it off.)
                                            <button key={`on-${r}`} type="button" className="pcu-chip pcu-chip--on" data-testid="pcu-role-chosen"
                                                aria-label={`Remove ${r}`} onClick={() => this.setState({ roles: chosen.filter((x) => x !== r).join(', ') })}>{r} ×</button>
                                        ))}
                                        {left.map((r) => (
                                            <button key={r} type="button" className="pcu-chip" data-testid="pcu-role-chip"
                                                onClick={() => this.setState({ roles: [...chosen, r].join(', ') })}>+ {r}</button>
                                        ))}
                                        {!this.allRoles().length && <span className="pcu-muted pcu-small" data-testid="pcu-roles-needed">Name at least one role to share with.</span>}
                                    </div>
                                );
                            })()}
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
        <Modal title={props.title} onClose={props.onClose} testId="pcu-confirm" closeOnBackdrop footer={<>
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
    pens: Array<{ id: string; name: string; unit?: string; discrete?: boolean }>;
    initial: CalcValues;
    editing: boolean;
    validate(expr: string): string | null;
    onSubmit(v: CalcValues): void;
    onClose(): void;
}

interface CalcState extends CalcValues {
    a: string;
    b: string;
    /** The preset that named the pen, while the name was not typed: the name follows the pens' names as they load. */
    autoName: { preset: number; a: string; b: string } | null;
    /** The unit was filled in from the pen, not typed. */
    autoUnit?: boolean;
}

export class CalcDialog extends React.Component<CalcProps, CalcState> {
    constructor(props: CalcProps) {
        super(props);
        this.state = { ...props.initial, a: props.pens[0]?.id ?? '', b: props.pens[1]?.id ?? props.pens[0]?.id ?? '', autoName: null };
    }

    private autoName(n: NonNullable<CalcState['autoName']>): string {
        const p = CALC_PRESETS[n.preset];
        const nameOf = (id: string) => this.props.pens.find((x) => x.id === id)?.name ?? id;
        return `${p.label.split(' (')[0]} of ${nameOf(n.a)}${p.inputs > 1 ? ` and ${nameOf(n.b)}` : ''}`;
    }

    private preset(i: number) {
        const p = CALC_PRESETS[i];
        const a = this.state.a;
        const b = this.state.b;
        const typed = !!this.state.name && !this.state.autoName;
        // The result's unit follows its pen (a rate per second or hour), unless one was typed.
        // Two pens in different units have no unit in common: left empty for the user to fill in.
        const src = this.props.pens.find((x) => x.id === a)?.unit ?? '';
        const other = this.props.pens.find((x) => x.id === b)?.unit ?? '';
        const mixed = p.inputs > 1 && src !== other;
        const unit = this.state.unit.trim() && !this.state.autoUnit ? this.state.unit : mixed ? '' : p.unit ? p.unit(src) : src;
        this.setState({ expr: p.expr(a, b), autoName: typed ? null : { preset: i, a, b }, unit, autoUnit: true });
    }

    render() {
        const s = { ...this.state, name: this.state.autoName ? this.autoName(this.state.autoName) : this.state.name };
        const error = s.expr.trim() ? this.props.validate(s.expr) : 'Write an expression or pick one below.';
        const select = (value: string, onChange: (v: string) => void, label: string) => (
            <label>{label} <select className="pcu-input" value={value} onChange={(e) => onChange(e.target.value)}>
                {this.props.pens.map((p) => <option key={p.id} value={p.id}>{p.name}{p.discrete ? ' (step lane)' : ''} {'{'}{p.id}{'}'}</option>)}
            </select></label>
        );
        return (
            <Modal title={this.props.editing ? 'Calculated pen' : 'Add a calculated pen'} onClose={this.props.onClose} testId="pcu-calc-dialog"
                footer={<>
                    <button type="button" className="pcu-btn" onClick={this.props.onClose}>Cancel</button>
                    {!error && !s.name.trim() && <span className="pcu-muted pcu-small" data-testid="pcu-calc-name-needed">Name the pen to add it.</span>}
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
                        // (A name made from a preset no longer fits a changed expression.)
                        onChange={(e) => {
                            // A typed expression's unit follows from its pens, unless a unit was typed.
                            const expr = e.target.value;
                            const auto = this.state.autoUnit || !this.state.unit.trim();
                            this.setState({ expr, autoName: null, name: this.state.autoName ? '' : this.state.name,
                                unit: auto ? unitOf(expr, (ref) => (this.props.pens.find((x) => x.id === ref) ?? this.props.pens.find((x) => x.name === ref))?.unit)
                                    : this.state.unit, autoUnit: auto });
                        }} /></label>
                <p className="pcu-muted pcu-small">Pens in braces by id, such as {'{p1}'}. Operators + - * / ^ and derivative(x), derivative(x, 3600),
                    delta(x), offset(x, k), scale(x, k), sum(...), avg(...), min(...), max(...), abs(x).</p>
                {error && s.expr.trim() && <div className="pcu-error" role="alert">{error}</div>}
                {(() => {
                    // Adding, subtracting, averaging or comparing pens of different units gives a number with no unit:
                    // every pen the expression names, as typed, not only A and B.
                    const ids = [...new Set([...s.expr.matchAll(/\{#?([A-Za-z0-9_-]+)\}/g)].map((m) => m[1]))];
                    const used = ids.map((id) => this.props.pens.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x);
                    const units = [...new Set(used.map((x) => x.unit ?? ''))];
                    if (units.length < 2 || !/\b(sum|avg|min|max)\(|[+-]/.test(s.expr.replace(/\{[^}]*\}/g, ''))) return null;
                    return <div className="pcu-warning pcu-small" role="status" data-testid="pcu-calc-units">
                        These pens have different units ({used.map((x) => `${x.name}: ${x.unit || 'none'}`).join(', ')}): a sum, difference,
                        average, minimum or maximum of them has no single unit.</div>;
                })()}
                <div className="pcu-row">
                    <label>Name <input className="pcu-input" value={s.name} placeholder="Name the pen" data-testid="pcu-calc-name" onChange={(e) => this.setState({ name: e.target.value, autoName: null })}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !error && s.name.trim()) this.props.onSubmit({ name: s.name.trim(), unit: s.unit.trim(), expr: s.expr.trim() }); }} /></label>
                    <label>Unit <input className="pcu-input" value={s.unit} data-testid="pcu-calc-unit" onChange={(e) => this.setState({ unit: e.target.value, autoUnit: false })} /></label>
                </div>
            </Modal>
        );
    }
}

export interface NotePen {
    id: string;
    name: string;
    color: string;
    path: string;
}

export interface NoteValues {
    penId: string | null;
    text: string;
    time: number;
    endTime: number | null;
    color: string;
}

interface NoteProps {
    t: number;
    endTime: number | null;
    text: string;
    tz: string;
    /** Tag pens the note can be put on (their historians keep it); none: the note stays with the chart. */
    pens: NotePen[];
    /** Why the note stays with the chart (no tag pen, or the user may not store notes). */
    hint?: string;
    penId: string | null;
    editing: boolean;
    busy?: boolean;
    error?: string | null;
    onSubmit(v: NoteValues): void;
    onDelete?(): void;
    onClose(): void;
}

interface NoteState {
    text: string;
    penId: string | null;
    start: string;
    end: string;
    color: string;
    confirmDelete: boolean;
}

/**
 * A note at a time on a pen. On a tag pen it is an annotation in the pen's historian, the same
 * record system.historian.storeAnnotations writes, so every chart and script sees it. With an
 * end it marks a period. Without a tag pen it stays with this chart.
 */
export class NoteDialog extends React.Component<NoteProps, NoteState> {
    constructor(props: NoteProps) {
        super(props);
        this.state = { text: props.text, penId: props.penId, start: formatInput(props.t, props.tz),
            end: props.endTime ? formatInput(props.endTime, props.tz) : '', color: '#52514e', confirmDelete: false };
    }

    private values(): NoteValues | string {
        const s = this.state;
        const time = fromInputValue(s.start, this.props.tz);
        if (time === null) return 'The time is not a date and time (YYYY-MM-DD HH:mm:ss).';
        let endTime: number | null = null;
        if (s.end.trim()) {
            endTime = fromInputValue(s.end, this.props.tz);
            if (endTime === null) return 'The end is not a date and time (YYYY-MM-DD HH:mm:ss).';
            if (endTime <= time) return 'The end comes after the time.';
        }
        if (!s.text.trim()) return 'Write the note.';
        return { penId: s.penId, text: s.text.trim(), time, endTime, color: s.color };
    }

    render() {
        const p = this.props;
        const s = this.state;
        const v = this.values();
        const problem = typeof v === 'string' && (s.text.trim() || v !== 'Write the note.') ? v : null;
        const pen = p.pens.find((x) => x.id === s.penId);
        const submit = () => { if (typeof v !== 'string' && !p.busy) p.onSubmit(v); };
        return (
            <Modal title={p.editing ? 'Edit note' : 'Add a note'} onClose={p.onClose} testId="pcu-note-dialog" returnFocus='[data-testid="pcu-note"]' footer={<>
                {p.onDelete && (s.confirmDelete
                    ? <button type="button" className="pcu-btn pcu-btn--danger" data-testid="pcu-note-delete-confirm" disabled={p.busy}
                        onClick={p.onDelete}>Delete this note</button>
                    : <button type="button" className="pcu-btn" data-testid="pcu-note-delete" onClick={() => this.setState({ confirmDelete: true })}>Delete…</button>)}
                <span className="pcu-spacer" />
                <button type="button" className="pcu-btn" onClick={p.onClose}>Cancel</button>
                <button type="button" className="pcu-btn pcu-btn--primary" disabled={typeof v === 'string' || p.busy} data-testid="pcu-dialog-ok"
                    onClick={submit}>{p.busy ? 'Saving…' : p.editing ? 'Save' : 'Add'}</button>
            </>}>
                <label className="pcu-form__row">Note
                    <textarea className="pcu-input" value={s.text} maxLength={1000} rows={3} data-testid="pcu-note-text" autoFocus
                        onChange={(e) => this.setState({ text: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
                </label>
                <div className="pcu-row">
                    <label>Time <input className="pcu-input pcu-mono" value={s.start} data-testid="pcu-note-time" spellCheck={false}
                        onChange={(e) => this.setState({ start: e.target.value })} /></label>
                    <label>Until (optional) <input className="pcu-input pcu-mono" value={s.end} placeholder="for a period" data-testid="pcu-note-end"
                        spellCheck={false} onChange={(e) => this.setState({ end: e.target.value })} /></label>
                </div>
                {/* (Under the times it is about, not alone at the foot of the dialog.) */}
                <p className="pcu-muted pcu-small pcu-flush pcu-note-tz">{p.tz}, 24-hour clock.</p>
                {p.pens.length > 0 ? (
                    <label className="pcu-form__row">On pen
                        <select className="pcu-input" value={s.penId ?? ''} disabled={p.editing} data-testid="pcu-note-pen"
                            onChange={(e) => this.setState({ penId: e.target.value || null })}>
                            {p.pens.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                        <span className="pcu-muted pcu-small" hidden={!pen}>
                            {pen ? `Stored in the historian of ${pen.path}: every chart and script that reads its annotations sees it.`
                                : ''}</span>
                    </label>
                ) : (
                    <>
                        <p className="pcu-muted pcu-small" data-testid="pcu-note-local">{p.hint ?? 'No tag pen to put it on: the note is kept with this chart.'}</p>
                        <label className="pcu-form__row">Colour
                            <input type="color" value={s.color} onChange={(e) => this.setState({ color: e.target.value })} /></label>
                    </>
                )}
                {problem && <div className="pcu-error" role="alert">{problem}</div>}
                {p.error && <div className="pcu-error" role="alert" data-testid="pcu-note-error">{p.error}</div>}
            </Modal>
        );
    }
}
