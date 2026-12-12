import * as React from 'react';
import { PEN_DRAG, penDropped, setPenDrag } from './penDrag';
import {
    checkLimitChange, conflictMarks, conflictWords, formatLimit, LimitConflict, LIMIT_CSS, LIMIT_LEVELS, LIMIT_NAMES, LimitDraw, LimitLevel, limitConflicts, LimitSource, PenLimits,
    readLimitInput, ResolvedLimits, resolveLimits, typedConflicts
} from '../chart/limits';
import { PenKind, PenState } from '../chart/state';

export interface LimitsEditorProps {
    pen: PenState;
    kind: PenKind;
    /** What the tag or binding offers (undefined while a tag's info is still being read). */
    source?: LimitSource;
    /** The limits as drawn now, or null when off. */
    resolved: ResolvedLimits | null;
    /** The pen's number format and unit, for the values the source gives. */
    format?: string;
    unit: string;
    onChange(patch: Partial<PenState>): void;
    /** The limits were switched on: read the tag's again now. */
    onShown(): void;
    /**
     * The chart's range does not reach now: levels read from the tag are its setpoints now, which
     * need not be what applied then (the plot and the x-trace call them current).
     */
    inPast?: boolean;
    /** Why the limits are not drawn on the pen as it is drawn now (bars of a count or a sum per period), if so. */
    notApplied?: string;
    /** Limits typed out of order were left behind as the editor closed (the chart kept its last ones): says why. */
    onDiscarded?(why: string): void;
    /** The chart's pens, each with its last value shown, if any: those a level may follow, and the others marked why not (notFollowed). */
    pens?: LimitPen[];
    /** The chart this editor is of, so a pen dragged from another chart on the page is not taken for one of its own (penDrag.ts). */
    dragScope?: string;
}

/** A pen a level may follow, as the editor names it. */
export interface LimitPen {
    id: string;
    name: string;
    color: string;
    unit: string;
    latest?: number;
    /** Of another unit than the pen whose limits these are: a level does not follow it (limits.unitsAgree). */
    otherUnit?: boolean;
    /**
     * Shown as bars per period or as a step lane: a count, a sum or a state is no level of a value, so none follows it. A
     * condition gives periods, no value, and a pen's level does not follow the pen itself.
     */
    notLevel?: 'bars' | 'lane' | 'condition' | 'self';
}

/** Why a level does not follow a pen the chart has, or none when it may. */
export function notFollowed(x: LimitPen): string | null {
    return x.notLevel === 'self' ? 'a level does not follow its own pen' : x.notLevel === 'condition' ? 'a condition gives periods, no value'
        : x.otherUnit ? `its pen is in ${x.unit || 'no unit'}, another unit than this pen's`
        : x.notLevel === 'bars' ? 'its pen is shown as bars per period' : x.notLevel === 'lane' ? 'its pen is shown as a step lane' : null;
}

interface LimitsEditorState {
    /** What is typed in each level's field while it does not read as a number yet. */
    drafts: Partial<Record<LimitLevel, string>>;
    /**
     * The limits as typed while they are out of order (HiHi typed below Hi): not taken on by the
     * chart, which keeps its last limits on the plot and in the link until they are put right or
     * restored. Null when what is typed is what the chart has.
     */
    held: PenLimits | null;
    /** The levels changed in this editor, the latest last: in a conflict, the one changed last is marked. */
    edited: LimitLevel[];
    /** A pen dragged over a level's row: that level. */
    dropping?: LimitLevel | null;
    /** A pen dropped on a level that may not follow it, with why. */
    dropRefused?: { level: LimitLevel; text: string } | null;
    /** A pen picked to follow, waiting for the level it gives (keyboard and touch, where dragging is not). */
    picking?: string | null;
}

const DRAWS: Array<{ value: LimitDraw; label: string }> = [{ value: 'line', label: 'Lines' }, { value: 'band', label: 'Band' },
    { value: 'both', label: 'Both' }];

