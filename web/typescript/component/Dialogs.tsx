import * as React from 'react';
import { Translation } from './translation';
import { COMPARE_DASHES, compareInkCss, Comparison } from '../chart/compare';
import { NOTE_COLOR } from '../chart/ink';
import { formatBoxDate, formatBoxTime, formatInput, formatLong, inputTime, wallTime } from '../chart/format';
import { MAX_COMPARISONS } from '../chart/state';
import { parseTime, rangeLabel, spanWords } from '../chart/timeRange';
import { EditorBox } from '../chart/editor';
import { EditorSheet } from './Sheet';
import { openerNow, traps } from './focusTrap';
import { focusBack } from '../chart/focusStack';
import { MonthCalendar } from './TimePicker';
import { addTags, noTagsToPick, startTags } from '../chart/tagInput';
import { unavailable } from '../chart/favourites';
import { notOpenedSince } from '../chart/chartList';
import { TagsInput } from './TagsInput';
import type { ChartUsage } from './SavedCharts';
import { USAGE_BUSY_AGAIN } from './SavedChartDialogs';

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

/** Text as a CSS attribute value inside double quotes (a chart id or a section name). */
function cssText(t: string): string {
    return t.replace(/["\\]/g, (c) => `\\${c}`);
}

/** A modal dialog inside the component: Escape closes it, the first field gets focus. */
export class Modal extends React.Component<ModalProps> {
    private box: HTMLDivElement | null = null;
    /** What had the focus before: it gets it back when the dialog closes. */
    private opener: HTMLElement | null = null;

    /** The component the dialog belongs to: where the focus goes back to if its opener is gone. */
    private root: HTMLElement | null = null;
    /**
     * The row of the Charts list its opener is in (its chart and section; null: not from a row), and the
     * row after it in its list (null: none), where the focus goes once that row is gone (its chart deleted).
     */
    private row: { id: string; section: string; next: string | null } | null = null;

    componentDidMount(): void {
        this.opener = openerNow(null);
        this.root = this.box?.closest<HTMLElement>('.pcu') ?? null;
        const row = this.opener?.closest<HTMLElement>('[data-testid=pcu-chart-row]');
        let next = row?.nextElementSibling ?? null;
        while (next && !(next instanceof HTMLElement && next.dataset.testid === 'pcu-chart-row')) next = next.nextElementSibling;
        this.row = row ? { id: row.dataset.id ?? '', section: row.dataset.section ?? '',
            next: next instanceof HTMLElement ? next.dataset.id ?? null : null } : null;
        traps.push(this, this.root ?? document);
        this.tabStops()[0]?.focus();
        document.addEventListener('focusin', this.keepFocus, true);
    }

    componentWillUnmount(): void {
        document.removeEventListener('focusin', this.keepFocus, true);
        traps.remove(this);
        // Back to what opened it; if that is gone (a menu item, the plot), from a row of the Charts list that
        // row, else (its chart deleted) the row after it, else the list's filter; else the chart's first control.
        // (A deleted chart's rows are gone before the dialog closes, SavedCharts.remove: none is focused.)
        const root = this.root;
        const opener = this.opener;
        const row = this.row;
        // (After the dialog's own change has drawn: Save replaces its button with Share.)
        window.setTimeout(() => {
            const alive = opener && opener !== document.body && document.contains(opener) ? opener : null;
            const rowOf = (id: string | null, section: string | null) => row && id !== null ? root?.querySelector<HTMLElement>(
                `[data-testid=pcu-chart-row][data-id="${cssText(id)}"]${section !== null ? `[data-section="${cssText(section)}"]` : ''
                } [data-testid=pcu-chart-item]`) ?? null : null;
            const back = focusBack(alive, !!row, rowOf(row?.id ?? null, row?.section ?? null) ?? rowOf(row?.id ?? null, null)
                ?? rowOf(row?.next ?? null, row?.section ?? null),
                row ? root?.querySelector<HTMLElement>('[data-testid=pcu-chart-filter]') ?? null : null,
                (this.props.returnFocus ? root?.querySelector<HTMLElement>(this.props.returnFocus) : null)
                    ?? root?.querySelector<HTMLElement>('.pcu-toolbar button:not(:disabled)') ?? null);
            if (document.activeElement === document.body || !document.activeElement) back?.focus();
        }, 0);
    }

    /** What Tab stops at: one radio per group (the checked one), nothing disabled, hidden or out of the tab order. */
    private tabStops(): HTMLElement[] {
        if (!this.box) return [];
        return Array.from(this.box.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], [tabindex="0"]'))
            .filter((x) => {
                const input = x as HTMLInputElement;
                if (input.disabled || x.offsetParent === null || x.getAttribute('tabindex') === '-1') return false;
                if (input.type === 'radio' && !input.checked) {
                    const group = this.box!.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${input.name}"]`);
                    return !Array.from(group).some((r) => r.checked);
                }
                return true;
            });
    }

    /** Focus that lands behind the open dialog, in its chart, is brought back in (another chart keeps its own). */
    private keepFocus = (e: FocusEvent) => {
        const t = e.target;
        if (!this.box || !(t instanceof Node)) return;
        if (traps.pulls(this, { inScope: (this.root ?? document.body).contains(t), inItem: this.box.contains(t) })) this.tabStops()[0]?.focus();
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
    tags: string[];
    visibility: 'private' | 'everyone' | 'roles';
    roles: string[];
}

interface SaveProps {
    mode: SaveMode;
    /** Copies the chart's link (sharing: hand it to the people it is shared with). */
    onCopyLink?(): void;
    initial: SaveValues;
    canShare: boolean;
    /** The configuration's tags and whether users make their own. */
    tagRules: { offered: string[]; usersCreate: boolean };
    /** Tags used in the list, the most used first. */
    usedTags: string[];
    roleSuggestions: string[];
    /** Why the roles to share with cannot be listed: they are typed instead. */
    rolesProblem?: string;
    busy: boolean;
    error: string | null;
    onSubmit(v: SaveValues): void;
    onClose(): void;
}

interface SaveState {
    title: string;
    tags: string[];
    /** A tag being typed, not yet a chip (it counts when saving). */
    tagDraft: string;
    /** Why Save did not save the tag typed: the dialog stays open and says so. */
    tagRefused: string | null;
    /** The tags of the chart copied that the rules now leave out of the new one, said in the dialog. */
    tagsLeftOut: string[];
    visibility: SaveValues['visibility'];
    /** The chosen roles, shown as chips. */
    roles: string;
    /** A role being typed, not yet a chip (it counts when saving). */
    draft: string;
}

const TITLES: Record<SaveMode, string> = { save: 'Save chart', copy: 'Save a copy', rename: 'Rename chart', share: 'Share chart' };

export class SaveDialog extends React.Component<SaveProps, SaveState> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    constructor(props: SaveProps) {
        super(props);
        // (A new chart, a copy too, carries no tags yet: those of the chart it copies only as the rules allow
        // them, and those left out said.)
        const start = props.mode === 'rename' ? { tags: props.initial.tags, leftOut: [] } : startTags(props.initial.tags, props.tagRules);
        this.state = {
            title: props.initial.title,
            tags: start.tags,
            tagDraft: '',
            tagRefused: null,
            tagsLeftOut: start.leftOut,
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

    /** The rules of the tags: a chart saved again may keep the tags it carries whatever they are. */
    private tagRules() {
        return { ...this.props.tagRules, carried: this.props.mode === 'rename' ? this.props.initial.tags : [] };
    }

    /**
     * The chosen tags plus those still being typed, or why one of those typed may not be added. Without an input
     * (no tags to pick, as a configuration changed meanwhile may leave it) a text typed before is not the chart's.
     */
    private allTags(): { tags: string[]; refused?: string } {
        const rules = this.tagRules();
        return this.state.tagDraft.trim() && !noTagsToPick(rules) ? addTags(this.state.tags, this.state.tagDraft, rules) : { tags: this.state.tags };
    }

    private submit = () => {
        const tags = this.allTags();
        // (A tag typed that may not be added stops the save, with why: never saved without it unsaid.)
        if (tags.refused) {
            this.setState({ tagRefused: `Not saved: ${tags.refused}` });
            return;
        }
        this.props.onSubmit({ title: this.state.title, tags: tags.tags, visibility: this.state.visibility, roles: this.allRoles() });
    };

    render() {
        const t = this.context;
        const { mode, canShare } = this.props;
        const s = this.state;
        const showTitle = mode !== 'share';
        const showShare = mode !== 'rename';
        const invalid = (showTitle && !s.title.trim()) || (s.visibility === 'roles' && !this.allRoles().length);
        const sharingChanged = s.visibility !== this.props.initial.visibility || this.allRoles().join(', ') !== this.props.initial.roles.join(', ');
        return (
            <Modal title={t(TITLES[mode])} onClose={this.props.onClose} testId="pcu-save-dialog"
                returnFocus='[data-testid="pcu-share"], [data-testid="pcu-save"], [data-testid="pcu-title"]' footer={<>
                {mode === 'share' && this.props.onCopyLink && <button type="button" className="pcu-btn" data-testid="pcu-share-copy-link"
                    disabled={sharingChanged}
                    onClick={this.props.onCopyLink}
                    title={sharingChanged
                        ? t('Apply the new sharing first: the link opens the chart for whoever may then open it')
                        : t('The link opens the saved chart for everyone it is shared with')}>{t('Copy link')}</button>}
                {mode === 'share' && this.props.onCopyLink && <span className="pcu-spacer" />}
                <button type="button" className="pcu-btn" onClick={this.props.onClose}>{t('Cancel')}</button>
                <button type="button" className="pcu-btn pcu-btn--primary" disabled={invalid || this.props.busy}
                    data-testid="pcu-dialog-ok" onClick={this.submit}>{t(this.props.busy ? 'Saving…' : mode === 'share' ? 'Apply' : 'Save')}</button>
            </>}>
                <form onSubmit={(e) => { e.preventDefault(); if (!invalid) this.submit(); }}>
                    {showTitle && (
                        <>
                            <label className="pcu-form__row">{t('Title')}
                                <input className="pcu-input" value={s.title} maxLength={200} data-testid="pcu-dialog-title"
                                    onChange={(e) => this.setState({ title: e.target.value })} /></label>
                            <div className="pcu-form__row" role="group" aria-label={t('Tags')}>{t('Tags')}
                                <TagsInput tags={s.tags} draft={s.tagDraft} rules={this.tagRules()} used={this.props.usedTags} refused={s.tagRefused}
                                    onChange={(tags, tagDraft) => this.setState({ tags, tagDraft, tagRefused: null })} />
                                {s.tagsLeftOut.length > 0 && <p className="pcu-muted pcu-small" data-testid="pcu-tags-left-out" role="status">
                                    {t(s.tagsLeftOut.length === 1
                                        ? 'Left out of the new chart, as this configuration does not allow it now: {0}.'
                                        : 'Left out of the new chart, as this configuration does not allow them now: {0}.', s.tagsLeftOut.join(', '))}</p>}
                            </div>
                        </>
                    )}
                    {showShare && (
                        <fieldset className="pcu-form__row pcu-fieldset">
                            <legend>{t('Who can open it')}</legend>
                            <label className="pcu-check"><input type="radio" name="vis" checked={s.visibility === 'private'}
                                data-testid="pcu-vis-private" onChange={() => this.setState({ visibility: 'private' })} /> {t('Only me (and admins)')}</label>
                            <label className="pcu-check"><input type="radio" name="vis" checked={s.visibility === 'everyone'} disabled={!canShare}
                                data-testid="pcu-vis-everyone" onChange={() => this.setState({ visibility: 'everyone' })} /> {t('Everyone, signed in or not')}</label>
                            <label className="pcu-check"><input type="radio" name="vis" checked={s.visibility === 'roles'} disabled={!canShare}
                                data-testid="pcu-vis-roles" onChange={() => this.setState({ visibility: 'roles' })} /> {t('Users with these roles')}</label>
                            {s.visibility === 'roles' && (
                                <input className="pcu-input" value={s.draft} placeholder={t('Add a role, such as Engineer')} list="pcu-roles"
                                    aria-label={t('Add a role')} data-testid="pcu-dialog-roles"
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
                                                aria-label={t('Remove {0}', r)} onClick={() => this.setState({ roles: chosen.filter((x) => x !== r).join(', ') })}>{r} ×</button>
                                        ))}
                                        {left.map((r) => (
                                            <button key={r} type="button" className="pcu-chip" data-testid="pcu-role-chip"
                                                onClick={() => this.setState({ roles: [...chosen, r].join(', ') })}>+ {r}</button>
                                        ))}
                                        {!this.allRoles().length && <span className="pcu-muted pcu-small" data-testid="pcu-roles-needed">{t('Name at least one role to share with.')}</span>}
                                    </div>
                                );
                            })()}
                            {s.visibility === 'roles' && this.props.rolesProblem && (
                                <p className="pcu-muted pcu-small" data-testid="pcu-roles-problem">{this.props.rolesProblem}</p>
                            )}
                            <datalist id="pcu-roles">{this.props.roleSuggestions.map((r) => <option key={r} value={r} />)}</datalist>
                            {!canShare && <p className="pcu-muted">{t('You may save private charts only.')}</p>}
                        </fieldset>
                    )}
                    {this.props.error && <div className="pcu-error" role="alert">{this.props.error}</div>}
                    <button type="submit" hidden />
                </form>
            </Modal>
        );
    }
}

