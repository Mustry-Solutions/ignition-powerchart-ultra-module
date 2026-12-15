import * as React from 'react';
import { english, type Translate, Translation } from './translation';
import { PEN_DRAG, penDropped, setPenDrag } from './penDrag';
import { ChartView, MAX_PLOTS, MAX_REF_NAME, MAX_REF_SPAN, MAX_REFS, PenState, RefPeriod } from '../chart/state';
import { Capsule, CapsulePick, durationText, LAST_CHOICES, MAX_PICKED, pickedCapsules, togglePick } from '../chart/conditions';
import { readableRefs, shownCapsules } from '../chart/viewData';
import type { TagNodeInfo } from '../chart/penFacts';
import { barQualifier } from '../chart/bars';
import type { NoteRow, PenRow } from '../chart/penRows';
import type { PenPick, PickGesture } from '../chart/multiEdit';

import { formatBoxTime, formatLong } from '../chart/format';
import { cssColor, NOTE_COLOR, themedCss } from '../chart/ink';
import { starClass, starFailure, starIcon } from './Star';
import { watchCover } from './pageCover';
import { restoreFocusTarget, menuStep } from '../chart/focusStack';
import { groupPens, penGroup, showGroups } from '../chart/penGroups';
import { clearable, Favourite, favouriteRows, goneWhen, starAction, starsText, StarStatus, unavailable } from '../chart/favourites';
import {
    ChartGroup, GROUP_LABEL, GROUPS, groupCharts, hasTags, isPicked, LIST_PREFS_KEY, ListPrefs, ListSort, matchesText, opensText, readPrefs,
    type CleanUpTimes, countingTooYoung, type DeletedChart, deletedFacts, readsOnOpen, nextRestoreEnd, restoreLabel, restoreWhy, GROUPS_SHOWN, Section, type ShownSection, shownChips, chipToggle, CHIPS_SHOWN, shownSections, moreRows, moreRowsText, SORT_LABEL, SORTS, sortInUse, sortUnavailable, starSortWhy,
    sortCharts, type TagChip, tagChips, togglePicked, unusedChip, unusedFacts,
    chipCharts, collapseGroup, fitTags, groupCount, groupTotals, hiddenPeopleText, hidePerson, MINE, NO_PEOPLE, opensWords, type PeoplePrefs,
    prunePeople, readPeople, splitPeople, writePeople
} from '../chart/chartList';
import { cutMiddle } from '../chart/names';
import { textMeasurer } from './measure';
import type { ChartSummary, DeletedCharts, UnusedCharts } from './SavedCharts';
import { RESTORE_DAYS } from './SavedCharts';
import { TagTree, TREE_ICONS, treeKey } from './TagTree';
import { TagListing, TagNode, TagTreeLoader } from './TagTreeLoader';

/** How long the focus waits after a failed restore for the list read after it (`SidePanel.focusAfterRestore`). */
export const RESTORE_FOCUS_WAIT_MS = 5_000;

export type { TagNodeInfo };

export interface BoundRow {
    id: string;
    name: string;
    unit: string;
    points: number;
    skipped: number;
}

export type Tab = 'tags' | 'pens' | 'charts';

export interface SidePanelProps {
    /** The chart's own drag scope: a pen dragged from it carries it (penDrag.ts). */
    dragScope?: string;
    tab: Tab;
    width: number;
    readOnly: boolean;
    onPaths: Set<string>;
    onBound: Set<string>;
    pens: PenRow[];
    bound: BoundRow[];
    notes: NoteRow[];
    notesError?: string | null;
    canNote: boolean;
    /** Plots on the chart now. */
    plotCount: number;
    tz: string;
    charts: ChartSummary[] | null;
    chartsError: string | null;
    /** The user's starred charts, those that can no longer be opened included (by status only). */
    favourites?: Favourite<ChartSummary>[] | null;
    /** The session user may star charts (signed in, with a chart database). */
    canStar?: boolean;
    /** Why favourites are unavailable now (their table could not be created), if they are. */
    favouritesProblem?: string | null;
    /** Why how often charts were opened is not shown, if it is not. */
    usageProblem?: string | null;
    /** When the chart table started counting opens (the list's word; null: not said). */
    countingSince?: number | null;
    /** What the list says of the admins' clean-up by the gateway's clock (null: not said). */
    cleanUp?: CleanUpTimes | null;
    /** The charts nobody opens, as the gateway read them for an admin's clean-up (null: not asked). */
    unused?: UnusedCharts | null;
    /** Reads the charts nobody opens on the gateway (`on`), or puts that list away. */
    onUnused?(on: boolean): void;
    /** The charts deleted lately that the user may see, read while the Charts tab shows (null: not read). */
    deleted?: DeletedCharts | null;
    /**
     * Reads the recently deleted list (`on`, on the gateway, and again with every list) or puts it away;
     * absent: the user has none (not signed in, or no chart database).
     */
    onDeleted?(on: boolean): void;
    /** Reads the next page of the recently deleted list. */
    onMoreDeleted?(): void;
    /** Restores a chart of the recently deleted list. */
    onRestore?(c: DeletedChart): void;
    /** The configuration's tags, offered first. */
    chartTags?: string[];
    /** The user manages every chart (the configuration's admin role): the unused charts' quick filter. */
    isAdmin?: boolean;
    /** Delete a chart of the list (its owner or an admin), after a confirmation; `unused`: from the clean-up list. */
    onDeleteChart?(c: ChartSummary, unused: boolean): void;
    /** A Charts row's Rename and Share (its owner's, any chart for an admin): about that row's chart and revision. */
    onRenameChart?(c: ChartSummary): void;
    onShareChart?(c: ChartSummary): void;
    /** A Charts row's Copy link to chart: a link opening that saved chart as saved. */
    onCopyChartLink?(c: ChartSummary): void;
    /**
     * Where this browser keeps the people the list hides and the groups it shows closed (`chartList.peopleStorageKey`:
     * the configuration and the signed-in user); null: nothing kept (no chart database).
     */
    peopleKey?: string | null;
    /** How often a chart of the list was opened, per week. */
    onUsage?(c: ChartSummary): void;
    /** The gateway listed fewer charts than there are. */
    chartsTruncated?: boolean;
    /** Per chart, a star change on its way or refused. */
    starStatus?: Record<string, StarStatus>;
    currentChartId: string | null;
    /**
     * Changes when the chart switches to another configuration (other providers, roots and tags):
     * the tag tree and search start again, and answers asked before are not shown.
     */
    generation?: number;
    /**
     * The chart's hideTagsWithoutHistory prop (null: the configuration's), which the gateway applies:
     * a change starts the tag tree again and searches the query typed again.
     */
    hideTagsWithoutHistory?: boolean | null;
    browse(path: string | null): Promise<TagListing>;
    search(query: string): Promise<{ items: TagNode[]; complete: boolean }>;
    onTab(tab: Tab): void;
    onToggleTag(node: TagNode): void;
    /** A tag already on the chart was clicked: point out its pen. */
    onRevealTag?(path: string): void;
    /** The session user is signed in (else a reason to change something is to sign in). */
    signedIn?: boolean;
    /** A bound pen already on the chart: points it out (its checkbox removes it). */
    onRevealBound?(id: string): void;
    onToggleBound(id: string): void;
    /** Opens the editor of a new calculated pen or condition. */
    onAddDerived(kind: 'calc' | 'cond'): void;
    /** The Chain View or Capsule Time on, if any, with the capsules of its condition. */
    view?: ChartView | null;
    viewCapsules?: Capsule[];
    /** Turns a view of a condition on (or, the same again, off). */
    onView?(mode: ChartView['mode'], cond: string): void;
    /** The capsules a view shows: the last few, or those ticked. */
    onPick?(pick: CapsulePick): void;
    /** Capsule Time: the colour each capsule shown is drawn in, by its start, whether it was chosen, or the pens' own (the newest). */
    capsuleColors?: Map<number, { color?: string; chosen: boolean; own?: true }>;
    /** The colours of the pens a view draws: the newest capsule's, in Capsule Time. */
    penColors?: string[];
    /** Capsule Time: a colour chosen for a capsule (null: back to its default). */
    onCapsuleColor?(start: number, color: string | null): void;
    /** Capsule Time: its reference periods changed (pinned, renamed, removed). */
    onRefs?(refs: RefPeriod[]): void;
    /** The longest reference period the configuration lets a chart read (its maximum range): a longer one is not drawn. */
    maxRefSpan?: number;
    /** Opens a pen's settings. */
    onPenEdit(id: string): void;
    /** The pen whose settings are open, marked in the list. */
    editingPen?: string | null;
    /** The pens picked to edit together (multiEdit.ts), and whether a tap picks (Select, for touch). */
    penPick?: PenPick;
    picking?: boolean;
    /** A pen picked or put back: Ctrl or Cmd (or a tap while picking) one, Shift a range. */
    onPickPen?(id: string, gesture: PickGesture, order: string[]): void;
    /** Select on or off; off puts every pen back. */
    onPicking?(on: boolean): void;
    /** Picks every pen, or none. */
    onPickAll?(all: boolean): void;
    /** Opens the settings of the picked pens together. */
    onEditPicked?(): void;
    onPenChange(id: string, patch: Partial<PenState>): void;
    onPenRemove(id: string): void;
    onPenPlot(id: string, plot: number): void;
    onNoteRemove(id: string): void;
    onNoteOpen(id: string): void;
    onOpenChart(id: string): void;
    onRefreshCharts(): void;
    /** Stars a chart or takes the star off (or, when the user may not star, says why). */
    onStar?(id: string, on: boolean): void;
    /** Takes the stars off these charts (deleted, or no chart has the id). */
    onClearRemoved?(ids: string[]): void;
    onClose(): void;
    /** Out of sight while an editor takes its place (it keeps its state: open folders, search). */
    hidden?: boolean;
}

interface State {
    /** Counts the changes of the tag tree and search (TagTreeLoader), so the panel draws them. */
    tagTree: number;
    /** The capsule (by its start) whose ☆ that cannot pin it was pressed: why is said in its row. */
    pinWhy?: number | null;
    chartFilter: string;
    /** The filter text the list applies: `chartFilter` once typing pauses (`FILTER_PAUSE_MS`). */
    filterApplied: string;
    /**
     * How many groups are drawn (`GROUPS_SHOWN` more each "Show more groups"), and how many rows a group draws, by its
     * key, once its "Show more" was clicked (`GROUP_STEP` more each click, `moreRows`).
     */
    groupsShown: number;
    groupRows: Record<string, number>;
    chartGroup: ChartGroup;
    chartSort: ListSort;
    /** The tags picked in the filter: a chart must carry them all. */
    pickedTags: string[];
    /** How many tag chips show besides the picked ones (`chartList.CHIPS_SHOWN`, more with each "more"). */
    chipsLimit: number;
    /** The panel's inner width as last drawn: a long chart title is cut to two lines of it. */
    listW: number;
    /** The "+ Add…" menu under the pens is open. */
    addOpen: boolean;
    /** The chart whose row menu (⋯, where a pointer cannot hover) is open. */
    rowMenu?: string | null;
    /** Recently deleted is open under its heading (its count shows while it is closed). */
    deletedOpen?: boolean;
    /** The people hidden and the groups closed, as kept under `peopleOf` (the `peopleKey` they were read for). */
    people: PeoplePrefs;
    peopleOf: string | null;
    /** Hidden people is open at the end of the people (closed at first). */
    hiddenOpen: boolean;
    /** The hidden people's groups opened in place, by section key (never kept: they start closed). */
    hiddenShown: Record<string, boolean>;
    /** The person just hidden, said with Undo (`role="status"`), until another is or the list changes. */
    hidNotice: { person: string; name: string; key: string } | null;
    /** Counts the times a deleted row's restore days ended while shown (`watchRestoreEnds`), so it is drawn again. */
    restoreClock?: number;
}

/** How long typing in the charts filter pauses before the list applies it. */
const FILTER_PAUSE_MS = 150;
/** One empty list, so what the list is worked out from stays the same while nothing is there. */
const NONE: never[] = [];

const VIS_SVG = { viewBox: '0 0 16 16', width: 13, height: 13, 'aria-hidden': true } as const;
const VIS_ICON: Record<string, React.ReactElement> = {
    private: <svg {...VIS_SVG}><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5.3 7V5a2.7 2.7 0 015.4 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>,
    everyone: <svg {...VIS_SVG}><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M2 8h12M8 2c2 2.2 2 9.8 0 12M8 2c-2 2.2-2 9.8 0 12" fill="none" stroke="currentColor" strokeWidth="1.1" /></svg>,
    roles: <svg {...VIS_SVG}><circle cx="6" cy="5.5" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M1.8 13c.4-2.4 2.1-3.6 4.2-3.6s3.8 1.2 4.2 3.6" fill="none" stroke="currentColor" strokeWidth="1.3" /><circle cx="11.5" cy="6" r="1.8" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M11 9.6c1.8 0 3 1 3.3 3" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
};

/**
 * A reference period's name as typed: renamed as the focus leaves it or on Enter, the focus kept; a name the view prop
 * or a link gives it shown while it is not being typed in.
 */
class RefName extends React.Component<{ name: string; label: string; dataRef: string; onRename: (name: string) => string }> {
    private input = React.createRef<HTMLInputElement>();