/**
 * A pen's limits in its settings: whether they are shown, how (lines, a band beyond them, or both),
 * and each level's value: typed, or left empty to take the tag's (or binding's), shown in grey with
 * where it comes from, which then follows the tag. A level can be switched off on its own. Every
 * change applies at once, except values typed out of order: those wait beside the fields, with the
 * chart's limits as they were, until they are put right or restored (closing drops them, and says so).
 */
export class LimitsEditor extends React.Component<LimitsEditorProps, LimitsEditorState> {
    state: LimitsEditorState = { drafts: {}, held: null, edited: [], dropping: null, picking: null };
    /** Editors made so far, for ids of this one's own (two charts on a page can edit pens of the same id). */
    private static made = 0;
    private readonly uid = `pcu-limits${++LimitsEditor.made}`;

    private set(next: PenLimits | undefined) {
        this.props.onChange({ limits: next });
    }

    /** The limits the chart has. */
    private kept(): PenLimits {
        return this.props.pen.limits && !this.props.pen.limits.off ? this.props.pen.limits : {};
    }

    /** The limits as the editor shows them: as typed while out of order, else the chart's. */
    private own(): PenLimits {
        return this.state.held ?? this.kept();
    }

    componentDidUpdate(prev: LimitsEditorProps) {
        // (The tag's levels changed while values out of order wait: they may be in order now.)
        if (this.state.held && prev.source !== this.props.source && JSON.stringify(prev.source) !== JSON.stringify(this.props.source)) {
            this.commit(this.state.held);
        }
    }

    componentWillUnmount() {
        if (!this.state.held) return;
        const { words } = this.conflicts();
        // (The same sentence as in the editor: "Hi 1,000,000,000.0 must be below HiHi 99.0".)
        if (words) this.props.onDiscarded?.(`${words}, so the chart keeps its last limits`);
    }

    private fmt(v: number): string {
        return formatLimit(v, this.props.format);
    }

    /**
     * The levels typed out of order (as typed, a field that does not read as a number left out), the
     * marks beside their fields, and the first conflict in words; nothing while they are in order.
     */
    private conflicts(): { held: LimitConflict[]; notes: Partial<Record<LimitLevel, string>>; words: string | null } {
        const p = this.props;
        const problems = this.problems();
        const resolved = this.state.held ? resolveLimits(this.state.held, p.source, p.kind === 'bound') ?? p.resolved : p.resolved;
        if (!resolved) return { held: [], notes: {}, words: null };
        const held = typedConflicts(resolved.levels.filter((l) => !problems[l.level]));
        const fmt = (v: number) => this.fmt(v);
        const notes = conflictMarks(held, this.state.edited, fmt);
        return { held, notes, words: held.length ? conflictWords(held[0], notes, fmt) : null };
    }

    /** Takes on the limits as typed, unless a typed level is out of order: then they wait (held). */
    private commit(next: PenLimits) {
        const { apply, held } = checkLimitChange(this.kept(), next, this.props.source, this.props.kind === 'bound');
        if (JSON.stringify(apply) !== JSON.stringify(this.kept())) this.set(apply);
        this.setState({ held });
    }

    /** Back to the limits the chart has: what is typed out of order is dropped. */
    private restore() {
        this.setState({ held: null, drafts: {}, edited: [] });
    }

    /** A level changed in the editor: the latest of them. */
    private touched(level: LimitLevel) {
        this.setState((s) => ({ edited: [...s.edited.filter((l) => l !== level), level] }));
    }

    private toggle(on: boolean) {
        const p = this.props;
        if (on) {
            // (A bound pen switched back on goes back to what its binding says.)
            const { off, ...rest } = p.pen.limits ?? {};
            void off;
            this.set(p.kind === 'bound' ? undefined : rest);
            p.onShown();
        } else {
            // (A bound pen keeps "off" against its binding's limits; any other pen simply has none.)
            this.set(p.kind === 'bound' ? { off: true } : undefined);
        }
        this.setState({ drafts: {}, held: null, edited: [] });
    }

    private patch(change: Partial<PenLimits>) {
        const next: PenLimits = { ...this.own(), ...change };
        for (const k of Object.keys(next) as Array<keyof PenLimits>) if (next[k] === undefined) delete next[k];
        this.commit(next);
    }