/** What the usage dialog and the manual say of how opens are counted. */
export const USAGE_NOTE = 'Opens are counted per day. A person is kept as a keyed code, so the count of people is known but not who '
    + 'they are. A person opening a chart again in the same minute of the clock (UTC) counts once, and a chart left on '
    + 'screen in a visible tab counts once a day; all anonymous sessions together count as one person.';

const capitalised = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * How often a saved chart was opened: its opens per week over the weeks the answer has (26) as bars (the
 * current week last), the opens and distinct viewers over them, when it was last opened, when it
 * was made and by whom. Counts only, never who opened it.
 */
interface UsageProps {
    title: string;
    usage: ChartUsage | null;
    error: string | null;
    tz: string;
    now: number;
    onClose(): void;
}

/**
 * A saved chart's opens per week: a bar per week, each focusable with its week's counts as its name,
 * and the week focused, tapped or pointed at said under the bars, so a keyboard and a finger reach
 * what a tooltip says to a mouse.
 */
export class UsageDialog extends React.Component<UsageProps, { week: number | null }> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    state = { week: null as number | null };

    /** The weeks' bars, to move the focus between them. */
    private bars = React.createRef<SVGSVGElement>();

    /** Left and Right (Up and Down too) move to the week before or after, Home and End to the first and last. */
    private weekKey(e: React.KeyboardEvent, i: number, n: number) {
        const to = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? i - 1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? i + 1
            : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
        if (to === null) return;
        e.preventDefault();
        const next = Math.max(0, Math.min(n - 1, to));
        this.setState({ week: next });
        (this.bars.current?.querySelectorAll('[data-testid="pcu-usage-week-bar"]')[next] as SVGGElement | undefined)?.focus();
    }

    render() {
        const t = this.context;
        const props = this.props;
        const u = props.usage;
        const weeks = u?.weeks ?? [];
        const max = Math.max(1, ...weeks.map((w) => w.opens));
        const W = 260;
        const H = 56;
        const step = weeks.length ? W / weeks.length : W;
        const plural = (n: number, one: string, many: string) => t(n === 1 ? one : many, n.toLocaleString('en'));
        const weekText = (i: number) => {
            const w = weeks[i];
            const when = i === weeks.length - 1 ? t('This week') : t('Week of {0}', formatBoxDate(w.start, 'UTC', props.now));
            return t('{0}: {1} by {2}', when, plural(w.opens, '{0} open', '{0} opens'), plural(w.viewers, '{0} person', '{0} people'));
        };
        const picked = this.state.week !== null && this.state.week < weeks.length ? this.state.week : null;
        return (
            <Modal title={t('Usage: {0}', props.title)} onClose={props.onClose} testId="pcu-usage"
                returnFocus='[data-testid="pcu-chart-usage"], [data-testid="pcu-chart-menu"]'
                footer={<button type="button" className="pcu-btn" onClick={props.onClose}>{t('Close')}</button>}>
                {props.error && <div className="pcu-error" role="alert">{props.error}</div>}
                {!u && !props.error && <p className="pcu-muted">{t('Reading how often it was opened…')}</p>}
                {u && u.status !== 'ok' && <p className="pcu-error" role="alert" data-testid="pcu-usage-unavailable">
                    {`${t(unavailable(u.status).title)}: ${t(unavailable(u.status).why)}`}</p>}
                {u && u.status === 'ok' && (
                    <div className="pcu-usage">
                        {/* (Busy counts it reads again in a moment: no failure, a muted line.) */}
                        {u.problem ? <p className={`${u.problem === USAGE_BUSY_AGAIN ? 'pcu-muted' : 'pcu-error'} pcu-small`}
                            data-testid="pcu-usage-problem">{u.problem}</p> : (
                            <>
                                <svg className="pcu-usage__bars" width={W} height={H + 2} viewBox={`0 0 ${W} ${H + 2}`} preserveAspectRatio="none" role="group"
                                    data-testid="pcu-usage-bars" ref={this.bars}
                                    aria-label={t('Opens per week over the last {0} weeks, {1} in all', weeks.length, plural(u.opens ?? 0, '{0} open', '{0} opens'))}>
                                    <line x1={0} x2={W} y1={H + 0.5} y2={H + 0.5} className="pcu-usage__base" />
                                    {weeks.map((w, i) => {
                                        const h = w.opens ? Math.max(2, Math.round((w.opens / max) * (H - 4))) : 0;
                                        return (
                                            // (The whole height of its week takes a tap or a pointer, also a week of no opens.)
                                            // (One tab stop for the weeks: the week picked, else this week; the arrow keys,
                                            // Home and End move between them.)
                                            <g key={w.start} tabIndex={i === (picked ?? weeks.length - 1) ? 0 : -1} role="img" aria-label={weekText(i)}
                                                data-testid="pcu-usage-week-bar"
                                                className={`pcu-usage__week${picked === i ? ' pcu-usage__week--on' : ''}`}
                                                onFocus={() => this.setState({ week: i })} onClick={() => this.setState({ week: i })}
                                                onKeyDown={(e) => this.weekKey(e, i, weeks.length)}
                                                onMouseEnter={() => this.setState({ week: i })}>
                                                <rect x={i * step} y={0} width={step} height={H} className="pcu-usage__hit" />
                                                <rect x={i * step + 1} y={H - h} width={Math.max(1, step - 2)} height={h} rx={1}
                                                    className={`pcu-usage__bar${i === weeks.length - 1 ? ' pcu-usage__bar--now' : ''}`} />
                                            </g>
                                        );
                                    })}
                                </svg>
                                {/* (Under the bars as text: the bars stretch to the dialog's width, their labels do not.) */}
                                <div className="pcu-usage__axis" aria-hidden="true">
                                    <span>{weeks.length > 0 ? t('Week of {0}', formatBoxDate(weeks[0].start, 'UTC', props.now)) : ''}</span><span>{t('This week')}</span>
                                </div>
                                <p className="pcu-small pcu-usage__week-text" data-testid="pcu-usage-week" aria-live="polite">
                                    {picked !== null ? weekText(picked) : t('Tap a week, or focus the weeks and use the arrow keys, for its opens.')}</p>
                                <dl className="pcu-usage__facts">
                                    <dt>{t('Opens, {0}', plural(weeks.length, '{0} week', '{0} weeks'))}</dt><dd data-testid="pcu-usage-opens">{(u.opens ?? 0).toLocaleString('en')}</dd>
                                    <dt>{t('People')}</dt><dd data-testid="pcu-usage-viewers">{(u.viewers ?? 0).toLocaleString('en')}</dd>
                                    <dt>{t('Last opened')}</dt><dd>{u.lastOpened ? formatBoxTime(u.lastOpened, props.tz, props.now) : capitalised(notOpenedSince(u.countingSince, props.tz, props.now, t))}</dd>
                                </dl>
                            </>
                        )}
                        <dl className="pcu-usage__facts">
                            <dt>{t('Made')}</dt><dd>{u.createdAt ? formatBoxDate(u.createdAt, props.tz, props.now) : t('Not known')}</dd>
                            <dt>{t('Owner')}</dt><dd>{u.owner}</dd>
                        </dl>
                        <p className="pcu-muted pcu-small" data-testid="pcu-usage-note">{t(USAGE_NOTE)}</p>
                        {u.countingSince ? <p className="pcu-muted pcu-small" data-testid="pcu-usage-since">
                            {t('Opens are counted since {0}.', formatBoxDate(u.countingSince, props.tz, props.now))}</p> : null}
                    </div>
                )}
            </Modal>
        );
    }
}