    componentDidUpdate(prev: { name: string }): void {
        const el = this.input.current;
        if (el && prev.name !== this.props.name && el.value !== this.props.name && el.ownerDocument.activeElement !== el) el.value = this.props.name;
    }

    /** The name typed, as kept: a blank one refused gives the field its name back, white space squeezed shows so. */
    private take(el: HTMLInputElement): void {
        const kept = this.props.onRename(el.value);
        if (el.value !== kept) el.value = kept;
    }

    render(): React.ReactNode {
        return (
            <input ref={this.input} className="pcu-input pcu-input--small pcu-capsules__refname" defaultValue={this.props.name} maxLength={MAX_REF_NAME}
                aria-label={this.props.label} data-testid="pcu-ref-name" data-ref={this.props.dataRef}
                onBlur={(e) => this.take(e.currentTarget)}
                onKeyDown={(e) => { if (e.key === 'Enter') this.take(e.currentTarget); }} />
        );
    }
}

/**
 * Side panel: tag browser with search (TagTree), the chart's pens, and saved charts with tags.
 * It keeps the tag tree and search while it is open, whichever tab shows.
 */
export class SidePanel extends React.Component<SidePanelProps, State> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;

    state: State = { tagTree: 0, chartFilter: '', filterApplied: '', groupsShown: GROUPS_SHOWN, groupRows: {},
        pickedTags: [], chipsLimit: CHIPS_SHOWN,
        listW: 0, addOpen: false, ...SidePanel.keptPrefs(), ...SidePanel.keptPeople(this.props.peopleKey ?? null),
        hiddenOpen: false, hiddenShown: {}, hidNotice: null };

    /** The people hidden and groups closed this browser keeps under `key` (none for no key or no storage). */
    private static keptPeople(key: string | null): { people: PeoplePrefs; peopleOf: string | null } {
        if (!key) return { people: NO_PEOPLE, peopleOf: null };
        let raw: string | null = null;
        try {
            raw = window.localStorage.getItem(key);
        } catch {
            // (No storage: none hidden or closed.)
        }
        return { people: readPeople(raw), peopleOf: key };
    }

    /** Keeps `people` under the panel's key and shows them (held while the panel is open without storage). */
    private setPeople(people: PeoplePrefs, then?: () => void) {
        if (people === this.state.people) {
            then?.();
            return;
        }
        this.setState({ people }, then);
        const key = this.state.peopleOf;
        if (!key) return;
        try {
            if (people.hidden.length || people.collapsed.length) window.localStorage.setItem(key, writePeople(people));
            else window.localStorage.removeItem(key);
        } catch {
            // (No storage: the choice holds while the panel is open.)
        }
    }

    /** How this browser last grouped and sorted the list. */
    private static keptPrefs(): { chartGroup: ChartGroup; chartSort: ListSort } {
        let raw: string | null = null;
        try {
            raw = window.localStorage.getItem(LIST_PREFS_KEY);
        } catch {
            // (No storage: the defaults.)
        }
        const prefs = readPrefs(raw);
        return { chartGroup: prefs.group, chartSort: prefs.sort };
    }
    private tags = new TagTreeLoader({
        browse: (path) => this.props.browse(path),
        search: (query) => this.props.search(query),
        changed: () => { if (this.mounted) this.setState((s) => ({ tagTree: s.tagTree + 1 })); }
    });
    private measureTitle = textMeasurer('13px "Noto Sans", "Segoe UI", system-ui, sans-serif');
    /** A row's meta line (owner, opens) and its tag chips, as drawn: 11 px. */
    private measureMeta = textMeasurer('11px "Noto Sans", "Segoe UI", system-ui, sans-serif');
    private measureTag = this.measureMeta;

    private readWidth() {
        const w = this.aside.current?.clientWidth ?? 0;
        if (w && Math.abs(w - this.state.listW) > 2) this.setState({ listW: w });
    }
    private mounted = false;
    private aside = React.createRef<HTMLElement>();
    private unwatch: () => void = () => undefined;

    componentDidMount(): void {
        this.mounted = true;
        this.tags.start();
        // (Its lists scroll their last rows above anything the page floats over the panel's bottom.)
        this.unwatch = watchCover(() => this.aside.current, () => this.aside.current);
        this.readWidth();
        document.addEventListener('pointerdown', this.outsideRowMenu, true);
        this.askDeleted();
    }

    /** A row's menu closes at a tap or click anywhere but in it. */
    private outsideRowMenu = (e: PointerEvent) => {
        if (!this.state.rowMenu) return;
        const t = e.target as Element | null;
        if (!t?.closest?.('.pcu-chart__more')) this.setState({ rowMenu: null });
    };

    /** The ⋯ button of each row menu by its key (section and chart: a chart is listed in several sections). */
    private moreButtons = new Map<string, HTMLButtonElement>();

    /** Closes a row's menu, the focus back on the ⋯ button that opened it. */
    private closeRowMenu(key: string) {
        this.setState({ rowMenu: null }, () => this.moreButtons.get(key)?.focus());
    }

    /**
     * A row's ⋯ menu opened or closed by its button; opened from the keyboard (Enter or Space, which click
     * with no pointer), the focus goes to its first item, as the toolbar's menus do.
     */
    private toggleRowMenu(key: string, e: React.MouseEvent) {
        const opening = this.state.rowMenu !== key;
        const byKeyboard = opening && e.detail === 0;
        this.setState({ rowMenu: opening ? key : null }, () => {
            if (byKeyboard) this.rowMenuItems(key)[0]?.focus();
        });
    }

    /** The items of a row's open ⋯ menu. */
    private rowMenuItems(key: string): HTMLButtonElement[] {
        const list = this.moreButtons.get(key)?.parentElement?.querySelector('.pcu-chart__menu');
        return Array.from(list?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    }

    /** The keys of a row's open ⋯ menu: Escape closes it, its button focused; the arrows, Home and End move. */
    private rowMenuKey(key: string, e: React.KeyboardEvent) {
        if (this.state.rowMenu !== key) return;
        if (e.key === 'Escape') {
            e.stopPropagation();
            this.closeRowMenu(key);
            return;
        }
        const items = this.rowMenuItems(key);
        const next = menuStep(items.indexOf(document.activeElement as HTMLButtonElement), items.length, e.key);
        if (next === null) return;
        e.preventDefault();
        items[next].focus();
    }

    componentDidUpdate(prev: SidePanelProps, prevState: State): void {
        this.readWidth();
        // Escape or Select none can remove the focused action from the bar.
        if ((prev.picking || prev.penPick?.ids.length) && !this.props.picking && !this.props.penPick?.ids.length
            && document.activeElement === document.body && !this.props.hidden) {
            this.aside.current?.querySelector<HTMLElement>('[data-testid=pcu-pens-select]')?.focus();
        }
        if (this.moreFocus && prevState.groupRows !== this.state.groupRows) {
            const { key, from } = this.moreFocus;
            this.moreFocus = null;
            const lists = this.aside.current?.querySelectorAll<HTMLUListElement>('ul[data-key]');
            if (lists) focusNewRow(lists, key, from);
        }
        if (prev.deleted !== this.props.deleted || prevState.deletedOpen !== this.state.deletedOpen
            || prevState.restoreClock !== this.state.restoreClock) this.watchRestoreEnds();
        // (Another configuration: the tag tree and search start again. The chart's own choice of listing
        // tags without history: the tree starts again, and the query typed is searched again.)
        if (prev.generation !== this.props.generation) {
            this.tags.restart();
            // (The Charts tab's filters were about the charts of the configuration before.)
            if (this.state.pickedTags.length || this.state.chipsLimit !== CHIPS_SHOWN || this.state.rowMenu) {
                this.setState({ pickedTags: [], chipsLimit: CHIPS_SHOWN, rowMenu: null });
            }
        } else if (prev.hideTagsWithoutHistory !== this.props.hideTagsWithoutHistory) this.tags.restart(true);
        // (Another configuration or user: their own people hidden and groups closed.)
        if ((this.props.peopleKey ?? null) !== this.state.peopleOf) {
            this.setState({ ...SidePanel.keptPeople(this.props.peopleKey ?? null), hiddenShown: {}, hidNotice: null, hiddenOpen: false });
        } else if (prev.charts !== this.props.charts && this.props.charts && !this.props.chartsTruncated && this.state.peopleOf) {
            // (People no chart of the whole list is of any more are not kept: never from a list the gateway cut.)
            const favs = (this.props.favourites ?? []).map((f) => f.chart).filter((c): c is ChartSummary => !!c);
            this.setPeople(prunePeople(this.state.people, [...this.props.charts, ...favs]));
        }
        // (The clean-up held while its chip cannot be pressed, no longer an admin's or without counted opens:
        // put away, so it is not read on with every list nor shown again once the chip comes back.)
        const p = this.props;
        if (p.unused && (!p.isAdmin || countingTooYoung(p.cleanUp))) p.onUnused?.(false);
        this.askDeleted();
        this.focusAfterRestore();
    }

    /**
     * A restore pressed while its Restore had the focus: the rows as they were then, whether it was seen on its way
     * (so a state before the restore started is not taken for its end), and once it failed, the list it failed
     * with (`failedWith`) and when (`failedAt`, on the monotonic clock), until the list read after it comes: dropped
     * when that read fails or takes longer than `RESTORE_FOCUS_WAIT_MS`, so the focus never moves long after.
     */
    private restoreFocus: { id: string; rows: string[]; started: boolean; failedWith?: unknown; failedAt?: number } | null = null;
    private deletedSection = React.createRef<HTMLDivElement>();

    /**
     * Once a restore pressed from the keyboard's focus is done: restored (its row gone), the focus goes to the
     * next row's Restore, else the one before, else the heading; failed (its row still there), back on its own
     * Restore, which its wait disabled and so took the focus from; and when the list read after the failure no
     * longer has its row (restored elsewhere), on to the next row's Restore or the heading
     * (`restoreFocusTarget`). Only while the focus is on nothing or on that Restore: never from another control.
     */
    private focusAfterRestore(): void {
        const r = this.restoreFocus;
        const d = this.props.deleted;
        if (!r) return;
        // (Failed, and the list read after it failed too or is late: nothing more is moved.)
        if (r.failedAt !== undefined && (!d?.items || d.error || performance.now() - r.failedAt > RESTORE_FOCUS_WAIT_MS)) {
            this.restoreFocus = null;
            return;
        }
        if (!d?.items) return;
        if (d.restoring.includes(r.id)) {
            r.started = true;
            return;
        }
        if (!r.started) return;
        // (Failed: waiting for the list read after it, which may no longer have the row.)
        if (r.failedWith !== undefined && r.failedWith === d.items) return;
        const section = this.deletedSection.current;
        if (!section) {
            this.restoreFocus = null;
            return;
        }
        const buttons = Array.from(section.querySelectorAll<HTMLButtonElement>('[data-testid="pcu-deleted-restore"]'));
        const active = document.activeElement;
        const on = !active || active === document.body || !active.isConnected ? 'nothing'
            : buttons.some((b) => b === active && b.dataset.id === r.id) ? 'own' : 'elsewhere';
        const now = buttons.filter((b) => !b.disabled).map((b) => b.dataset.id ?? '');
        const to = restoreFocusTarget(on, r.rows, r.id, now);
        // (Its row still there after the failure: watched once more, for the list read after it.)
        const watch = r.failedWith === undefined && d.items.some((c) => c.id === r.id) && to !== undefined;
        this.restoreFocus = watch ? { ...r, failedWith: d.items, failedAt: performance.now() } : null;
        if (to === undefined) return;
        const target = to === null ? section.querySelector<HTMLButtonElement>('[data-testid="pcu-deleted-toggle"]')
            : buttons.find((b) => b.dataset.id === to);
        if (target && target !== active) target.focus();
    }

    /** The configuration generation Recently deleted was last asked for: asked once for each. */
    private deletedAskedFor: number | null = null;

    /**
     * Recently deleted read once the Charts tab shows, so its heading says how many there are while it is
     * closed; the chart reads it again with every list from then on.
     */
    private askDeleted() {
        const p = this.props;
        if (p.tab !== 'charts' || !p.onDeleted || p.deleted || this.deletedAskedFor === (p.generation ?? 0)) return;
        this.deletedAskedFor = p.generation ?? 0;
        p.onDeleted(true);
    }

    /** Picks a tag in the filter, or takes it off when it is picked (a chip above the list, or in a row). */
    private togglePicked(tag: string) {
        this.setState({ pickedTags: togglePicked(this.state.pickedTags, tag) });
    }

    /** The filter text typed waits for typing to pause before the list applies it. */
    private filterTimer: number | null = null;
    /** The list, its groups and chips as last worked out, and what they were worked out from. */
    private listMemo: { inputs: unknown[]; list: ChartSummary[]; sections: Section<ChartSummary>[]; chips: TagChip[];
        people: { shown: Section<ChartSummary>[]; hidden: Section<ChartSummary>[]; hiddenMatches: number }; totals: Map<string, number>;
        hiddenPeople: number } | null = null;
    /** Tells this panel's group lists apart from another chart's on the page (`aria-controls`). */
    private uid = Math.random().toString(36).slice(2, 8);

    /**
     * Hides a person (their ⋯, Person grouping): kept, said with Undo in the people's status line, and the focus on
     * the next person's heading (else the one before, else Hidden people), as the heading it was on goes.
     */
    private hidePerson(person: string, name: string, key: string, shown: Section<ChartSummary>[]) {
        const keys = shown.map((x) => x.key);
        const at = keys.indexOf(key);
        const next = keys[at + 1] ?? keys[at - 1] ?? null;
        this.setState({ rowMenu: null, hidNotice: { person, name, key } });
        this.setPeople(hidePerson(this.state.people, person, true), () => {
            const root = this.aside.current;
            const to = next ? root?.querySelector<HTMLElement>(`[data-testid=pcu-person-toggle][data-key="${CSS.escape(next)}"]`) : null;
            (to ?? root?.querySelector<HTMLElement>('[data-testid=pcu-hidden-toggle]'))?.focus();
        });
    }

    /** Shows a hidden person again (their ⋯ under Hidden people, or Undo): the focus on their heading in the list. */
    private showPerson(person: string, key: string) {
        this.setState({ rowMenu: null, hidNotice: null });
        this.setPeople(hidePerson(this.state.people, person, false), () => {
            this.aside.current?.querySelector<HTMLElement>(`[data-testid=pcu-person-toggle][data-key="${CSS.escape(key)}"]`)?.focus();
        });
    }

    private typeFilter(text: string) {
        this.setState({ chartFilter: text });
        if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
        this.filterTimer = window.setTimeout(() => {
            this.filterTimer = null;
            if (this.mounted) this.setState({ filterApplied: text });
        }, FILTER_PAUSE_MS);
    }

    private setFilter(text: string) {
        if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
        this.filterTimer = null;
        this.setState({ chartFilter: text, filterApplied: text });
    }

    /**
     * Opens or closes Recently deleted; opened again a while after it was read (`chartList.deletedStale`), it is read
     * again, what it showed staying until the answer comes, unless a read of it is on its way, a page too (`chartList.readsOnOpen`).
     */
    private toggleDeleted(open: boolean) {
        this.setState({ deletedOpen: open });
        // (Not while a read of it is on its way, a page of Show more too: the first, or one after a failure, already
        // reads it.)
        const d = this.props.deleted;
        if (open && readsOnOpen(d, performance.now())) this.props.onDeleted?.(true);
    }

    /** The group whose "Show more" was clicked and the rows it drew before: its first new row takes the focus. */
    private moreFocus: { key: string; from: number } | null = null;

    /** "Show more" of the group `key`: `GROUP_STEP` more rows drawn, the focus on the first of them. */
    private showMore(key: string, drawn: number) {
        this.moreFocus = { key, from: drawn };
        this.setState({ groupRows: moreRows(this.state.groupRows, key) });
    }

    /** Draws Recently deleted again as the next row's restore days end, so its Restore is disabled with why. */
    private restoreEndTimer: number | null = null;

    private watchRestoreEnds() {
        if (this.restoreEndTimer !== null) window.clearTimeout(this.restoreEndTimer);
        this.restoreEndTimer = null;
        const d = this.props.deleted;
        if (!this.mounted || !this.state.deletedOpen || !d?.items) return;
        const wait = nextRestoreEnd(d.items, performance.now());
        if (wait === null) return;
        this.restoreEndTimer = window.setTimeout(() => {
            this.restoreEndTimer = null;
            if (this.mounted) this.setState((s) => ({ restoreClock: (s.restoreClock ?? 0) + 1 }));
        }, wait);
    }

    componentWillUnmount(): void {
        if (this.filterTimer !== null) window.clearTimeout(this.filterTimer);
        if (this.restoreEndTimer !== null) window.clearTimeout(this.restoreEndTimer);
        // (The clean-up list is the component's: put away with the panel, so it is not read on with every list.)
        if (this.props.unused) this.props.onUnused?.(false);
        if (this.props.deleted) this.props.onDeleted?.(false);
        this.unwatch();
        document.removeEventListener('pointerdown', this.outsideRowMenu, true);
        this.mounted = false;
        this.tags.close();
    }

    private renderTags() {
        const tr = this.context;
        const p = this.props;
        const q = this.tags.state.query.trim().toLowerCase();
        const bound = p.bound.filter((b) => !q || b.name.toLowerCase().includes(q));
        return (
            <div className="pcu-panel__body">
                <TagTree tree={this.tags} readOnly={p.readOnly} onPaths={p.onPaths} onToggleTag={p.onToggleTag} onRevealTag={p.onRevealTag} />
                {bound.length > 0 && (
                    <div className="pcu-section">
                        <h4 className="pcu-h">{tr('Bound pens')}</h4>
                        <ul className="pcu-tree pcu-tree-results" role="tree" aria-label={tr('Bound pens')}>
                            {bound.map((b, bi) => {
                                const on = p.onBound.has(b.id);
                                return (
                                    <li key={b.id} role="none">
                                        <div role="treeitem" tabIndex={bi === 0 ? 0 : -1} aria-selected={on} aria-pressed={on}
                                            className={`pcu-tree__row pcu-tree__tag${on ? ' pcu-tree__tag--on' : ''}`}
                                            aria-disabled={p.readOnly || undefined} data-testid="pcu-bound" data-id={b.id}
                                            style={{ paddingLeft: 6 }}
                                            title={`${plural(b.points, 'point', tr)}${b.skipped ? ', ' + tr('{0} without a readable time', plural(b.skipped, 'row', tr)) : ''}\n${tr('From a binding on this view')}`}
                                            onClick={() => { if (on) p.onRevealBound?.(b.id); else if (!p.readOnly) p.onToggleBound(b.id); }}
                                            onKeyDown={(e) => treeKey(e, () => { if (!p.readOnly) p.onToggleBound(b.id); })}>
                                            <input type="checkbox" className="pcu-tree__check pcu-tree__check--live" checked={on} tabIndex={-1} aria-hidden="true"
                                                disabled={p.readOnly} data-testid="pcu-bound-check"
                                                onClick={(e) => e.stopPropagation()} onChange={() => p.onToggleBound(b.id)} />
                                            {ICONS.bound}
                                            <span className="pcu-tree__name">{b.name}</span>
                                            {b.unit && <span className="pcu-tree__unit">{b.unit}</span>}
                                            {on && <span className="pcu-sr">{tr('on the chart')}</span>}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                )}
            </div>
        );
    }

    private pickHint() {
        const tr = this.context;
        return /^Mac|^iPhone|^iPad|^iPod/.test(navigator.platform)
            ? tr('Cmd-click or Shift-click to select pens and edit them together')
            : tr('Ctrl-click or Shift-click to select pens and edit them together');
    }

    private renderPen(r: PenRow, order: string[]) {
        const tr = this.context;
        const p = this.props;
        const open = p.editingPen === r.pen.id;
        const canPick = !p.readOnly && !!p.onPickPen && order.length >= 2;
        const picked = canPick && !!p.penPick?.ids.includes(r.pen.id);
        const hint = p.picking ? tr('Select {0}', r.name)
            : tr(r.discrete ? 'Click for its settings' : 'Click for its settings; drag onto another plot to move it');
        // (Ctrl or Cmd picks one, Shift a range; while Select is on a tap picks. A plain click opens the pen's settings.)
        const gesture = (e: React.MouseEvent): PickGesture | null => !canPick ? null
            : e.shiftKey ? 'range' : e.ctrlKey || e.metaKey || p.picking ? 'toggle' : null;
        return (
            <li key={r.pen.id} className={`pcu-pen${open ? ' pcu-pen--editing' : ''}${picked ? ' pcu-pen--picked' : ''}`} data-testid="pcu-pen"
                data-id={r.pen.id} data-plot={r.plot} data-picked={picked || undefined}
                draggable={!p.readOnly && !p.picking}
                onDragStart={(e) => {
                    setPenDrag(e, p.dragScope ?? '', r.pen.id);
                    // (Dropped into a calculation's expression: that pen, made one of its inputs there.)
                    e.dataTransfer.setData('text/plain', `{#${r.pen.id}}`);
                    e.dataTransfer.effectAllowed = 'copyMove';
                }}>
                <div className="pcu-pen__row">
                    {p.picking && !p.readOnly && (
                        <input type="checkbox" className="pcu-pen__pick" checked={picked} aria-label={tr('Select {0}', r.name)} data-testid="pcu-pen-pick"
                            onChange={() => p.onPickPen?.(r.pen.id, 'toggle', order)} />
                    )}
                    {/* (While Select is on, the box beside a pen is the one that picks it: no second box beside it.) */}
                    {!p.picking && (
                        <input type="checkbox" checked={r.pen.visible} aria-label={tr('Show {0}', r.name)}
                            onChange={(e) => p.onPenChange(r.pen.id, { visible: e.target.checked })} />
                    )}
                    {/* A step lane with states has a colour per state, not one: its swatch shows them and opens their editor. */}
                    {r.discrete && r.states && r.states.length > 0 ? (
                        <button type="button" className="pcu-pen__color pcu-pen__color--states" data-testid="pcu-pen-states-swatch"
                            aria-label={tr('State colours of {0}', r.name)} title={tr('A colour per state: click to set them')} disabled={p.readOnly}
                            style={{ background: stateStripes(r.states.map((st) => themedCss(st.color))) }}
                            aria-haspopup="dialog" onClick={() => p.onPenEdit(r.pen.id)} />
                    ) : (
                        <input type="color" className="pcu-pen__color" value={toHex(r.pen.color)} aria-label={tr('Colour of {0}', r.name)}
                            disabled={p.readOnly} onChange={(e) => p.onPenChange(r.pen.id, { color: e.target.value })} />
                    )}
                    {p.readOnly ? (
                        <span className="pcu-pen__name" title={r.source}>
                            {r.name}{r.unit ? <span className="pcu-tree__unit"> {r.unit}</span> : null}
                            <span className="pcu-pen__src">{r.source}</span>
                        </span>
                    ) : (
                        <button type="button" className="pcu-pen__name" aria-haspopup={p.picking ? undefined : 'dialog'} data-testid="pcu-pen-edit"
                            aria-pressed={canPick ? picked : undefined}
                            title={`${r.source}\n${hint}${canPick && !p.picking ? '\n' + this.pickHint() : ''}`}
                            // (Shift-click picks a range: no text selected by it.)
                            onMouseDown={(e) => { if (e.shiftKey && canPick) e.preventDefault(); }}
                            onClick={(e) => {
                                const g = gesture(e);
                                if (g) {
                                    // Safari leaves focus on the page after a button click. Keep Escape in this chart.
                                    e.currentTarget.focus({ preventScroll: true });
                                    p.onPickPen!(r.pen.id, g, order);
                                } else p.onPenEdit(r.pen.id);
                            }}>
                            {r.name}{r.unit ? <span className="pcu-tree__unit"> {r.unit}</span> : null}
                            <span className="pcu-pen__src">{r.source}</span>
                        </button>
                    )}
                    {!p.readOnly && (
                        <button type="button" className="pcu-icon" aria-label={tr('Remove {0}', r.name)} title={tr('Remove from the chart')}
                            data-testid="pcu-pen-remove" onClick={() => p.onPenRemove(r.pen.id)}>×</button>
                    )}
                </div>
                {r.error && <div className="pcu-error">{r.error}</div>}
                {!r.error && <div className="pcu-pen__stat">{penStat(r, tr)}</div>}
                {!r.error && r.condition && this.renderConditionViews(r)}
                {p.view?.cond === r.pen.id && this.renderCapsules()}
                {!r.error && r.overrun && <div className="pcu-error">{tr('Live values came faster than the chart can take: some were skipped, and no history read since shows that all of them were stored.')}</div>}
            </li>
        );
    }

    /** A condition's two views, each a toggle: the capsules end to end, or over each other. */
    private renderConditionViews(r: PenRow) {
        const tr = this.context;
        const p = this.props;
        if (!p.onView) return null;
        const on = (mode: ChartView['mode']) => p.view?.mode === mode && p.view.cond === r.pen.id;
        const none = !r.condition?.viewable;
        const why = r.condition?.count ? tr('Its period began before this range: a view lays out periods from their start') : tr('No period of it in this range');
        const btn = (mode: ChartView['mode'], glyph: string, label: string, title: string) => (
            <button type="button" className={`pcu-btn pcu-btn--small pcu-condview${on(mode) ? ' pcu-btn--on' : ''}`} aria-pressed={on(mode)}
                data-testid={`pcu-cond-${mode}`} disabled={none && !on(mode)} title={none ? why : title}
                onClick={() => p.onView!(mode, r.pen.id)}><span aria-hidden="true">{glyph}</span> {label}</button>
        );
        return (
            <div className="pcu-condviews" role="group" aria-label={tr('Views of {0}', r.name)}>
                {btn('chain', '⛓', tr('Chain View'), tr('Only its periods, end to end, the time between them cut out'))}
                {btn('capsule', '⧉', tr('Capsule Time'), tr('Its periods laid over each other from their start, to compare them'))}
            </div>
        );
    }

    /** The capsules a view shows (Last N, or those ticked), with their start and duration, newest first. */
    private renderCapsules() {
        const tr = this.context;
        const p = this.props;
        const v = p.view;
        const caps = p.viewCapsules ?? [];
        if (!v || !p.onPick) return null;
        const picked = new Set(pickedCapsules(caps, v.pick).map((c) => c.start));
        // (Picked and not shown: Capsule Time's reference periods take the place of the oldest, viewData.shownCapsules.)
        const drawn = readableRefs(v, p.maxRefSpan ?? Infinity);
        const shown = new Set(shownCapsules(drawn, caps).map((c) => c.start));
        const refs = drawn.mode === 'capsule' ? drawn.refs?.length ?? 0 : 0;
        const crowded = refs === 1
            ? tr('Not shown: the reference period takes the place of the oldest (at most {0} periods with them)', MAX_PICKED)
            : tr('Not shown: the {0} reference periods take the place of the oldest (at most {1} periods with them)', refs, MAX_PICKED);
        const ticked = 'starts' in v.pick;
        const last = 'last' in v.pick ? v.pick.last : 0;
        return (
            <div className="pcu-capsules" data-testid="pcu-capsules">
                <div className="pcu-capsules__head">
                    <label className="pcu-small">{tr('Show')}
                        <select className="pcu-input pcu-input--small" value={ticked ? 'ticked' : String(last)} data-testid="pcu-capsules-last"
                            onChange={(e) => { if (e.target.value !== 'ticked') p.onPick!({ last: Number(e.target.value) }); }}>
                            {/* (A number the view prop or a link gave that is not one of the choices: listed too.) */}
                            {[...new Set([...LAST_CHOICES, ...(last ? [last] : [])])].sort((a, b) => a - b)
                                .map((n) => <option key={n} value={n}>{n === 1 ? tr('the last one') : tr('the last {0}', n)}</option>)}
                            {ticked && <option value="ticked">{tr('those ticked ({0})', picked.size)}</option>}
                        </select>
                    </label>
                    <span className="pcu-muted pcu-small">{tr('of {0}', plural(caps.length, 'period', tr))}{caps.length > MAX_PICKED ? ', ' + tr('at most {0}', MAX_PICKED) : ''}</span>
                </div>
                {caps.length === 0 ? <p className="pcu-muted pcu-small">{tr('No period of the condition starts in this range.')}</p> : (
                    <ul className="pcu-capsules__list">
                        {caps.slice().reverse().map((c) => (
                            <li key={c.start} className="pcu-capsules__row">
                                {this.renderCapsuleColor(c)}
                                <label className="pcu-capsules__item" data-testid="pcu-capsule">
                                    <input type="checkbox" checked={picked.has(c.start)} onChange={() => p.onPick!(togglePick(caps, v.pick, c.start))}
                                        disabled={!picked.has(c.start) && picked.size >= MAX_PICKED} />
                                    <span className="pcu-capsules__start">{formatLong(c.start, p.tz)}</span>
                                    <span className="pcu-capsules__dur" {...(picked.has(c.start) && !shown.has(c.start) ? { title: crowded } : {})}>
                                        {durationText(c.end - c.start)}{c.open ? ', ' + tr('still open') : ''}{picked.has(c.start) && !shown.has(c.start) ? ', ' + tr('not shown') : ''}</span>
                                </label>
                                {this.renderPin(c)}
                            </li>
                        ))}
                    </ul>
                )}
                {this.renderRefs()}
            </div>
        );
    }

    /** Capsule Time: a closed period pinned as a reference, kept whatever range the chart shows. */
    private renderPin(c: Capsule) {
        const tr = this.context;
        const p = this.props;
        const v = p.view;
        if (v?.mode !== 'capsule' || !p.onRefs || c.open) return null;
        const refs = v.refs ?? [];
        const when = formatLong(c.start, p.tz);
        if (refs.some((r) => r.start === c.start && r.end === c.end)) {
            return <span className="pcu-capsules__pinned" role="img" title={tr('A reference period')} aria-label={tr('The period from {0} is a reference', when)}>★</span>;
        }
        const full = refs.length >= MAX_REFS;
        // (A chart keeps no longer one: refsOf.)
        const long = c.end - c.start > MAX_REF_SPAN;
        // (Only a period with its own edges: not one the range cuts, one that meets a time of no value, nor one whose edges came
        // from aggregated slices.)
        const cut = !!(c.before || c.after);
        const rough = !!c.rough;
        const why = cut ? tr('The chart\'s range cuts this period: show all of it to pin it')
            : c.unsure ? tr('The condition has no value where this period starts or ends (bad quality or a gap): when it turned is not known')
            : rough ? tr('Its edges are known only roughly, from aggregated data: zoom in to pin it')
            : long ? tr('A reference period is {0} at most', durationText(MAX_REF_SPAN)) : full ? tr('At most {0} reference periods', MAX_REFS) : null;
        // (One that cannot pin stays focusable and says why, in its name and, once pressed, in its row: a tooltip alone
        // is not seen by touch or the keyboard.)
        return (
            <>
                <button type="button" className="pcu-icon pcu-capsules__pin" data-testid="pcu-capsule-pin" aria-disabled={why ? true : undefined}
                    aria-label={why ? tr('Pin the period from {0} as a reference: not possible. {1}', when, why) : tr('Pin the period from {0} as a reference', when)}
                    title={why ?? tr('Pin as a reference: kept, by its name, whatever range the chart shows')}
                    onClick={(e) => {
                        if (why) {
                            this.setState({ pinWhy: c.start });
                            return;
                        }
                        // (The ☆ becomes the ★ of a reference, which takes no focus: the focus goes to its name to type.)
                        const row = e.currentTarget.closest('[data-testid=pcu-capsules]');
                        p.onRefs!([...refs, { name: `Reference ${when}`.slice(0, MAX_REF_NAME), start: c.start, end: c.end }]);
                        requestAnimationFrame(() => row?.querySelector<HTMLElement>(`[data-testid=pcu-ref-name][data-ref="${c.start}:${c.end}"]`)?.focus());
                    }}>☆</button>
                {why && this.state.pinWhy === c.start && <span className="pcu-chart__why pcu-capsules__why" role="status" data-testid="pcu-pin-why">{why}</span>}
            </>
        );
    }

    /** Capsule Time: its reference periods, each renamed or removed here. */
    private renderRefs() {
        const tr = this.context;
        const p = this.props;
        const v = p.view;
        const refs = v?.mode === 'capsule' ? v.refs ?? [] : [];
        if (!refs.length || !p.onRefs) return null;
        // (The name kept: a blank one keeps the name it had.)
        const rename = (i: number, name: string): string => {
            const clean = name.replace(/\s+/g, ' ').trim().slice(0, MAX_REF_NAME);
            if (!clean) return refs[i].name;
            if (clean !== refs[i].name) p.onRefs!(refs.map((r, k) => (k === i ? { ...r, name: clean } : r)));
            return clean;
        };
        return (
            <div className="pcu-capsules__refs" data-testid="pcu-refs">
                <span className="pcu-small pcu-capsules__refshead">{tr('Reference periods, drawn thick and dashed')}</span>
                <ul className="pcu-capsules__list">
                    {refs.map((r, i) => (
                        // (Keyed by its period: a rename keeps the row, so the focus stays where Tab or a click takes it.)
                        <li key={`${r.start}:${r.end}`} className="pcu-capsules__row" data-testid="pcu-ref">
                            <RefName name={r.name} label={tr('Name of the reference period from {0}', formatLong(r.start, p.tz))}
                                dataRef={`${r.start}:${r.end}`} onRename={(name) => rename(i, name)} />
                            <span className="pcu-capsules__dur" title={tr(r.end - r.start > (p.maxRefSpan ?? Infinity)
                                ? 'From {0}. Not drawn: longer than the maximum range this chart\'s configuration allows' : 'From {0}', formatLong(r.start, p.tz))}>
                                {durationText(r.end - r.start)}{r.end - r.start > (p.maxRefSpan ?? Infinity) ? ', ' + tr('not drawn: longer than the maximum range') : ''}</span>
                            <button type="button" className="pcu-icon" data-testid="pcu-ref-remove" aria-label={tr('Remove the reference period {0}', r.name)}
                                onClick={(e) => {
                                    // (Focus the adjacent name, a pin, or the period selector when there are no pins.)
                                    const list = e.currentTarget.closest('[data-testid=pcu-capsules]');
                                    const left = refs.filter((_, k) => k !== i);
                                    const next = left[Math.min(i, left.length - 1)];
                                    p.onRefs!(left);
                                    requestAnimationFrame(() => {
                                        const name = next && list?.querySelector<HTMLElement>(`[data-testid=pcu-ref-name][data-ref="${next.start}:${next.end}"]`);
                                        (name ?? list?.querySelector<HTMLElement>('[data-testid=pcu-capsule-pin]')
                                            ?? list?.querySelector<HTMLElement>('[data-testid=pcu-capsules-last]'))?.focus();
                                    });
                                }}>×</button>
                        </li>
                    ))}
                </ul>
            </div>
        );
    }

    /** Capsule Time: a shown capsule's colour, which a click changes, and a way back to its default. */
    private renderCapsuleColor(c: Capsule) {
        const tr = this.context;
        const p = this.props;
        const col = p.view?.mode === 'capsule' ? p.capsuleColors?.get(c.start) : undefined;
        if (col?.own) {
            // (The newest: each pen's own colour, which the pen's swatch above changes.)
            const pens = (p.penColors ?? []).slice(0, 4);
            const fill = pens.length > 1 ? `linear-gradient(90deg, ${pens.map((x, i) => `${x} ${(i * 100) / pens.length}% ${((i + 1) * 100) / pens.length}%`).join(', ')})` : pens[0];
            return (
                <span className="pcu-capsules__color">
                    <span className="pcu-capsules__own" style={{ background: fill }} data-testid="pcu-capsule-own"
                        title={tr('The newest period is drawn in each pen\'s own colour: change it with the pen\'s swatch')} />
                </span>
            );
        }
        if (!col?.color || !p.onCapsuleColor) return p.view?.mode === 'capsule' ? <span className="pcu-capsules__color" /> : null;
        const when = formatLong(c.start, p.tz);
        return (
            <span className="pcu-capsules__color">
                <input type="color" value={toHex(col.color)} aria-label={tr('Colour of the period from {0}', when)} data-testid="pcu-capsule-color"
                    title={tr('Its colour in Capsule Time, on every pen')} onChange={(e) => p.onCapsuleColor!(c.start, e.target.value)} />
                {col.chosen && <button type="button" className="pcu-icon pcu-capsules__reset" aria-label={tr('Default colour for the period from {0}', when)}
                    title={tr('Back to its default colour')} data-testid="pcu-capsule-color-reset" onClick={() => p.onCapsuleColor!(c.start, null)}>↺</button>}
            </span>
        );
    }

    /** "+ Add…" under the pens: a calculated pen or a condition, made from the pens on the chart. */
    private renderAdd() {
        const tr = this.context;
        const p = this.props;
        if (p.readOnly) return null;
        const close = (focus: boolean) => {
            this.setState({ addOpen: false });
            if (focus) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid=pcu-add-menu]')?.focus());
        };
        const pick = (kind: 'calc' | 'cond') => { this.setState({ addOpen: false }); p.onAddDerived(kind); };
        return (
            <div className="pcu-menu pcu-addmenu" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) this.setState({ addOpen: false }); }}
                onKeyDown={(e) => {
                    if (e.key === 'Escape' && this.state.addOpen) { e.stopPropagation(); close(true); }
                    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.state.addOpen) {
                        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]'));
                        const i = items.indexOf(document.activeElement as HTMLElement);
                        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1) + items.length) % items.length]?.focus();
                        e.preventDefault();
                    }
                }}>
                <button type="button" className="pcu-btn pcu-btn--wide" data-testid="pcu-add-menu" aria-haspopup="menu" aria-expanded={this.state.addOpen}
                    onClick={(e) => {
                        const byKeyboard = e.detail === 0;
                        this.setState((s) => ({ addOpen: !s.addOpen }), () => {
                            if (byKeyboard && this.state.addOpen) document.querySelector<HTMLElement>('[data-testid=pcu-add-calc]')?.focus();
                        });
                    }}>{tr('+ Add…')}</button>
                {this.state.addOpen && (
                    <div className="pcu-menu__list pcu-addmenu__list" role="menu">
                        <button type="button" role="menuitem" data-testid="pcu-add-calc" onClick={() => pick('calc')}>
                            <span className="pcu-addmenu__glyph" aria-hidden="true">ƒ</span>
                            <span><b>{tr('Calculated pen')}</b><span className="pcu-addmenu__hint">{tr('A value worked out from other pens: a sum, a rate, a scale')}</span></span>
                        </button>
                        <button type="button" role="menuitem" data-testid="pcu-add-cond" onClick={() => pick('cond')}>
                            <span className="pcu-addmenu__glyph" aria-hidden="true">▭</span>
                            <span><b>{tr('Condition')}</b><span className="pcu-addmenu__hint">{tr('The periods when something is true, such as a pump running')}</span></span>
                        </button>
                    </div>
                )}
            </div>
        );
    }

    private renderPens() {
        const tr = this.context;
        const p = this.props;
        if (p.pens.length === 0) {
            return <div className="pcu-panel__body"><p className="pcu-muted">{tr('No pens yet. Add tags from the Tags tab.')}</p>{this.renderAdd()}</div>;
        }
        // Grouped as the chart draws them: plot by plot, then the step lanes, then hidden pens.
        const groups = groupPens(p.pens, penGroup);
        const order = groups.flatMap(({ items }) => items.map((r) => r.pen.id));
        const grouped = showGroups(p.plotCount, groups.length);
        const notesHere = p.notes.length;
        const drop = (plot: number) => !p.readOnly && plot > 0 ? {
            onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes(PEN_DRAG)) e.preventDefault(); },
            onDrop: (e: React.DragEvent) => {
                const id = penDropped(e, p.dragScope ?? '');
                // (A step lane or a condition is in no plot: dragged, it is only for an expression.)
                const row = p.pens.find((r) => r.pen.id === id);
                if (row && !row.discrete && !row.condition) { e.preventDefault(); p.onPenPlot(row.pen.id, plot); }
            }
        } : {};
        return (
            <div className="pcu-panel__body" onClick={(e) => {
                // (A click on no pen and no control puts the picked pens back.)
                if ((p.picking || p.penPick?.ids.length) && !(e.target as HTMLElement).closest('.pcu-pen, .pcu-pickbar, button, input, select, label, a')) p.onPicking?.(false);
            }}>
                {this.renderPickBar()}
                {notesHere > 0 && (
                    <button type="button" className="pcu-link pcu-small" data-testid="pcu-notes-jump"
                        onClick={(e) => e.currentTarget.closest('.pcu-panel__body')?.querySelector('[data-testid=pcu-notes]')?.scrollIntoView({ behavior: 'smooth' })}>
                        {tr('{0} in this range', plural(notesHere, 'note', tr))} ↓</button>
                )}
                {groups.map(({ group: g, items }) => {
                    const plot = g.key.startsWith('plot') ? g.order : 0;
                    return (
                        <div key={g.key} className={`pcu-plotgroup${grouped ? ' pcu-plotgroup--framed' : ''}`} data-testid="pcu-plot-group"
                            data-plot={plot} {...drop(plot)}>
                            {grouped && <h4 className="pcu-h pcu-plotgroup__title">{plot ? tr('Plot {0}', plot) : tr(g.title)}
                                {g.units && <span className="pcu-plotgroup__units"> · {g.units}</span>}</h4>}
                            <ul className="pcu-pens">
                                {items.map((r) => this.renderPen(r, order))}
                            </ul>
                        </div>
                    );
                })}
                {!p.readOnly && p.pens.some((r) => !r.discrete) && (
                    <div className="pcu-plotgroup pcu-plotgroup--new" data-testid="pcu-plot-new" {...drop(Math.max(1, p.plotCount) + 1)}>
                        {p.plotCount >= MAX_PLOTS ? tr('At most {0} plots: drop a pen on one of them', MAX_PLOTS) : tr('Drop a pen here for a new plot below')}
                    </div>
                )}
                {this.renderAdd()}
                {this.renderNotes()}
            </div>
        );
    }

    /**
     * Above the pens: Select (pick pens with a tap, for touch), and while pens are picked how many,
     * Edit N pens, Select all and Done. Not on a read-only chart, nor with fewer than two pens.
     */
    private renderPickBar() {
        const tr = this.context;
        const p = this.props;
        if (p.readOnly || !p.onPickPen || p.pens.length < 2) return null;
        const n = p.penPick?.ids.length ?? 0;
        const active = p.picking || n > 0;
        // The same button keeps focus when Select becomes Done and back again.
        return (
            <div className={`pcu-pickbar${active ? '' : ' pcu-pickbar--idle'}`} role="group" aria-label={tr('Selected pens')}
                data-testid={active ? 'pcu-pickbar' : undefined}>
                {active && <>
                    <span className="pcu-pickbar__count" data-testid="pcu-pick-count" aria-live="polite">{tr('{0} selected', n)}</span>
                    <button type="button" className="pcu-btn pcu-btn--small pcu-btn--primary" data-testid="pcu-pens-edit" disabled={n < 2}
                        title={n < 2 ? tr('Select at least two pens') : undefined}
                        onClick={(e) => { e.currentTarget.focus(); p.onEditPicked?.(); }}>
                        {n < 2 ? tr('Edit pens') : tr('Edit {0} pens', n)}
                    </button>
                    <button type="button" className="pcu-link pcu-small" data-testid="pcu-pick-all"
                        onClick={(e) => { e.currentTarget.focus(); p.onPickAll?.(n < p.pens.length); }}>
                        {tr(n < p.pens.length ? 'Select all' : 'Select none')}
                    </button>
                    <span className="pcu-spacer" />
                </>}
                <button type="button" className="pcu-btn pcu-btn--small" data-testid={active ? 'pcu-pick-done' : 'pcu-pens-select'}
                    title={active ? undefined : this.pickHint()} onClick={(e) => { e.currentTarget.focus(); p.onPicking?.(!active); }}>
                    {tr(active ? 'Done' : 'Select')}
                </button>
            </div>
        );
    }

    private renderNotes() {
        const tr = this.context;
        const p = this.props;
        if (p.notes.length === 0 && !p.notesError) return null;
        return (
            <div className="pcu-section" data-testid="pcu-notes">
                <h4 className="pcu-h">{tr('Notes in this range')}</h4>
                {p.notesError && <div className="pcu-error pcu-small">{p.notesError}</div>}
                <ul className="pcu-notes">
                    {p.notes.slice().sort((a, b) => a.t - b.t).map((n) => (
                        <li key={n.id} data-testid="pcu-note-item">
                            <span className="pcu-notes__dot" style={{ background: themedCss(n.color ?? NOTE_COLOR) }} aria-hidden="true" />
                            <button type="button" className="pcu-notes__body" disabled={!n.historian || !p.canNote || n.readOnly || !!n.fixed}
                                title={n.readOnly ? tr('From the view (a binding): change it at its source') : n.fixed ? n.fixed
                                    : n.historian ? (p.canNote ? tr('Click to change or delete') : tr('From the historian: you may not change notes here')) : tr('Kept with this chart')}
                                onClick={() => p.onNoteOpen(n.id)}>
                                <span className="pcu-notes__time">{n.t2 ? tr('{0} to {1}', formatLong(n.t, p.tz), formatLong(n.t2, p.tz)) : formatLong(n.t, p.tz)}</span>
                                <span className="pcu-notes__text">{n.text}</span>
                                <span className="pcu-notes__pen">{n.pen || tr('This chart')}</span>
                                {/* (The reason in words, not a tooltip a finger cannot open.) */}
                                {(n.readOnly || n.fixed || (n.historian && !p.canNote)) && <span className="pcu-notes__why" data-testid="pcu-note-why">
                                    {n.readOnly ? tr('Change it where the binding reads it') : n.fixed ? n.fixed
                                        : p.signedIn ? tr('From the historian: your role may not change it here') : tr('From the historian: sign in to change notes')}</span>}
                            </button>
                            {!n.historian && !p.readOnly && <button type="button" className="pcu-icon" aria-label={tr('Remove note')} onClick={() => p.onNoteRemove(n.id)}>×</button>}
                        </li>
                    ))}
                </ul>
            </div>
        );
    }

    /** The list's choices as this browser keeps them (local storage; none where there is none). */
    private keepPrefs(prefs: ListPrefs) {
        try {
            window.localStorage.setItem(LIST_PREFS_KEY, JSON.stringify(prefs));
        } catch {
            // (No storage: the choice holds while the panel is open.)
        }
    }

    private renderCharts() {
        const tr = this.context;
        const p = this.props;
        const f = this.state.filterApplied;
        const now = Date.now();
        // (The admins' clean-up: never without counted opens, so no chart is called unused without them.)
        // (Shown while the component holds it: one place, put away by a configuration change, a switch, the panel's
        // close, the user and the admin role gone or counting too young; never by a list that could not read its
        // counts this time, which only keeps the chip from being turned on.)
        const unusedOnly = !!p.unused && !!p.isAdmin;
        const unusedInfo = unusedChip(p.cleanUp, p.usageProblem, p.tz, now, unusedOnly ? p.unused : null, tr);
        // (The clean-up is one flat list in the gateway's order: least recently opened first.)
        // (Without open counts, Most viewed and Least used cannot order anything, nor Most starred without the star
        // counts: by name meanwhile, the choice kept.)
        const sort: ListSort = sortInUse(this.state.chartSort, p.usageProblem, p.favouritesProblem);
        const group = this.state.chartGroup;
        const picked = this.state.pickedTags;
        const offered = p.chartTags ?? NONE;
        const all = p.charts ?? NONE;
        const unusedItems = unusedOnly ? p.unused?.items ?? null : null;
        const matches = (c: ChartSummary) => matchesText(c, f) && hasTags(c, picked);
        // (Worked out again only when what they come from changed: not on every keystroke, star or hover.)
        // (People are hidden in the Person grouping only, never in the admins' clean-up.)
        const hiding = group === 'person' && !unusedOnly;
        const people = this.state.people;
        const inputs = [all, unusedItems, unusedOnly, f, picked, group, sort, offered, p.favourites, hiding ? people.hidden : null];
        let memo = this.listMemo;
        if (!memo || memo.inputs.length !== inputs.length || memo.inputs.some((x, i) => x !== inputs[i])) {
            const list = (unusedOnly ? unusedItems ?? [] : all).filter(matches);
            const hidden = new Set(hiding ? people.hidden : []);
            // (Each chip counts the charts the other filters leave as the list would show them: those it would show
            // picked, not a hidden person's; a favourite the list does not show too, as it is shown under Favourites.)
            const favs = unusedOnly ? [] : (p.favourites ?? []).map((x) => x.chart).filter((c): c is ChartSummary => !!c && matches(c));
            const sections = unusedOnly ? [] : groupCharts(list, group, sort, offered);
            memo = this.listMemo = { inputs, list, sections, chips: tagChips(chipCharts(list, favs, hidden), offered, picked),
                people: splitPeople(sections.filter((x) => x.kind === 'owner'), hidden), totals: groupTotals(all),
                hiddenPeople: new Set(all.filter((c) => !c.mine && c.personKey && hidden.has(c.personKey)).map((c) => c.personKey!)).size };
        }
        const list = memo.list;
        const filtering = !!f.trim() || picked.length > 0 || unusedOnly;
        const canStar = !!p.canStar;
        // The star of a row: what a click does in its tooltip, with the count of a shared chart.
        const star = (id: string, title: string | null, starred: boolean, stars: number | null | undefined) => {
            const count = starsText(stars, tr);
            const status = p.starStatus?.[id];
            // (On its way: what was asked, dimmed until the gateway answers. Refused: back as it was, "Not saved".)
            const action = starAction(starred, canStar, status, tr);
            return (
                <button type="button" className={`pcu-star${starred ? ' pcu-star--on' : ''}${canStar ? '' : ' pcu-star--off'}${starClass(status)}`}
                    data-testid="pcu-chart-star" data-id={id} aria-pressed={canStar ? starred : undefined} aria-busy={status && 'pending' in status ? true : undefined}
                    data-status={status ? ('pending' in status ? 'pending' : 'failed') : undefined}
                    aria-label={`${canStar ? tr('Favourite') : starAction(false, false, undefined, tr)}${title ? `: ${title}` : ''}${count ? `. ${count}` : ''}${status ? `. ${action}` : ''}`}
                    title={[action, count].filter(Boolean).join('\n')}
                    onClick={() => p.onStar?.(id, !starred)}>
                    {starIcon(starred)}
                    {!!stars && <span className="pcu-star__count" data-testid="pcu-chart-stars" aria-hidden="true">{stars.toLocaleString('en')}</span>}
                    {starFailure(status, tr)}
                </button>
            );
        };
        // A long title on up to two lines of the list, cut in the middle so titles that differ at their end stay
        // apart (its whole text in the tooltip). The room: the row less its icon, padding, star and ⋯, on two lines.
        const nestedPad = 10;
        const titleRoom = this.state.listW ? Math.max(120, (this.state.listW - 16 - 20 - 6 - 40 - 32 - nestedPad) * 2 * 0.88) : 0;
        const shownTitle = (t: string) => titleRoom ? cutMiddle(t, titleRoom, this.measureTitle) : t;
        // (A row's tags on one line of its meta, the rest as "+n": the room less the indent, owner and opens.)
        const metaRoom = (taken: string) => this.state.listW
            ? this.state.listW - 16 - 26 - nestedPad - (taken ? this.measureMeta(taken) + 14 : 0) : 0;
        const canWrite = (c: ChartSummary) => !!(c.canEdit && !p.readOnly);
        // (`where`: the section the row is in, so the menu of a chart listed twice, as under two tags, opens once.
        // `owner`: who on the meta line, first, in the groupings that do not group by person.)
        const item = (c: ChartSummary, where: string, owner?: boolean) => {
            // (In the clean-up list: whose it is, when last opened and last saved, in place of the opens.)
            const facts = unusedOnly ? unusedFacts(c, p.unused?.countingSince ?? p.countingSince, p.tz, now, tr) : null;
            const opens = facts ? null : opensText(c, p.tz, now, p.countingSince, tr);
            const opensShort = opens !== null ? opensWords(c, tr) : null;
            const who = owner && !c.mine && !facts ? c.owner : '';
            const fit = this.state.listW && c.tags.length
                ? fitTags(c.tags, metaRoom([who, opensShort].filter(Boolean).join(' · ')), (t) => this.measureTag(t), (n) => this.measureTag(`+${n}`))
                : c.tags.length;
            const menuKey = `${where}\u0000${c.id}`;
            const menuOpen = this.state.rowMenu === menuKey;
            const write = canWrite(c);
            const share = write && !!p.onShareChart && c.canShare !== false;
            const item_ = (testId: string, label: string, run: () => void, danger?: boolean) => (
                <button type="button" role="menuitem" className={danger ? 'pcu-menu__danger' : undefined} data-testid={testId}
                    onClick={() => {
                        // (The focus on the row's ⋯ first: a dialog gives it back there, the item going with the menu.)
                        this.moreButtons.get(menuKey)?.focus();
                        this.setState({ rowMenu: null });
                        run();
                    }}>{label}</button>
            );
            const parts: React.ReactNode[] = [];
            if (who) parts.push(<span key="o" className="pcu-chartmeta__owner" data-testid="pcu-chart-owner">{who}</span>);
            if (facts) parts.push(<span key="f" className="pcu-chartmeta__facts" data-testid="pcu-unused-facts">{facts.join(' · ')}</span>);
            if (c.tags.length) {
                parts.push(<span key="t" className="pcu-chart__tags pcu-chartmeta__tags" data-testid="pcu-chart-tags" title={tr('Tags: {0}', c.tags.join(', '))}>
                    {c.tags.slice(0, fit).map((t) => {
                        const on = isPicked(picked, t);
                        return <button key={t} type="button" className={`pcu-tagchip pcu-tagchip--row${on ? ' pcu-tagchip--on' : ''}`}
                            data-testid="pcu-chart-tag" data-tag={t} aria-pressed={on}
                            title={on ? tr('Showing the charts tagged {0}: click to show them all again', t) : tr('Show the charts tagged {0}', t)}
                            onClick={() => this.togglePicked(t)}>{t}</button>;
                    })}
                    {fit < c.tags.length && <span className="pcu-chartmeta__more" data-testid="pcu-chart-tags-more"
                        aria-label={tr('and {0} more: {1}', c.tags.length - fit, c.tags.slice(fit).join(', '))}>+{c.tags.length - fit}</span>}
                </span>);
            }
            if (opensShort) {
                parts.push(<button key="u" type="button" className="pcu-link pcu-chartmeta__opens" data-testid="pcu-chart-usage" data-id={c.id}
                    title={`${opens}\n${tr('Click for its opens per week')}`} aria-label={tr('Usage of {0}: {1}', c.title, opens ?? '')} onClick={() => p.onUsage?.(c)}>
                    <span data-testid="pcu-chart-opens">{(c.opens30 ?? 0).toLocaleString('en')}</span> {tr(c.opens30 === 1 ? 'open' : 'opens')}</button>);
            }
            return (
                <li key={c.id} className="pcu-chartrow" data-testid="pcu-chart-row" data-id={c.id} data-section={where}>
                    <div className="pcu-chartrow__line">
                        <button type="button" className={`pcu-chart${c.id === p.currentChartId ? ' pcu-chart--current' : ''}`}
                            data-testid="pcu-chart-item" data-id={c.id} onClick={() => p.onOpenChart(c.id)}
                            aria-current={c.id === p.currentChartId ? 'true' : undefined}
                            title={[c.title, c.visibility === 'roles' ? (c.roles?.length ? tr('Shared with {0}', c.roles.join(', ')) : tr('Shared with roles'))
                                : c.visibility === 'everyone' ? tr('Shared with everyone') : tr('Private'), c.mine ? '' : tr('By {0}', c.owner),
                            c.tags.length ? tr('Tags: {0}', c.tags.join(', ')) : ''].filter(Boolean).join('\n')}>
                            <span className="pcu-chart__vis" aria-hidden="true">{VIS_ICON[c.visibility] ?? null}</span>
                            <span className="pcu-chart__text">
                                <span className="pcu-chart__title" data-testid="pcu-chart-title">{shownTitle(c.title)}</span>
                            </span>
                        </button>
                        {star(c.id, c.title, !!c.starred, c.stars)}
                        <span className="pcu-menu pcu-chart__more" onKeyDown={(e) => this.rowMenuKey(menuKey, e)}>
                            <button type="button" className="pcu-icon" data-testid="pcu-chart-more" data-id={c.id} aria-haspopup="menu"
                                aria-expanded={menuOpen} aria-label={tr('More for {0}', c.title)} title={tr('More')}
                                ref={(b) => { if (b) this.moreButtons.set(menuKey, b); else this.moreButtons.delete(menuKey); }}
                                onClick={(e) => this.toggleRowMenu(menuKey, e)}>⋯</button>
                            {menuOpen && (
                                <span className="pcu-menu__list pcu-menu__list--right pcu-chart__menu" role="menu" aria-label={tr('More for {0}', c.title)}>
                                    {/* (On a phone the menu is a sheet: the chart it is for, and a close button.) */}
                                    <span className="pcu-menu__sheethead">
                                        <span className="pcu-menu__sheettitle">{c.title}</span>
                                        <button type="button" className="pcu-icon" aria-label={tr('Close')} data-testid="pcu-chart-menu-close"
                                            onClick={() => this.closeRowMenu(menuKey)}>×</button>
                                    </span>
                                    {p.onCopyChartLink && item_('pcu-chart-menu-link', tr('Copy link to chart'), () => p.onCopyChartLink!(c))}
                                    {p.onUsage && item_('pcu-chart-menu-usage', tr('Usage…'), () => p.onUsage!(c))}
                                    {write && p.onRenameChart && item_('pcu-chart-menu-rename', tr('Rename…'), () => p.onRenameChart!(c))}
                                    {share && item_('pcu-chart-menu-share', tr('Share…'), () => p.onShareChart!(c))}
                                    {write && p.onDeleteChart && item_('pcu-chart-menu-delete', c.mine ? tr('Delete') : tr('Delete {0}\'s chart', c.owner),
                                        () => p.onDeleteChart!(c, unusedOnly), true)}
                                </span>
                            )}
                        </span>
                    </div>
                    {parts.length > 0 && <div className="pcu-chartrow__meta" data-testid="pcu-chart-meta">
                        {parts.map((x, i) => <React.Fragment key={i}>{i > 0 && <span className="pcu-chartmeta__dot" aria-hidden="true">·</span>}{x}</React.Fragment>)}
                    </div>}
                </li>
            );
        };
        // A star whose chart cannot be opened: why, never the title (the gateway does not send it).
        const gone = (fav: Favourite<ChartSummary>) => {
            const u = unavailable(fav.status);
            return (
                <li key={fav.id} className="pcu-chartrow">
                    <div className="pcu-chart pcu-chart--gone" data-testid="pcu-fav-gone" data-id={fav.id} data-status={fav.status}>
                        <span className="pcu-chart__vis" aria-hidden="true">{GONE_ICON}</span>
                        <span className="pcu-chart__title">{tr(u.title)}<span className="pcu-chart__why">{tr(u.why)}</span>
                            {/* (When it was deleted and starred: two such rows are told apart, nothing of the chart is.) */}
                            <span className="pcu-chart__why" data-testid="pcu-fav-gone-when">{goneWhen(fav, p.tz, Date.now(), tr)}</span></span>
                    </div>
                    {star(fav.id, tr(u.title), true, null)}
                </li>
            );
        };
        const sections = memo.sections;
        // (A group draws its first rows, and the groups drawn are bounded, so thousands of charts with many tags
        // each stay quick to draw: "Show more" draws a group's next rows, "Show more groups" more groups.)
        const rowsShown = (key: string, s: Section<ChartSummary>, rows: ChartSummary[], hidden: number, owner: boolean, id?: string) => <>
            <ul className="pcu-charts pcu-charts--nested" data-key={key} id={id}>{rows.map((c) => item(c, s.key, owner))}</ul>
            {hidden > 0 && <button type="button" className="pcu-link pcu-small" data-testid="pcu-group-more"
                onClick={() => this.showMore(s.key, rows.length)}>
                {moreRowsText(hidden, tr)}</button>}
        </>;
        const group_ = ({ section: s, rows, hidden }: ShownSection<ChartSummary>, icon: React.ReactNode) => (
            <div key={s.key} className="pcu-folder" data-testid="pcu-chart-group" data-kind={s.kind}>
                <div className="pcu-folder__name pcu-folder__name--owner" data-testid={s.kind === 'owner' ? 'pcu-chart-owner-head' : 'pcu-chart-tag-head'}>
                    {icon}<span>{s.kind === 'untagged' ? tr(s.title) : s.title}</span><span className="pcu-folder__sub">{s.charts.length}</span>
                </div>
                {rowsShown(s.key, s, rows, hidden, s.kind !== 'owner')}
            </div>
        );
        const groupList = (of: Section<ChartSummary>[], icon: React.ReactNode) => {
            const shown = shownSections(of, this.state.groupsShown, this.state.groupRows);
            return <>
                {shown.sections.map((x) => group_(x, icon))}
                {shown.hiddenGroups > 0 && <button type="button" className="pcu-link pcu-small" data-testid="pcu-groups-more"
                    onClick={() => this.setState({ groupsShown: this.state.groupsShown + GROUPS_SHOWN })}>
                    {tr('Show more groups ({0} more)', shown.hiddenGroups.toLocaleString('en'))}</button>}
            </>;
        };
        // A person's group in the Person grouping: a heading row (a disclosure with the name and count, and a ⋯ with
        // Hide or Show), its charts under it while open. `hiddenOne`: listed under Hidden people (dimmed, closed
        // at first, opened in place and never kept); My charts (`MINE`) has no ⋯.
        const person = ({ section: s, rows, hidden }: ShownSection<ChartSummary>, hiddenOne: boolean) => {
            const ckey = s.kind === 'mine' ? MINE : s.person ?? s.key;
            const open = hiddenOne ? !!this.state.hiddenShown[s.key] : !people.collapsed.includes(ckey);
            const listId = `pcu-group-${this.uid}-${hiddenOne ? 'h' : 'v'}-${s.key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
            const menuKey = `person\u0000${hiddenOne ? 'h' : 'v'}\u0000${s.key}`;
            const menuOpen = this.state.rowMenu === menuKey;
            const count = groupCount(s.charts.length, filtering ? memo!.totals.get(s.key) : undefined, tr);
            const mine = s.kind === 'mine';
            const toggle = () => {
                if (hiddenOne) this.setState({ hiddenShown: { ...this.state.hiddenShown, [s.key]: !open } });
                else this.setPeople(collapseGroup(people, ckey, open));
            };
            return (
                <div key={s.key} className={`pcu-person${hiddenOne ? ' pcu-person--hidden' : ''}`} data-testid={mine ? 'pcu-mine-group' : 'pcu-chart-group'}
                    data-kind={s.kind} data-person={s.person}>
                    <div className="pcu-person__row" data-testid={mine ? 'pcu-mine-head' : 'pcu-chart-owner-head'}>
                        <h5 className="pcu-person__h">
                            <button type="button" className="pcu-disclosure pcu-person__toggle" aria-expanded={open} aria-controls={listId}
                                data-testid="pcu-person-toggle" data-key={s.key}
                                onClick={toggle}>
                                <span className="pcu-disclosure__mark" aria-hidden="true">{open ? '▾' : '▸'}</span>
                                {!mine && ICONS.person}<span className="pcu-person__name">{mine ? tr(s.title) : s.title}</span>
                                <span className="pcu-folder__sub" data-testid="pcu-person-count">{count}</span>
                            </button>
                        </h5>
                        {!mine && s.person && (
                            <span className="pcu-menu pcu-chart__more pcu-person__more" onKeyDown={(e) => this.rowMenuKey(menuKey, e)}>
                                <button type="button" className="pcu-icon" data-testid="pcu-person-more" aria-haspopup="menu" aria-expanded={menuOpen}
                                    aria-label={tr('More for {0}', s.title)} title={tr('More')}
                                    ref={(b) => { if (b) this.moreButtons.set(menuKey, b); else this.moreButtons.delete(menuKey); }}
                                    onClick={(e) => this.toggleRowMenu(menuKey, e)}>⋯</button>
                                {menuOpen && (
                                    <span className="pcu-menu__list pcu-menu__list--right pcu-chart__menu" role="menu" aria-label={tr('More for {0}', s.title)}>
                                        <span className="pcu-menu__sheethead">
                                            <span className="pcu-menu__sheettitle">{s.title}</span>
                                            <button type="button" className="pcu-icon" aria-label={tr('Close')} onClick={() => this.closeRowMenu(menuKey)}>×</button>
                                        </span>
                                        <button type="button" role="menuitem" data-testid={hiddenOne ? 'pcu-person-show' : 'pcu-person-hide'}
                                            onClick={() => (hiddenOne ? this.showPerson(s.person!, s.key) : this.hidePerson(s.person!, s.title, s.key, memo!.people.shown))}>
                                            {hiddenOne ? tr('Show {0}', s.title) : tr('Hide {0}', s.title)}</button>
                                    </span>
                                )}
                            </span>
                        )}
                    </div>
                    {open ? rowsShown(s.key, s, rows, hidden, false, listId) : <ul hidden id={listId} />}
                </div>
            );
        };
        // (A list of its own, My charts, All charts or the clean-up, the same: its first rows, the rest on asking.)
        const rowsOf = (s: Section<ChartSummary>, where: string, tags?: boolean) =>
            <BoundedRows tr={tr} section={s} rows={this.state.groupRows} item={(c) => item(c, where, tags)}
                onMore={(drawn) => this.showMore(s.key, drawn)} />;
        const none = <p className="pcu-muted">{filtering ? tr('None match.') : tr('None.')}</p>;
        let body: React.ReactNode;
        if (unusedOnly) {
            body = <div className="pcu-section" data-testid="pcu-charts-unused">
                <h4 className="pcu-h">{tr('Nobody opened these')}</h4>
                {list.length ? rowsOf(cleanUpSection(list), 'unused', true)
                    : <p className="pcu-muted">{f.trim() || picked.length ? tr('None match.') : tr('None: every chart was opened or saved lately.')}</p>}
            </div>;
        } else if (group === 'person') {
            const mine = sections.find((s) => s.kind === 'mine')!;
            const split = memo.people;
            // (Hidden people's groups are not counted in the groups drawn: they are drawn under Hidden people.)
            const shown = shownSections(split.shown, this.state.groupsShown, this.state.groupRows);
            const hiddenShown = shownSections(split.hidden, split.hidden.length, this.state.groupRows);
            const openHidden = () => this.setState({ hiddenOpen: true }, () =>
                this.aside.current?.querySelector<HTMLElement>('[data-testid=pcu-hidden-toggle]')?.focus());
            const notice = this.state.hidNotice;
            const mineOpen = !people.collapsed.includes(MINE);
            body = <>
                {/* (My charts: its heading the group's disclosure; closed and kept so, never hidden, no ⋯.) */}
                <div className="pcu-section" data-testid="pcu-charts-mine">
                    <h4 className="pcu-h">
                        <button type="button" className="pcu-disclosure" aria-expanded={mineOpen} aria-controls={`pcu-mine-${this.uid}`}
                            data-testid="pcu-person-toggle" data-key="mine" onClick={() => this.setPeople(collapseGroup(people, MINE, mineOpen))}>
                            <span className="pcu-disclosure__mark" aria-hidden="true">{mineOpen ? '▾' : '▸'}</span>{tr('My charts')}
                            {(mine.charts.length > 0 || filtering) && <span className="pcu-folder__sub pcu-h__count" data-testid="pcu-person-count">
                                {groupCount(mine.charts.length, filtering ? memo.totals.get('mine') : undefined, tr)}</span>}
                        </button>
                    </h4>
                    <div id={`pcu-mine-${this.uid}`} hidden={!mineOpen}>
                        {mineOpen && (mine.charts.length ? rowsOf(mine, 'mine') : none)}
                    </div>
                </div>
                <div className="pcu-section" data-testid="pcu-charts-shared">
                    <h4 className="pcu-h">{p.isAdmin ? tr('Other people\'s charts') : tr('Shared with me')}</h4>
                    <p className="pcu-small pcu-people__status" role="status" data-testid="pcu-person-status">
                        {notice && people.hidden.includes(notice.person) && <>{tr('{0} hidden.', notice.name)}{' '}
                            <button type="button" className="pcu-link" data-testid="pcu-person-undo"
                                onClick={() => this.showPerson(notice.person, notice.key)}>{tr('Undo')}</button></>}
                    </p>
                    {shown.sections.map((x) => person(x, false))}
                    {shown.hiddenGroups > 0 && <button type="button" className="pcu-link pcu-small" data-testid="pcu-groups-more"
                        onClick={() => this.setState({ groupsShown: this.state.groupsShown + GROUPS_SHOWN })}>
                        {tr('Show more groups ({0} more)', shown.hiddenGroups.toLocaleString('en'))}</button>}
                    {split.shown.length === 0 && (filtering && split.hiddenMatches > 0
                        ? <p className="pcu-muted" data-testid="pcu-hidden-match">{tr('None match.')}{' '}
                            <button type="button" className="pcu-link" onClick={openHidden}>
                                {tr('{0} in hidden people', split.hiddenMatches.toLocaleString('en'))}</button></p>
                        : memo.hiddenPeople > 0 && !filtering ? <p className="pcu-muted">{tr('None shown: everyone here is hidden.')}</p> : none)}
                    {memo.hiddenPeople > 0 && <div className="pcu-hiddenpeople" data-testid="pcu-hidden-people">
                        <button type="button" className="pcu-disclosure pcu-small" aria-expanded={this.state.hiddenOpen} data-testid="pcu-hidden-toggle"
                            aria-controls={`pcu-hidden-${this.uid}`} onClick={() => this.setState({ hiddenOpen: !this.state.hiddenOpen })}>
                            <span className="pcu-disclosure__mark" aria-hidden="true">{this.state.hiddenOpen ? '▾' : '▸'}</span>
                            {hiddenPeopleText(memo.hiddenPeople, split.hiddenMatches, filtering, tr)}</button>
                        <div id={`pcu-hidden-${this.uid}`} hidden={!this.state.hiddenOpen}>
                            {this.state.hiddenOpen && hiddenShown.sections.map((x) => person(x, true))}
                            {this.state.hiddenOpen && filtering && split.hidden.length === 0 && <p className="pcu-muted pcu-small">{tr('None match.')}</p>}
                        </div>
                    </div>}
                </div>
            </>;
        } else if (group === 'tag') {
            body = <div className="pcu-section" data-testid="pcu-charts-bytag">
                <h4 className="pcu-h">{tr('By tag')}</h4>
                {sections.length ? groupList(sections, ICONS.tag) : none}
            </div>;
        } else {
            body = <div className="pcu-section" data-testid="pcu-charts-all">
                <h4 className="pcu-h">{tr('All charts')}</h4>
                {sections[0].charts.length ? rowsOf(sections[0], 'all', true) : none}
            </div>;
        }
        const favs = favouriteRows(p.favourites ?? [], (cs: ChartSummary[]) => sortCharts(cs, sort), matches, filtering);
        const clear = clearable(p.favourites ?? []);
        const chips = memo.chips;
        const { shown: chipsShown } = shownChips(chips, picked, this.state.chipsLimit);
        const chipsToggle = chipToggle(chips, picked, this.state.chipsLimit, tr);
        const setPrefs = (next: Partial<ListPrefs>) => {
            const prefs = { group: this.state.chartGroup, sort: this.state.chartSort, ...next };
            const regroup = prefs.group !== this.state.chartGroup;
            this.setState({ chartGroup: prefs.group, chartSort: prefs.sort,
                groupsShown: regroup ? GROUPS_SHOWN : this.state.groupsShown, groupRows: regroup ? {} : this.state.groupRows });
            this.keepPrefs(prefs);
        };
        return (
            <div className="pcu-panel__body">
                <input type="search" className="pcu-input pcu-search" placeholder={tr('Filter by title, tag or owner')} value={this.state.chartFilter}
                    data-testid="pcu-chart-filter" aria-label={tr('Filter saved charts')} onChange={(e) => this.typeFilter(e.target.value)} />
                <div className="pcu-chartbar">
                    {all.length > 0 && <>
                        <label className="pcu-chartbar__pick">{tr('Group')}
                            <select className="pcu-select" value={group} data-testid="pcu-chart-group-by" aria-label={tr('Group the charts by')}
                                disabled={unusedOnly} title={unusedOnly ? tr('The charts nobody opens are one list') : undefined}
                                onChange={(e) => setPrefs({ group: e.target.value as ChartGroup })}>
                                {GROUPS.map((g) => <option key={g} value={g}>{tr(GROUP_LABEL[g])}</option>)}
                            </select></label>
                        <label className="pcu-chartbar__pick">{tr('Sort')}
                            <select className="pcu-select" value={sort} data-testid="pcu-chart-sort" aria-label={tr('Sort the charts')} disabled={unusedOnly}
                                title={unusedOnly ? tr('The charts nobody opens are listed least recently opened first') : undefined}
                                onChange={(e) => setPrefs({ sort: e.target.value as ListSort })}>
                                {/* (Why a sort is disabled is the usage problem's or the stars' line under the filters: a
                                    native option shows no title.) */}
                                {SORTS.map((k) => <option key={k} value={k} disabled={!!sortUnavailable(k, p.usageProblem, p.favouritesProblem)}>{tr(SORT_LABEL[k])}</option>)}
                            </select></label>
                    </>}
                    <div className="pcu-spacer" />
                    <button type="button" className="pcu-icon pcu-chartbar__refresh" data-testid="pcu-charts-refresh" title={tr('Refresh')} aria-label={tr('Refresh')}
                        onClick={() => p.onRefreshCharts()}>↻</button>
                </div>
                {(chips.length > 0 || filtering || (p.isAdmin && (all.length > 0 || unusedOnly))) && (
                    <div className="pcu-tagfilter" role="group" aria-label={tr('Show the charts with these tags')} data-testid="pcu-tag-filter">
                        {p.isAdmin && (all.length > 0 || unusedOnly) && (
                            <button type="button" className={`pcu-tagchip pcu-tagchip--filter pcu-tagchip--unused${unusedOnly ? ' pcu-tagchip--on' : ''}`}
                                aria-pressed={unusedOnly} data-testid="pcu-chart-unused" disabled={unusedInfo.disabled && !unusedOnly}
                                title={unusedOnly && unusedInfo.disabled ? tr('Show every chart again') : unusedInfo.title}
                                onClick={() => p.onUnused?.(!unusedOnly)}>{unusedInfo.label}</button>
                        )}
                        {chipsShown.map((c) => {
                            const on = isPicked(picked, c.tag);
                            return (
                                <button key={c.tag} type="button" className={`pcu-tagchip pcu-tagchip--filter${on ? ' pcu-tagchip--on' : ''}${c.offered ? ' pcu-tagchip--offered' : ''}`}
                                    aria-pressed={on} data-testid="pcu-tag-filter-chip" data-tag={c.tag}
                                    title={`${plural(c.count, 'chart', tr)}${c.offered ? ', ' + tr('a tag of this configuration') : ''}`}
                                    onClick={() => this.togglePicked(c.tag)}>
                                    {c.tag}<span className="pcu-tagchip__n">{c.count}</span></button>
                            );
                        })}
                        {chipsToggle && <button type="button" className="pcu-link pcu-small" data-testid="pcu-tag-filter-more"
                            aria-expanded={chipsToggle.expanded} onClick={() => this.setState({ chipsLimit: chipsToggle.limit })}>
                            {chipsToggle.label}</button>}
                        {filtering && <button type="button" className="pcu-link pcu-small" data-testid="pcu-tag-filter-clear"
                            onClick={() => {
                                this.setState({ pickedTags: [] });
                                this.setFilter('');
                                if (p.unused) p.onUnused?.(false);
                            }}>{tr('Clear filters')}</button>}
                    </div>
                )}
                {p.isAdmin && all.length > 0 && !unusedOnly && unusedInfo.disabled && (
                    <p className="pcu-muted pcu-small" data-testid="pcu-unused-why">{unusedInfo.title}</p>)}
                {p.chartsError && <div className="pcu-error">{p.chartsError}</div>}
                {p.usageProblem && <p className="pcu-muted pcu-small" data-testid="pcu-usage-problem">{p.usageProblem}</p>}
                {!unusedOnly && p.favouritesProblem && (
                    <p className="pcu-muted pcu-small" data-testid="pcu-star-sort-why">{starSortWhy(p.favouritesProblem, tr)}</p>)}
                {!p.charts && !p.chartsError && !unusedOnly && <div className="pcu-muted">{tr('Loading charts…')}</div>}
                {p.charts && p.chartsTruncated && !unusedOnly && <ChartsNotAll />}
                {unusedOnly && p.unused?.error && <div className="pcu-error" data-testid="pcu-unused-error">{p.unused.error}</div>}
                {unusedOnly && !p.unused?.error && !unusedItems && <div className="pcu-muted" data-testid="pcu-unused-loading">{tr('Reading the charts nobody opens…')}</div>}
                {unusedOnly && p.unused?.opensLostSince ? <p className="pcu-warning pcu-small" data-testid="pcu-unused-lost" role="status">
                    {tr('Some opens since {0} could not be counted; a chart listed here may have been opened.', formatBoxTime(p.unused.opensLostSince, p.tz, now))}</p> : null}
                {unusedOnly && p.unused?.truncated && <p className="pcu-muted pcu-small" data-testid="pcu-unused-truncated" role="status">
                    {tr('The least recently opened are listed: there are more charts nobody opens than the list holds. Delete some and refresh for the next.')}</p>}
                {p.charts && !unusedOnly && <div className="pcu-section" data-testid="pcu-favourites">
                    <h4 className="pcu-h">{tr('Favourites')}</h4>
                    {p.favouritesProblem ? <p className="pcu-error pcu-small" data-testid="pcu-fav-problem">{p.favouritesProblem}</p>
                        : !canStar ? <p className="pcu-muted pcu-small" data-testid="pcu-fav-signin">{tr('Sign in to star charts and keep them here.')}</p>
                        : favs.length === 0 ? <p className="pcu-muted pcu-small" data-testid="pcu-fav-empty">{filtering ? tr('None match.')
                            : <>{tr('Star a chart with')} <span className="pcu-inline-star">{starIcon(false)}</span> {tr('to keep it here.')}</>}</p>
                            : <ul className="pcu-charts">{favs.map((x) => x.chart ? item(x.chart, 'favourites', true) : gone(x))}</ul>}
                    {!filtering && canStar && clear.length > 0 && p.onClearRemoved && (
                        <button type="button" className="pcu-btn pcu-fav-clear" data-testid="pcu-fav-clear"
                            title={tr('Take the stars off the charts that were deleted and can no longer be restored')}
                            onClick={() => p.onClearRemoved!(clear)}>{tr('Clear removed')} ({clear.length})</button>
                    )}
                </div>}
                {/* (The clean-up from its own answer: a list or favourites that failed does not hide it.) */}
                {(unusedOnly ? !!unusedItems : !!p.charts) && body}
                {(p.charts || p.chartsError) && p.onDeleted && this.renderDeleted()}
            </div>
        );
    }

    /**
     * The charts deleted lately (also under the clean-up list, where a delete is made), under a heading
     * that opens and closes them and says how many there are, each with Restore; "Show more" for the next
     * page.
     */
    private renderDeleted() {
        const tr = this.context;
        const p = this.props;
        const open = !!this.state.deletedOpen;
        const d = open ? p.deleted : null;
        const now = Date.now();
        // (Whether a row's restore days ended: the monotonic clock against what the gateway said was left.)
        const mono = performance.now();
        const days = p.deleted?.restoreDays ?? RESTORE_DAYS;
        const items = p.deleted?.items;
        const count = items ? ` (${items.length}${p.deleted?.more ? '+' : ''})` : '';
        return (
            <div className="pcu-section pcu-deleted" data-testid="pcu-charts-deleted" ref={this.deletedSection}>
                <h4 className="pcu-h">
                    <button type="button" className="pcu-disclosure" aria-expanded={open} data-testid="pcu-deleted-toggle"
                        onClick={() => this.toggleDeleted(!open)}>
                        <span className="pcu-disclosure__mark" aria-hidden="true">{open ? '▾' : '▸'}</span>{tr('Recently deleted')}
                        <span data-testid="pcu-deleted-count">{count}</span></button>
                </h4>
                {d && d.error && <div className="pcu-error pcu-small" data-testid="pcu-deleted-error">{d.error}</div>}
                {open && (!d || !d.error && !d.items) && <p className="pcu-muted pcu-small" data-testid="pcu-deleted-reading"
                    role="status">{tr('Reading the charts deleted lately…')}</p>}
                {d && d.items && (d.items.length === 0
                    ? <p className="pcu-muted pcu-small" data-testid="pcu-deleted-empty">{tr('None deleted in the last {0} days.', days)}</p>
                    : <ul className="pcu-charts">{d.items.map((c) => {
                        const busy = d.restoring.includes(c.id);
                        const why = restoreWhy(c, days, mono, p.readOnly, tr);
                        return (
                            <li key={c.id} className="pcu-chartrow" data-testid="pcu-deleted-row" data-id={c.id}>
                                <div className="pcu-chart pcu-chart--gone">
                                    <span className="pcu-chart__vis" aria-hidden="true">{GONE_ICON}</span>
                                    <span className="pcu-chart__text">
                                        <span className="pcu-chart__title" data-testid="pcu-deleted-title">{c.title}</span>
                                        <DeletedTags tags={c.tags} />
                                        <span className="pcu-chart__why" data-testid="pcu-deleted-facts">{deletedFacts(c, days, p.tz, now, tr).join(' · ')}</span>
                                        {/* (Why Restore is disabled, said in the row: a tooltip alone is not seen by touch.) */}
                                        {why && <span className="pcu-chart__why" data-testid="pcu-deleted-why">{why}</span>}
                                    </span>
                                </div>
                                <button type="button" className="pcu-btn pcu-deleted__restore" data-testid="pcu-deleted-restore" data-id={c.id}
                                    disabled={busy || !!why} aria-busy={busy || undefined} title={why || tr('Restore "{0}" as it was saved', c.title)}
                                    aria-label={restoreLabel(c, p.tz, now, days, tr)} onClick={(e) => {
                                        // (From the focus, as the keyboard presses it: once restored, the focus moves on.)
                                        this.restoreFocus = document.activeElement === e.currentTarget
                                            ? { id: c.id, rows: (d.items ?? []).map((x) => x.id), started: false } : null;
                                        p.onRestore?.(c);
                                    }}>{busy ? tr('Restoring…') : tr('Restore')}</button>
                            </li>
                        );
                    })}</ul>)}
                {d?.items && d.more && <button type="button" className="pcu-btn pcu-deleted__more" data-testid="pcu-deleted-more"
                    disabled={!!d.loadingMore} aria-busy={d.loadingMore || undefined} onClick={() => p.onMoreDeleted?.()}>
                    {d.loadingMore ? tr('Reading more…') : tr('Show more')}</button>}
                {d && <p className="pcu-muted pcu-small">{tr('A deleted chart can be restored for {0} days, as it was saved.', days)}</p>}
            </div>
        );
    }

    render() {
        const tr = this.context;
        const p = this.props;
        const tab = (t: Tab, label: string) => (
            <button type="button" role="tab" aria-selected={p.tab === t} className={`pcu-tab${p.tab === t ? ' pcu-tab--on' : ''}`}
                data-testid={`pcu-tab-${t}`} onClick={() => p.onTab(t)}>{label}</button>
        );
        return (
            <aside ref={this.aside} className="pcu-panel" style={{ width: p.width }} aria-label={tr('Side panel')} hidden={p.hidden}>
                <div className="pcu-tabs" role="tablist">
                    {!p.readOnly && tab('tags', tr('Tags'))}
                    {tab('pens', `${tr('Pens')} (${p.pens.length})`)}
                    {tab('charts', tr('Charts'))}
                    <button type="button" className="pcu-icon pcu-panel__close" aria-label={tr('Close the side panel')} onClick={p.onClose}>×</button>
                </div>
                {p.tab === 'tags' && !p.readOnly && this.renderTags()}
                {p.tab === 'pens' && this.renderPens()}
                {p.tab === 'charts' && this.renderCharts()}
            </aside>
        );
    }
}

/**
 * A deleted chart's tags as small chips under its title, as the list shows them, so two deleted charts of one title
 * are told apart; no filter here, so they are not buttons.
 */
export function DeletedTags(props: { tags: readonly string[] | null | undefined }): React.ReactElement | null {
    const tr = React.useContext(Translation);
    // (As the gateway sent them: a page is taken as it comes.)
    const tags = Array.isArray(props.tags) ? props.tags.filter((t): t is string => typeof t === 'string') : [];
    if (tags.length === 0) {
        return null;
    }
    return (
        <span className="pcu-chart__tags" data-testid="pcu-deleted-tags" role="list" aria-label={tr('Tags')}>
            {tags.map((t) => <span key={t} className="pcu-tagchip" data-testid="pcu-deleted-tag" role="listitem" title={t}>{t}</span>)}
        </span>
    );
}

/** The clean-up list as one section, in the gateway's order (least recently opened first), never sorted here. */
export function cleanUpSection(charts: ChartSummary[]): Section<ChartSummary> {
    return { key: 'unused', title: 'Nobody opened these', kind: 'all', charts };
}

/**
 * A list of its own (My charts, All charts, the clean-up): its first `GROUP_ROWS` rows in the order given, then
 * `GROUP_STEP` more each "Show more" (as many as `rows` holds for its key), so a list of thousands stays quick to draw.
 */
export function BoundedRows({ section, rows: kept, item, onMore, tr = english }: { section: Section<ChartSummary>; tr?: Translate;
    rows: Readonly<Record<string, number>>; item: (c: ChartSummary) => React.ReactNode; onMore: (drawn: number) => void }) {
    const { rows, hidden } = shownSections([section], 1, kept).sections[0];
    return <>
        <ul className="pcu-charts" data-key={section.key}>{rows.map(item)}</ul>
        {hidden > 0 && <button type="button" className="pcu-link pcu-small" data-testid="pcu-group-more" onClick={() => onMore(rows.length)}>
            {moreRowsText(hidden, tr)}</button>}
    </>;
}

/** A list of rows as `focusNewRow` reads it: its group's key and its rows' chart buttons. */
export interface RowList {
    dataset: { key?: string };
    querySelectorAll(selectors: string): ArrayLike<{ focus(): void }>;
}

/**
 * After "Show more" of the group `key`: the focus on the first row it drew, its row number `from` (the rows drawn
 * before), so the keyboard goes on where the list grew, also once the last click took the button away. False when
 * that row is not drawn (the list changed meanwhile).
 */
export function focusNewRow(lists: ArrayLike<RowList>, key: string, from: number): boolean {
    for (let i = 0; i < lists.length; i++) {
        const list = lists[i];
        if (list.dataset.key !== key) continue;
        const row = list.querySelectorAll(':scope > li > [data-testid="pcu-chart-item"]')[from];
        if (!row) return false;
        row.focus();
        return true;
    }
    return false;
}

/**
 * What the Charts tab says when the gateway listed fewer charts than there are: the filter looks
 * in the charts listed only, so how to reach another.
 */
export function ChartsNotAll(): JSX.Element {
    const tr = React.useContext(Translation);
    return (
        <p className="pcu-muted pcu-small" data-testid="pcu-charts-truncated" role="status">
            {tr('Not every chart is listed: there are more than the list holds. The filter looks in the charts listed only.')}{' '}
            {tr('Open another chart by its link, and star it to keep it under Favourites.')}
        </p>
    );
}

/** A colour as #rrggbb for the colour input. */
export /** A swatch's background with the first four state colours side by side. */
function stateStripes(colors: string[]): string {
    const cs = colors.slice(0, 4);
    const step = 100 / cs.length;
    return `linear-gradient(to right, ${cs.map((c, k) => `${c} ${k * step}% ${(k + 1) * step}%`).join(', ')})`;
}

export function toHex(c: string): string {
    if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c.slice(1).split('').map((x) => x + x).join('').toLowerCase();
    const color = cssColor(c);
    return color?.startsWith('#') ? color : '#2a78d6';
}

const ICON_PROPS = { viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true } as const;

/** Opens of a chart. */
/** Delete a chart. */

/** A favourite whose chart cannot be opened. */
const GONE_ICON = <svg {...VIS_SVG}><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M3.8 12.2l8.4-8.4" stroke="currentColor" strokeWidth="1.3" /></svg>;

const ICONS = {
    folder: TREE_ICONS.folder,
    bound: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><path d="M6.5 9.5l3-3M5 7.5L3.6 8.9a2.3 2.3 0 003.3 3.3L8.3 11M11 8.5l1.4-1.4a2.3 2.3 0 00-3.3-3.3L7.7 5.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>,
    tag: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--tag"><path d="M2 2.8v4.3l6.6 6.6a1 1 0 001.4 0l3.7-3.7a1 1 0 000-1.4L7.1 2H2.8a.8.8 0 00-.8.8z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /><circle cx="4.9" cy="4.9" r="1.1" fill="currentColor" /></svg>,
    person: <svg {...ICON_PROPS} className="pcu-tree__icon pcu-tree__icon--person"><circle cx="8" cy="5.2" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M2.8 14c.4-3 2.5-4.6 5.2-4.6s4.8 1.6 5.2 4.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
};

/** What a pen shows in the range: its points (raw or aggregated), bars, or why there are none. */
export function penStat(r: PenRow, tr = english): string {
    if (!r.pen.visible) return tr('Hidden: click its legend entry or tick it to show it');
    if (r.condition) {
        return [tr('{0} in this range', plural(r.condition.count, 'period', tr)), r.condition.open && tr('the last still open'),
            r.aggregated && tr('from aggregated data: zoom in for raw')].filter(Boolean).join(', ');
    }
    if (r.loading) return tr('Loading: its values come with their quality in a moment');
    if (r.bars && r.pen.bars) {
        const bars = `${plural(r.bars.count, 'bar', tr)}, ${barQualifier(r.pen.bars)}`;
        if (!r.bars.running) return bars;
        return r.bars.beyond ? tr('{0} (the last one so far: {1})', bars, r.bars.beyond) : tr('{0} (the last one so far)', bars);
    }
    if (r.points) {
        const detail = r.aggregated
            ? (r.calculated ? 'calculated from aggregated data: zoom in for raw' : 'aggregated to the chart width')
            : r.reduced ? 'changes reduced to the chart width: zoom in for every change'
                : r.calculated ? 'calculated from raw data' : 'raw';
        return `${plural(r.points, 'point', tr)}, ${tr(detail)}`;
    }
    return r.heldFrom ? tr('No samples in this range: {0}', r.heldFrom) : tr('No data in this range');
}

/** "1 point", "1,348 points". */
export function plural(n: number, word: string, tr = english): string {
    return tr(`{0} ${word}${n === 1 ? '' : 's'}`, n.toLocaleString('en'));
}