    private type(level: LimitLevel, text: string) {
        const { value } = readLimitInput(text);
        this.touched(level);
        if (text.trim() === '') {
            this.setState((s) => ({ drafts: { ...s.drafts, [level]: undefined } }));
            this.patch({ [level]: undefined });
        } else if (value !== undefined) {
            this.setState((s) => ({ drafts: { ...s.drafts, [level]: text } }));
            this.patch({ [level]: value });
        } else {
            // (A field that does not read as a number holds no value: the chart keeps the one it has
            // for that level, and the other fields are checked without it.)
            this.setState((s) => ({ drafts: { ...s.drafts, [level]: text } }));
            const kept = this.kept()[level];
            this.patch({ [level]: kept });
        }
    }

    /**
     * A level follows a pen from now on: its values over time, each held to the next (a typed value is
     * kept for when it stops). The chart hides that pen, which it would otherwise show twice.
     */
    private follow(level: LimitLevel, id: string) {
        this.setState({ dropRefused: null });
        if (!this.choices().some((x) => x.id === id)) return;
        this.touched(level);
        this.setState((s) => ({ drafts: { ...s.drafts, [level]: undefined }, picking: null, dropping: null }));
        const own = this.own();
        this.patch({ pens: { ...own.pens, [level]: id }, ...(own[level] === null ? { [level]: undefined } : {}) });
        // (The pick's buttons are gone: the focus goes to the level's own control, its ×.)
        this.focusLevel(level, '[data-testid=pcu-limit-unfollow]');
    }

    /** The focus on a level's control once the row is drawn anew (its field, or `inRow` in its row). */
    private focusLevel(level: LimitLevel, inRow?: string) {
        if (typeof requestAnimationFrame === 'undefined') return;
        requestAnimationFrame(() => {
            const el = document.getElementById(`${this.uid}-${level}`);
            const target = inRow ? el?.closest('[data-testid=pcu-limit-row]')?.querySelector<HTMLElement>(inRow) : el;
            target?.focus();
        });
    }

    /** A level stops following its pen: back to its typed value, or its source's. */
    private unfollow(level: LimitLevel) {
        const { [level]: _gone, ...rest } = this.own().pens ?? {};
        void _gone;
        this.touched(level);
        this.patch({ pens: Object.keys(rest).length ? rest : undefined });
        // (Its × is gone: the focus goes to the level's field.)
        this.focusLevel(level);
    }

    /** The pens a level may follow: of the same unit, or one of them without a unit. */
    private choices(): LimitPen[] {
        return (this.props.pens ?? []).filter((x) => !notFollowed(x));
    }

    /** The pens a level may follow, to drag onto a level or pick one for. */
    private renderPens(): React.ReactNode {
        const pens = this.choices();
        if (!pens.length) return null;
        const picking = pens.find((x) => x.id === this.state.picking);
        return (
            <div className="pcu-limits__follow" data-testid="pcu-limits-pens">
                <span className="pcu-pened__label" id={`${this.uid}-pens`}>From a pen</span>
                <span className="pcu-limits__muted">Drag a pen of this pen's unit onto a level (from here or the Pens tab), or pick one: the level then
                    follows its values over time, and the pen is hidden. A pen shown as bars per period or a step lane is none.</span>
                <ul className="pcu-limits__chips" aria-labelledby={`${this.uid}-pens`}>
                    {pens.map((x) => (
                        <li key={x.id}>
                            <button type="button" className={`pcu-derived__pen pcu-limits__chip${picking?.id === x.id ? ' pcu-limits__chip--on' : ''}`}
                                draggable data-testid="pcu-limits-penchip" data-pen={x.id} aria-expanded={picking?.id === x.id}
                                title={`${x.name}\nDrag onto a level, or click to pick the level it gives`}
                                onDragStart={(e) => { setPenDrag(e, this.props.dragScope ?? '', x.id); e.dataTransfer.effectAllowed = 'copy'; }}
                                onClick={() => this.setState((s) => ({ picking: s.picking === x.id ? null : x.id }))}>
                                <span className="pcu-derived__grip" aria-hidden="true">⠿</span>
                                <span className="pcu-limits__swatch" style={{ background: x.color }} aria-hidden="true" />
                                <span className="pcu-derived__penname">{x.name}</span>
                            </button>
                        </li>
                    ))}
                </ul>
                {picking && (
                    <div className="pcu-limits__pick" role="group" aria-label={`The level ${picking.name} gives`} data-testid="pcu-limits-pick">
                        <span className="pcu-limits__muted">{picking.name} gives:</span>
                        {LIMIT_LEVELS.map((l) => (
                            <button key={l} type="button" className="pcu-chip" data-testid={`pcu-limits-pick-${l}`}
                                aria-label={`${LIMIT_NAMES[l]} follows ${picking.name}`} onClick={() => this.follow(l, picking.id)}>{LIMIT_NAMES[l]}</button>
                        ))}
                        <button type="button" className="pcu-link pcu-small" onClick={() => this.setState({ picking: null })}>Cancel</button>
                    </div>
                )}
            </div>
        );
    }