/**
 * A confirmation: OK does it. `warning`, when given, is said above the error (a clean-up delete while some
 * opens could not be counted), never a further box to tick.
 */
export function ConfirmDialog(props: { title: string; text: string; ok: string; busy: boolean; error: string | null;
    warning?: string; onOk(): void; onClose(): void }) {
    const t = React.useContext(Translation);
    return (
        <Modal title={props.title} onClose={props.onClose} testId="pcu-confirm" closeOnBackdrop footer={<>
            <button type="button" className="pcu-btn" onClick={props.onClose}>{t('Cancel')}</button>
            <button type="button" className="pcu-btn pcu-btn--danger" disabled={props.busy} data-testid="pcu-dialog-ok"
                onClick={props.onOk}>{props.ok}</button>
        </>}>
            <p>{props.text}</p>
            {props.warning && <p className="pcu-warning" role="status" data-testid="pcu-confirm-warning">{props.warning}</p>}
            {props.error && <div className="pcu-error" role="alert">{props.error}</div>}
        </Modal>
    );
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
    /** A historian note being changed that can no longer be stored (`hint` says why): its draft stays, Save is off. */
    stuck?: boolean;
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
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    constructor(props: NoteProps) {
        super(props);
        // (The select shows the pen the note goes on: one that is not listed would show the first
        // while the note went elsewhere.)
        const penId = props.pens.some((x) => x.id === props.penId) ? props.penId : props.pens[0]?.id ?? null;
        // (To the millisecond, so a note's times stay as they are when only its text is edited.)
        this.state = { text: props.text, penId, start: formatInput(props.t, props.tz, true),
            end: props.endTime ? formatInput(props.endTime, props.tz, true) : '', color: NOTE_COLOR, confirmDelete: false };
    }

    private values(): NoteValues | string {
        const s = this.state;
        const time = inputTime(s.start, this.props.tz, this.props.t);
        if (time === null) return 'The time is not a date and time (YYYY-MM-DD HH:mm:ss, or HH:mm:ss.SSS).';
        let endTime: number | null = null;
        if (s.end.trim()) {
            endTime = inputTime(s.end, this.props.tz, this.props.endTime ?? undefined);
            if (endTime === null) return 'The end is not a date and time (YYYY-MM-DD HH:mm:ss, or HH:mm:ss.SSS).';
            if (endTime <= time) return 'The end comes after the time.';
        }
        if (!s.text.trim()) return 'Write the note.';
        return { penId: s.penId, text: s.text.trim(), time, endTime, color: s.color };
    }

    render() {
        const t = this.context;
        const p = this.props;
        const s = this.state;
        const v = this.values();
        const problem = typeof v === 'string' && (s.text.trim() || v !== 'Write the note.') ? v : null;
        const pen = p.pens.find((x) => x.id === s.penId);
        const submit = () => { if (typeof v !== 'string' && !p.busy) p.onSubmit(v); };
        return (
            <Modal title={p.editing ? t('Edit note') : t('Add a note')} onClose={p.onClose} testId="pcu-note-dialog" returnFocus='[data-testid="pcu-note"]' footer={<>
                {p.onDelete && (s.confirmDelete
                    ? <button type="button" className="pcu-btn pcu-btn--danger" data-testid="pcu-note-delete-confirm" disabled={p.busy}
                        onClick={p.onDelete}>{t('Delete this note')}</button>
                    : <button type="button" className="pcu-btn" data-testid="pcu-note-delete" onClick={() => this.setState({ confirmDelete: true })}>{t('Delete…')}</button>)}
                <span className="pcu-spacer" />
                <button type="button" className="pcu-btn" onClick={p.onClose}>{t('Cancel')}</button>
                <button type="button" className="pcu-btn pcu-btn--primary" disabled={typeof v === 'string' || p.busy || p.stuck} data-testid="pcu-dialog-ok"
                    onClick={submit}>{t(p.busy ? 'Saving…' : p.editing ? 'Save' : 'Add')}</button>
            </>}>
                <label className="pcu-form__row">{t('Note')}
                    <textarea className="pcu-input" value={s.text} maxLength={1000} rows={3} data-testid="pcu-note-text" autoFocus
                        onChange={(e) => this.setState({ text: e.target.value })}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
                </label>
                <div className="pcu-row">
                    <label>{t('Time')} <input className="pcu-input pcu-mono" value={s.start} data-testid="pcu-note-time" spellCheck={false}
                        onChange={(e) => this.setState({ start: e.target.value })} /></label>
                    <label>{t('Until (optional)')} <input className="pcu-input pcu-mono" value={s.end} placeholder={t('for a period')} data-testid="pcu-note-end"
                        spellCheck={false} onChange={(e) => this.setState({ end: e.target.value })} /></label>
                </div>
                {/* (Under the times it is about, not alone at the foot of the dialog.) */}
                <p className="pcu-muted pcu-small pcu-flush pcu-note-tz">{t('{0}, 24-hour clock.', p.tz)}</p>
                {p.pens.length > 0 ? (
                    <label className="pcu-form__row">{t('On pen')}
                        <select className="pcu-input" value={s.penId ?? ''} disabled={p.editing} data-testid="pcu-note-pen"
                            onChange={(e) => this.setState({ penId: e.target.value || null })}>
                            {p.pens.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                        <span className="pcu-muted pcu-small" hidden={!pen}>
                            {pen ? t('Stored in the historian of {0}: every chart and script that reads its annotations sees it.', pen.path)
                                : ''}</span>
                    </label>
                ) : p.stuck ? (
                    <div className="pcu-error" role="alert" data-testid="pcu-note-stuck">{p.hint}</div>
                ) : (
                    <>
                        <p className="pcu-muted pcu-small" data-testid="pcu-note-local">{p.hint ?? t('No tag pen to put it on: the note is kept with this chart.')}</p>
                        <label className="pcu-form__row">{t('Colour')}
                            <input type="color" value={s.color} onChange={(e) => this.setState({ color: e.target.value })} /></label>
                    </>
                )}
                {problem && <div className="pcu-error" role="alert">{t(problem)}</div>}
                {p.error && <div className="pcu-error" role="alert" data-testid="pcu-note-error">{p.error}</div>}
            </Modal>
        );
    }
}

interface CompareProps {
    start: number;
    end: number;
    live: boolean;
    tz: string;
    comparisons: Comparison[];
    /** Adds a comparison starting at t; returns why it cannot be one, or null. */
    onAdd(t: number): string | null;
    onRemove(c: Comparison): void;
    onClear(): void;
    box: EditorBox;
    /** Opened from another editor: what its back button names. */
    backLabel?: string;
    onClose(): void;
}

interface CompareState {
    text: string;
    error: string | null;
    calendar: boolean;
    month: { year: number; month: number };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * Comparisons from other times: earlier starts typed as in the time picker (or picked on a
 * calendar), each the chart's span from there, lined up with the chart's start. Changes apply
 * at once; the list says which earlier period each one reads.
 */
export class CompareDialog extends React.Component<CompareProps, CompareState> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    constructor(props: CompareProps) {
        super(props);
        const w = wallTime(props.start, props.tz);
        this.state = { text: '', error: null, calendar: false, month: { year: w.year, month: w.month } };
    }

    private add() {
        const p = this.props;
        const text = this.state.text.trim();
        if (!text) return;
        const t = parseTime(text, p.tz, Date.now());
        if (t === null) {
            this.setState({ error: `"${text}" is not a time. Type it as 2026-11-20 08:00.` });
            return;
        }
        const error = p.onAdd(t);
        if (error) this.setState({ error });
        else this.setState({ error: null, text: '', calendar: false });
    }

    render() {
        const t = this.context;
        const p = this.props;
        const s = this.state;
        const now = Date.now();
        const full = p.comparisons.length >= MAX_COMPARISONS;
        const typed = parseTime(s.text, p.tz, now);
        const startW = wallTime(p.start, p.tz);
        // (The placeholder is a time that would be taken: the day before the chart's start.)
        const dayBefore = wallTime(Date.UTC(startW.year, startW.month - 1, startW.day - 1, 12), 'UTC');
        const removable = p.comparisons.some((c) => c.source !== 'binding');
        return (
            <EditorSheet title={t('Compare with other times')} box={p.box} onClose={p.onClose} testId="pcu-compare-dialog" backLabel={p.backLabel}
                returnFocus={(opener) => opener ?? document.querySelector<HTMLElement>('[data-testid=pcu-view]')} footer={<>
                <button type="button" className="pcu-btn" data-testid="pcu-compare-clear" disabled={!removable}
                    title={removable ? undefined : t('No comparison to take off')} onClick={p.onClear}>{t('Clear comparisons')}</button>
                <span className="pcu-spacer" />
                <button type="button" className="pcu-btn pcu-btn--primary" data-testid="pcu-dialog-ok" onClick={p.onClose}>{t('Done')}</button>
            </>}>
                <p className="pcu-muted pcu-small pcu-flush">
                    {t("Each comparison is the chart's span ({0}) from an earlier start, lined up with the chart's start ({1}).",
                        spanWords(p.end - p.start), formatLong(p.start, p.tz))}
                    {p.live && <> {t('As the live chart moves, each one moves with it.')}</>} {t('At most {0}.', MAX_COMPARISONS)}</p>
                <ul className="pcu-cmp-list" data-testid="pcu-compare-list">
                    {p.comparisons.map((c) => (
                        <li key={c.key} className="pcu-cmp-list__row" data-testid="pcu-compare-row" data-key={c.key}>
                            <svg className="pcu-legend__dash" viewBox="0 0 22 4" width="22" height="4" aria-hidden="true">
                                <line x1="0" y1="2" x2="22" y2="2" style={{ stroke: compareInkCss(c.index) }} strokeWidth="2"
                                    strokeDasharray={COMPARE_DASHES[c.index % COMPARE_DASHES.length].join(' ')} />
                            </svg>
                            <span className="pcu-cmp-list__text">
                                <span className="pcu-cmp-list__label">{c.source === 'preset' ? t(c.label) : c.label}</span>
                                <span className="pcu-muted pcu-small" data-testid="pcu-compare-period">
                                    {rangeLabel(p.start - c.shift, p.end - c.shift, false, p.tz, now)}
                                    {c.source === 'binding' ? ', ' + t('from the view') : ''}</span>
                            </span>
                            {c.source !== 'binding' && (
                                <button type="button" className="pcu-icon" aria-label={t('Remove the comparison {0}', (c.source === 'preset' ? t(c.label) : c.label).toLowerCase())}
                                    data-testid="pcu-compare-remove" onClick={() => p.onRemove(c)}>×</button>
                            )}
                        </li>
                    ))}
                    {p.comparisons.length === 0 && <li className="pcu-muted pcu-small">{t('No comparison yet.')}</li>}
                </ul>
                <label className="pcu-form__row">{t('Earlier start')}
                    <span className="pcu-tp__input">
                        <input type="text" className={`pcu-input pcu-mono${s.error ? ' pcu-invalid' : ''}`} value={s.text} spellCheck={false}
                            placeholder={`${dayBefore.year}-${pad2(dayBefore.month)}-${pad2(dayBefore.day)} ${pad2(startW.hour)}:${pad2(startW.minute)}`}
                            data-testid="pcu-compare-time" disabled={full} aria-describedby="pcu-compare-help"
                            onChange={(e) => this.setState({ text: e.target.value, error: null })}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); this.add(); } }} />
                        <button type="button" className={`pcu-icon pcu-tp__cal${s.calendar ? ' pcu-icon--on' : ''}`} disabled={full}
                            aria-label={t('Pick the day on a calendar')} aria-pressed={s.calendar} data-testid="pcu-compare-cal"
                            onClick={() => this.setState({ calendar: !s.calendar })}>
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M2 6.5h12M5 1.5v3M11 1.5v3" stroke="currentColor" strokeWidth="1.4" /></svg>
                        </button>
                        <button type="button" className="pcu-btn" data-testid="pcu-compare-add" disabled={full || !s.text.trim()}
                            onClick={() => this.add()}>{t('Add')}</button>
                    </span>
                    {s.error && <span className="pcu-error pcu-small" role="alert" data-testid="pcu-compare-error">{s.error}</span>}
                    {!s.error && typed !== null && typed < p.start && (
                        <span className="pcu-muted pcu-small" data-testid="pcu-compare-resolved">
                            {rangeLabel(typed, typed + (p.end - p.start), false, p.tz, now)}</span>
                    )}
                    {!s.error && (typed === null || typed >= p.start) && (
                        <span className="pcu-muted pcu-small" id="pcu-compare-help">{full
                            ? t('{0} comparisons: remove one to add another.', MAX_COMPARISONS)
                            : t('As in the time picker: 2026-11-20 08:00, or now-3d. {0}, 24-hour clock.', p.tz)}</span>
                    )}
                </label>
                {s.calendar && !full && (
                    <MonthCalendar month={s.month} tz={p.tz} onMonth={(month) => this.setState({ month })}
                        selected={(text) => s.text.trim().slice(0, 10) === text}
                        // (A day picked starts at the time of day the chart starts, so the two line up.)
                        onPick={(d) => this.setState({ text: `${d.year}-${pad2(d.month)}-${pad2(d.day)} ${pad2(startW.hour)}:${pad2(startW.minute)}`,
                            error: null, calendar: false })}
                        hint={t('The day; the time is the chart\'s start time, which you can change.')} />
                )}
            </EditorSheet>
        );
    }
}
