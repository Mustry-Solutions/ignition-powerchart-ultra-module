import * as React from 'react';
import { formatValue } from '../chart/format';
import {
    LIMIT_INK, LIMIT_LEVELS, LIMIT_NAMES, LimitDraw, LimitLevel, limitOrderProblem, LimitSource, parseLimitInput, PenLimits,
    ResolvedLimits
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
    /** Why the limits are not drawn on the pen as it is drawn now (bars of a count or a sum per period), if so. */
    notApplied?: string;
}

interface LimitsEditorState {
    /** What is typed in each level's field while it does not read as a number yet. */
    drafts: Partial<Record<LimitLevel, string>>;
}

const DRAWS: Array<{ value: LimitDraw; label: string }> = [{ value: 'line', label: 'Lines' }, { value: 'band', label: 'Band' },
    { value: 'both', label: 'Both' }];

/**
 * A pen's limits in its settings: whether they are shown, how (lines, a band beyond them, or both),
 * and each level's value: typed, or left empty to take the tag's (or binding's), shown in grey with
 * where it comes from, which then follows the tag. A level can be switched off on its own. Every
 * change applies at once.
 */
export class LimitsEditor extends React.Component<LimitsEditorProps, LimitsEditorState> {
    state: LimitsEditorState = { drafts: {} };
    /** Editors made so far, for ids of this one's own (two charts on a page can edit pens of the same id). */
    private static made = 0;
    private readonly uid = `pcu-limits${++LimitsEditor.made}`;

    private set(next: PenLimits | undefined) {
        this.props.onChange({ limits: next });
    }

    private own(): PenLimits {
        return this.props.pen.limits && !this.props.pen.limits.off ? this.props.pen.limits : {};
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
        this.setState({ drafts: {} });
    }

    private patch(change: Partial<PenLimits>) {
        const next: PenLimits = { ...this.own(), ...change };
        for (const k of Object.keys(next) as Array<keyof PenLimits>) if (next[k] === undefined) delete next[k];
        this.set(next);
    }

    private type(level: LimitLevel, text: string) {
        const v = parseLimitInput(text);
        if (text.trim() === '') {
            this.setState((s) => ({ drafts: { ...s.drafts, [level]: undefined } }));
            this.patch({ [level]: undefined });
        } else if (v !== undefined) {
            this.setState((s) => ({ drafts: { ...s.drafts, [level]: text } }));
            this.patch({ [level]: v });
        } else {
            this.setState((s) => ({ drafts: { ...s.drafts, [level]: text } }));
        }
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
        const fmt = (v: number) => formatValue(v, p.format);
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
        const problem = limitOrderProblem(p.resolved!.levels);
        return (
            <div className="pcu-limits" data-testid="pcu-limits">
                <label className="pcu-check pcu-limits__on"><input type="checkbox" checked data-testid="pcu-limits-on"
                    onChange={(e) => this.toggle(e.target.checked)} /> Show limits</label>
                {this.notes()}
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
                        const typed = own[level];
                        const offLevel = typed === null;
                        const src = this.sourceValue(level);
                        const draft = this.state.drafts[level];
                        const value = draft ?? (typeof typed === 'number' ? String(typed) : '');
                        const bad = draft !== undefined && parseLimitInput(draft) === undefined;
                        const from = offLevel ? 'off' : typeof typed === 'number' ? 'typed' : src ? src.from : p.kind === 'calc' ? '' : `none from ${sourceWord}`;
                        const id = `${this.uid}-${level}`;
                        return (
                            <div key={level} className={`pcu-limits__row${offLevel ? ' pcu-limits__row--off' : ''}`} data-testid="pcu-limit-row" data-level={level}>
                                <input type="checkbox" checked={!offLevel} aria-label={`Show ${LIMIT_NAMES[level]}`} data-testid="pcu-limit-shown"
                                    onChange={(e) => {
                                        this.setState((s) => ({ drafts: { ...s.drafts, [level]: undefined } }));
                                        this.patch({ [level]: e.target.checked ? undefined : null });
                                    }} />
                                <label htmlFor={id} className="pcu-limits__name">
                                    <i className={`pcu-limits__key pcu-limits__key--${level === 'hihi' || level === 'lolo' ? 'outer' : 'inner'}`}
                                        style={{ color: LIMIT_INK[level] }} aria-hidden="true" />
                                    {LIMIT_NAMES[level]}
                                </label>
                                <input id={id} className={`pcu-input pcu-limits__value${bad ? ' pcu-invalid' : ''}`} inputMode="decimal" spellCheck={false}
                                    value={offLevel ? '' : value} disabled={offLevel} aria-invalid={bad || undefined}
                                    placeholder={offLevel ? 'Off' : src ? fmt(src.value) : 'None'} data-testid="pcu-limit-value"
                                    onChange={(e) => this.type(level, e.target.value)}
                                    onBlur={() => this.setState((s) => ({ drafts: { ...s.drafts, [level]: bad ? s.drafts[level] : undefined } }))} />
                                <span className="pcu-limits__from" title={from} data-testid="pcu-limit-from">{bad ? 'not a number' : from}</span>
                            </div>
                        );
                    })}
                </div>
                {p.kind === 'tag' && p.source?.eng && (
                    <label className="pcu-check pcu-limits__opt"><input type="checkbox" checked={!!own.eng} data-testid="pcu-limits-eng"
                        onChange={(e) => this.patch({ eng: e.target.checked || undefined })} />
                        <span className="pcu-limits__opttext">HiHi and LoLo from the engineering range
                            <span className="pcu-limits__muted">{fmt(p.source.eng.low)} to {fmt(p.source.eng.high)}{unit}</span></span></label>
                )}
                <label className="pcu-check pcu-limits__opt"><input type="checkbox" checked={!own.plain} data-testid="pcu-limits-outside"
                    onChange={(e) => this.patch({ plain: e.target.checked ? undefined : true })} /> Colour the line beyond its limits</label>
                {problem && <p className="pcu-pened__help pcu-limits__problem" role="status" data-testid="pcu-limits-problem">{problem}: check the values.</p>}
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