    /** The levels whose field does not read as a number now, with why. */
    private problems(): Partial<Record<LimitLevel, string>> {
        const out: Partial<Record<LimitLevel, string>> = {};
        for (const l of LIMIT_LEVELS) {
            const d = this.state.drafts[l];
            const problem = d === undefined ? undefined : readLimitInput(d).problem;
            if (problem) out[l] = problem;
        }
        return out;
    }

    private sourceValue(level: LimitLevel): { value: number; from: string } | undefined {
        const p = this.props;
        const own = this.own();
        if (own.eng && p.source?.eng && (level === 'hihi' || level === 'lolo')) {
            return { value: level === 'hihi' ? p.source.eng.high : p.source.eng.low, from: level === 'hihi' ? 'engineering high' : 'engineering low' };
        }
        return p.source?.levels[level];
    }

    /** What keeps the limits from being whole: not drawn on the pen as it is drawn, or a tag with more alarms than were read. */
    private notes(): React.ReactNode {
        const p = this.props;
        return (
            <>
                {p.notApplied && <p className="pcu-pened__help pcu-limits__problem" role="status" data-testid="pcu-limits-notapplied">{p.notApplied}</p>}
                {p.kind === 'tag' && p.source?.truncated && (
                    <p className="pcu-pened__help pcu-limits__problem" role="status" data-testid="pcu-limits-truncated">
                        This tag has more alarms than are read for its limits (500): its levels come from the first 500 only.</p>
                )}
            </>
        );
    }

    render() {
        const p = this.props;
        const on = p.resolved !== null;
        const own = this.own();
        const sourceWord = p.kind === 'tag' ? 'the tag' : p.kind === 'bound' ? 'the binding' : '';
        const offered = LIMIT_LEVELS.filter((l) => p.source?.levels[l]);
        const fmt = (v: number) => this.fmt(v);
        const unit = p.unit ? ` ${p.unit}` : '';
        if (!on) {
            const hint = p.kind === 'calc' ? 'Type the levels you want to see against this pen.'
                : p.source === undefined && p.kind === 'tag' ? 'Reading the tag…'
                    : offered.length ? `${p.kind === 'tag' ? 'Its alarms give' : 'Its binding gives'} ${offered.map((l) =>
                        `${LIMIT_NAMES[l]} ${fmt(p.source!.levels[l]!.value)}`).join(', ')}${unit}.`
                        : p.kind === 'tag' && p.source?.eng ? `No alarm setpoints; its engineering range is ${fmt(p.source.eng.low)} to ${fmt(p.source.eng.high)}${unit}.`
                            : `${p.kind === 'tag' ? 'Its tag has no alarm setpoints' : 'Its binding passes none'}: type the levels you want.`;
            return (
                <div className="pcu-limits" data-testid="pcu-limits">
                    <label className="pcu-check pcu-limits__on"><input type="checkbox" checked={false} data-testid="pcu-limits-on"
                        onChange={(e) => this.toggle(e.target.checked)} /> Show limits</label>
                    <p className="pcu-pened__help" data-testid="pcu-limits-hint">{hint}</p>
                    {this.notes()}
                </div>
            );
        }
        const draw = p.resolved!.draw;
        // Every message from the values in the fields now: what is typed out of order as typed, the
        // chart's own limits as they are drawn, and a field that does not read as a number left out.
        const problems = this.problems();
        const resolvedShown = this.state.held ? resolveLimits(this.state.held, p.source, p.kind === 'bound') ?? p.resolved! : p.resolved!;
        const shown = { ...resolvedShown, levels: resolvedShown.levels.filter((l) => !problems[l.level]) };
        // (Typed values out of order: waiting, or come so with the chart from a link or a saved chart.)
        const { held, notes, words: firstWords } = this.conflicts();
        const unread = LIMIT_LEVELS.filter((l) => problems[l]);
        // (Out of order on the tag or in the binding itself: drawn as it is, and said.)
        const theirs = held.length ? null : limitConflicts(shown.levels)[0];
        return (
            <div className="pcu-limits" data-testid="pcu-limits">
                <label className="pcu-check pcu-limits__on"><input type="checkbox" checked data-testid="pcu-limits-on"
                    onChange={(e) => this.toggle(e.target.checked)} /> Show limits</label>
                {this.notes()}
                {p.kind === 'tag' && p.inPast && p.resolved!.levels.some((l) => !l.typed) && (
                    <p className="pcu-pened__help pcu-limits__current" role="note" data-testid="pcu-limits-current">
                        Levels from the tag are its setpoints now. This range reaches back more than an hour, so the chart calls
                        them current limits: they may not be what applied then. Type a level to give the one that did.</p>
                )}
                <div className="pcu-limits__draw" role="radiogroup" aria-label="Drawn as">
                    <span className="pcu-pened__label">Drawn as</span>
                    <span className="pcu-seg">
                        {DRAWS.map((d) => (
                            <button key={d.value} type="button" role="radio" aria-checked={draw === d.value}
                                className={`pcu-seg__item${draw === d.value ? ' pcu-seg__item--on' : ''}`} data-testid={`pcu-limits-draw-${d.value}`}
                                onClick={() => this.patch({ draw: d.value })}>
                                <DrawIcon draw={d.value} />{d.label}
                            </button>
                        ))}
                    </span>
                </div>
                <div className="pcu-limits__levels" role="group" aria-label="Levels">
                    {LIMIT_LEVELS.map((level) => {
                        const followsId = own.pens?.[level];
                        const follows = followsId ? p.pens?.find((x) => x.id === followsId) ?? null : undefined;
                        const typed = own[level];
                        const offLevel = typed === null;
                        const src = this.sourceValue(level);
                        const draft = this.state.drafts[level];
                        const problem = problems[level];
                        // (A field that does not read shows what was typed, not the value the chart kept.)
                        const value = draft ?? (typeof typed === 'number' ? String(typed) : '');
                        const bad = !!problem;
                        // (A level its source does not give and nothing typed: not set, so not drawn.)
                        const unset = !offLevel && typeof typed !== 'number' && !src;
                        const conflict = notes[level];
                        const from = follows === null ? 'Its pen is no longer on the chart: drag another onto it.'
                            : follows && notFollowed(follows) ? `Not drawn: ${notFollowed(follows)}.`
                            : follows ? `Follows it over time${follows.latest !== undefined ? `, last ${fmt(follows.latest)}${follows.unit ? ` ${follows.unit}` : ''}` : ''}`
                            : offLevel ? 'off' : typeof typed === 'number' ? 'typed' : src ? src.from
                                : p.kind === 'calc' ? '' : `${sourceWord === 'the tag' ? 'the tag has' : 'the binding gives'} none`;
                        // (A pen dragged over the row: dropped, the level follows it.)
                        const drop = (p.pens ?? []).length ? {
                            onDragOver: (e: React.DragEvent) => {
                                if (!e.dataTransfer.types.includes(PEN_DRAG)) return;
                                e.preventDefault();
                                if (this.state.dropping !== level) this.setState({ dropping: level });
                            },
                            onDragLeave: (e: React.DragEvent) => {
                                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) this.setState({ dropping: null });
                            },
                            onDrop: (e: React.DragEvent) => {
                                // (Only a pen of this chart: another chart's ids are its own.)
                                const id = penDropped(e, this.props.dragScope ?? '');
                                this.setState({ dropping: null, dropRefused: null });
                                const pen = id ? (p.pens ?? []).find((x) => x.id === id) : undefined;
                                if (!pen) return;
                                e.preventDefault();
                                const why = notFollowed(pen);
                                // (One it may not follow says why, rather than nothing happening.)
                                if (why) this.setState({ dropRefused: { level, text: `${LIMIT_NAMES[level]} does not follow ${pen.name}: ${why}.` } });
                                else this.follow(level, pen.id);
                            }
                        } : {};
                        const id = `${this.uid}-${level}`;
                        const noteId = `${id}-note`;
                        return (
                            <div key={level} className={`pcu-limits__row${offLevel && !followsId ? ' pcu-limits__row--off' : ''}${unset && !followsId ? ' pcu-limits__row--unset' : ''}${conflict ? ' pcu-limits__row--conflict' : ''}${this.state.dropping === level ? ' pcu-derived__drop' : ''}`}
                                data-testid="pcu-limit-row" data-level={level} data-follows={followsId} {...drop}>
                                <input type="checkbox" checked={!offLevel || !!followsId} aria-label={`Show ${LIMIT_NAMES[level]}`} data-testid="pcu-limit-shown"
                                    {...(followsId ? { 'aria-describedby': `${id} ${noteId}` } : {})}
                                    onChange={(e) => {
                                        this.setState((s) => ({ drafts: { ...s.drafts, [level]: undefined } }));
                                        this.touched(level);
                                        // (Switched off, a level that follows a pen stops following it.)
                                        const { [level]: _gone, ...pens } = own.pens ?? {};
                                        void _gone;
                                        this.patch({ [level]: e.target.checked ? undefined : null,
                                            ...(followsId && !e.target.checked ? { pens: Object.keys(pens).length ? pens : undefined } : {}) });
                                    }} />
                                {/* (A level that follows a pen has no field: its name labels none, the pen and its note describe it.) */}
                                <label {...(followsId ? {} : { htmlFor: id })} className="pcu-limits__name">
                                    <i className={`pcu-limits__key pcu-limits__key--${level === 'hihi' || level === 'lolo' ? 'outer' : 'inner'}`}
                                        style={{ color: LIMIT_CSS[level] }} aria-hidden="true" />
                                    {LIMIT_NAMES[level]}
                                </label>
                                {followsId ? (
                                    <span className="pcu-limits__pen" data-testid="pcu-limit-pen" title={follows?.name ?? 'No longer on the chart'}>
                                        <span className="pcu-limits__swatch" style={{ background: follows?.color ?? 'var(--pcu-line)' }} aria-hidden="true" />
                                        <span id={id} className="pcu-derived__penname">{follows?.name ?? '(gone)'}</span>
                                        <button type="button" className="pcu-icon pcu-limits__unfollow" data-testid="pcu-limit-unfollow"
                                            aria-label={`${LIMIT_NAMES[level]} stops following ${follows?.name ?? 'its pen'}`} aria-describedby={noteId}
                                            onClick={() => this.unfollow(level)}>×</button>
                                    </span>
                                ) : <input id={id} className={`pcu-input pcu-limits__value${bad || conflict ? ' pcu-invalid' : ''}`} inputMode="decimal" spellCheck={false}
                                    value={offLevel ? '' : value} disabled={offLevel} aria-invalid={bad || !!conflict || undefined} aria-describedby={noteId}
                                    placeholder={offLevel ? 'Off' : src ? fmt(src.value) : 'Not set'} data-testid="pcu-limit-value"
                                    onChange={(e) => this.type(level, e.target.value)}
                                    onBlur={() => this.setState((s) => ({ drafts: { ...s.drafts, [level]: bad ? s.drafts[level] : undefined } }))} />}
                                <span id={noteId} className={`pcu-limits__from${bad || conflict ? ' pcu-limits__from--wrong' : ''}`} title={bad ? undefined : conflict ?? from}
                                    data-testid="pcu-limit-from">{problem ?? conflict ?? from}</span>
                                {this.state.dropRefused?.level === level && (
                                    <p className="pcu-limits__from pcu-limits__from--wrong pcu-limits__refused" role="alert" data-testid="pcu-limit-refused">
                                        {this.state.dropRefused.text}</p>
                                )}
                            </div>
                        );
                    })}
                </div>
                {this.renderPens()}
                {(held.length > 0 || (this.state.held && unread.length > 0)) && (
                    <div className="pcu-limits__held" role="status" data-testid="pcu-limits-problem">
                        <p>{held.length > 0 ? <>Out of order: {firstWords}.
                            {this.state.held ? ' The chart keeps its last limits until the values are in order.' : ' Put the values in order.'}</>
                            : <>The chart keeps its last limits until {unread.map((l) => LIMIT_NAMES[l]).join(' and ')} {unread.length > 1 ? 'read' : 'reads'} as
                                a number.</>}</p>
                        {this.state.held && (
                            <button type="button" className="pcu-btn pcu-limits__restore" data-testid="pcu-limits-restore" onClick={() => this.restore()}>
                                Restore the last limits</button>
                        )}
                    </div>
                )}
                {p.kind === 'tag' && p.source?.eng && (
                    <label className="pcu-check pcu-limits__opt"><input type="checkbox" checked={!!own.eng} data-testid="pcu-limits-eng"
                        onChange={(e) => this.patch({ eng: e.target.checked || undefined })} />
                        <span className="pcu-limits__opttext">HiHi and LoLo from the engineering range
                            <span className="pcu-limits__muted">{fmt(p.source.eng.low)} to {fmt(p.source.eng.high)}{unit}</span></span></label>
                )}
                <label className="pcu-check pcu-limits__opt"><input type="checkbox" checked={!own.plain} data-testid="pcu-limits-outside"
                    onChange={(e) => this.patch({ plain: e.target.checked ? undefined : true })} /> Mark the line beyond its limits</label>
                {theirs && (
                    <p className="pcu-pened__help pcu-limits__problem" role="status" data-testid="pcu-limits-problem">
                        {LIMIT_NAMES[theirs.above.level]} is below {LIMIT_NAMES[theirs.below.level]} {p.kind === 'tag' ? 'in the tag\'s alarms: check them'
                            : 'in the binding: check it'}, or type the levels in order.</p>
                )}
                <p className="pcu-pened__help">
                    {p.kind === 'calc' ? 'Typed values are kept with the chart.'
                        : `Left empty, a level takes ${sourceWord}'s value (in grey)${p.kind === 'tag' ? ' and follows the tag when it changes' : ''}. Typed values are kept with the chart.`}
                </p>
            </div>
        );
    }
}

/** A tiny picture of each way of drawing: two dashed lines, a shaded band, or both. */
function DrawIcon(props: { draw: LimitDraw }) {
    const line = props.draw !== 'band';
    const band = props.draw !== 'line';
    return (
        <svg className="pcu-seg__icon" width="16" height="12" viewBox="0 0 16 12" aria-hidden="true">
            {band && <rect x="0" y="0" width="16" height="3.5" fill="currentColor" opacity="0.22" />}
            {band && <rect x="0" y="8.5" width="16" height="3.5" fill="currentColor" opacity="0.22" />}
            {line && <line x1="0" y1="3.5" x2="16" y2="3.5" stroke="currentColor" strokeWidth="1.3" strokeDasharray="3 2" />}
            {line && <line x1="0" y1="8.5" x2="16" y2="8.5" stroke="currentColor" strokeWidth="1.3" strokeDasharray="3 2" />}
        </svg>
    );
}
