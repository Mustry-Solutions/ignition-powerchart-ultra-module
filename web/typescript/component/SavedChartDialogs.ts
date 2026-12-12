/**
 * What the chart's Save button and its dialogs about saved charts do on screen: Save, Save a copy,
 * Rename, Share, Revert to saved and Delete, and the saved chart on screen found gone. One rule for
 * every such dialog: it keeps the chart it was opened on (the chart generation, the saved chart's
 * id and revision, `Asked`), and once the chart on screen is another (opened, new, browser Back or
 * Forward, a pasted link, another configuration) or was saved again, it closes (`changed`) and a
 * submit of it is refused: nothing typed or confirmed for one chart is applied to another. The
 * requests and the order of their answers are `SavedCharts`'; this class says what an answer does
 * (the dialog, the address, a toast, the component's events). No React, so its races are tested
 * on their own.
 */
import { Asked, lostChart, SavedTarget, savedTarget, stillAsked } from '../chart/actions';
import { ChartState, notesRefusal } from '../chart/state';
import { emptyHistory, RangeHistory } from '../chart/timeModel';
import type { SaveMode, SaveValues } from './Dialogs';
import { codeOf, errorText } from './errors';
import { busyWait, ChartUsage, COUNTS_BUSY_RETRY_MS, Deletion, isHidden, RESTORE_DAYS, SavedChart, SavedCharts, ShareRoles } from './SavedCharts';

/**
 * What the chart says of a write that was made but whose chart this user can no longer open (the
 * gateway's hidden answer): `done` ("Saved."), then that nothing of it is shown.
 */
export function hiddenWrite(done: string): string {
    return `${done} You can no longer open that chart (your roles or the configuration changed), so what is on screen stays as an unsaved chart.`;
}

/** A dialog about the chart on screen as a saved chart, with the chart it was opened on. */
export type SavedDialog =
    // (`initial`: the dialog's fields as they were when it opened.)
    | { kind: 'save'; mode: SaveMode; asked: Asked; initial: SaveValues }
    // (`opensLostSince`: opened from the clean-up list while some opens could not be counted, see ListedDelete.)
    | { kind: 'delete'; asked: Asked & { chart: NonNullable<Asked['chart']> }; opensLostSince?: number | null; listedAt?: number | null }
    | { kind: 'revert'; asked: Asked & { chart: NonNullable<Asked['chart']> } };

/**
 * What a dialog opened from the Charts list belongs to: the chart generation and the configuration
 * generation it was opened in. Once either moved on (another chart on screen, another configuration)
 * it closes and a submit of it is refused: the list it came from is no longer the one shown.
 */
export interface ListScope {
    gen: number;
    config: number;
}

/**
 * The Delete confirmation of a chart in the Charts list (its owner's, or any chart for an admin; the
 * chart on screen too): about that row's chart, title and revision as the list showed them.
 */
export interface ListedDelete {
    kind: 'deleteListed';
    target: SavedTarget;
    /** Whose it is, for the confirmation's words (null: the user's own). */
    owner: string | null;
    scope: ListScope;
    /**
     * From the admins' clean-up list while the gateway lost opens since this time (`UnusedCharts.opensLostSince`):
     * the chart may have been opened, which the confirmation says.
     */
    opensLostSince?: number | null;
    /** From the admins' clean-up list: the time it was read for (`UnusedCharts.listedAt`), refused when opened since. */
    listedAt?: number | null;
}

/**
 * Rename or Share of a chart in the Charts list that is not the one on screen (its owner's, or any chart for an
 * admin): about that row's chart, title, tags, sharing and revision as the list showed them, the same rule as
 * Delete from a row (`ListedDelete`): the write names that revision, refused when the chart was saved since.
 */
export interface ListedSave {
    kind: 'saveListed';
    mode: 'rename' | 'share';
    target: SavedTarget;
    initial: SaveValues;
    scope: ListScope;
}

/**
 * Where a delete from the Charts list comes from: the admins' clean-up list as it was read (the time it was
 * read for, which a delete names, and since when it said opens were lost), or (null) the list.
 */
export interface CleanUpRead {
    opensLostSince: number | null;
    listedAt: number | null;
}

/**
 * The usage dialog of a saved chart (its opens per week): asked (`usage` and `error` null), answered, or
 * failed; closed once another chart or configuration is on screen (`scope`, `changed`).
 */
export interface UsageView {
    kind: 'usage';
    id: string;
    title: string;
    usage: ChartUsage | null;
    error: string | null;
    scope: ListScope;
}

/** What the usage dialog says while its counts are busy and it reads them again soon. */
export const USAGE_BUSY_AGAIN = 'Open counts are being read already; trying again in a moment.';
/** What it says when they were still busy at its last try. */
export const USAGE_BUSY_LATER = 'Open counts are being read already; try again later.';

/** The dialogs opened from the Charts list, each with the list it was opened from (`ListScope`). */
type ListDialog = ListedDelete | ListedSave | UsageView;

/** Whether a dialog is a delete confirmation (the toolbar's, or one from the Charts list). */
function isDelete(d: { kind: string } | null): boolean {
    return !!d && (d.kind === 'delete' || d.kind === 'deleteListed');
}

function isListDialog(d: { kind: string } | null): d is ListDialog {
    return !!d && (d.kind === 'deleteListed' || d.kind === 'saveListed' || d.kind === 'usage');
}

const KINDS = new Set(['save', 'delete', 'revert']);

/** Whether a dialog is one of these (the chart has other dialogs and editors too). */
export function isSavedDialog(d: { kind: string } | null): d is SavedDialog {
    return !!d && KINDS.has(d.kind) && 'asked' in d;
}

/** The part of the chart's state these dialogs read and write. */
export interface DialogState {
    user: { canShare: boolean };
    chart: ChartState;
    saved: SavedChart | null;
    dialog: { kind: string } | ListedDelete | ListedSave | UsageView | null;
    dialogBusy: boolean;
    dialogError: string | null;
    notice: { kind: 'error' | 'info'; text: string } | null;
    history: RangeHistory;
    shareRoles: ShareRoles | null;
}

export interface DialogHost {
    state(): DialogState;
    /** Changes the chart's state from its latest value. */
    update(patch: Partial<DialogState>): void;
    /** Changes whenever another chart is put on screen (see `stillAsked`). */
    generation(): number;
    /** Changes whenever another chart is asked for, also one still on its way (see `editor.ChartGenerations`). */
    askedGeneration(): number;
    /** Changes whenever the chart switches to another configuration. */
    configGeneration(): number;
    mounted(): boolean;
    savedCharts: SavedCharts;
    /** A saved chart's state cut to what the configuration allows now, with what was cut said. */
    adapted(state: ChartState): { chart: ChartState; notice: DialogState['notice'] };
    /** A first title for a new chart. */
    suggestedTitle(): string;
    /** The address names the saved chart `id` (null: none); `push` adds a history entry. */
    navigate(id: string | null, push: boolean): void;
    /** The chart's state in the address, written soon. */
    scheduleUrl(): void;
    /** Says `text`, with a button (Undo) when `action` is given. */
    toast(text: string, action?: { label: string; run: () => void }): void;
    /** A component event (onChartSaved, onChartDeleted). */
    fire(event: string, payload: Record<string, unknown>): void;
    /** Where the keyboard focus goes once the saved chart `id` has drawn (Share). */
    focusIntent(id: string): void;
    /** Whether the chart reads the saved charts' list (not in a clean display). */
    listsCharts(): boolean;
    /** Whether the view shows the chart read-only (its `readOnly` prop): nothing is deleted then. */
    readOnly(): boolean;
}

export class SavedChartDialogs {
    constructor(private host: DialogHost) {}

    /** The chart on screen as a dialog opened now keeps it. */
    private asked(): Asked {
        return { gen: this.host.generation(), chart: savedTarget(this.host.state().saved) };
    }

    /** Whether the dialog `d` still asks about the chart on screen. */
    stillAsked(d: SavedDialog): boolean {
        return stillAsked(d.asked, this.host.generation(), this.host.state().saved);
    }

    /** The dialog on screen, if it is one of these and still about the chart on screen. */
    private current(): SavedDialog | null {
        const d = this.host.state().dialog;
        return isSavedDialog(d) && this.stillAsked(d) ? d : null;
    }

    /**
     * The chart's state changed: a dialog about a chart that is no longer the one on screen, or that
     * was saved again since it opened, closes (whatever it was doing: its answer then goes to a
     * toast). True when it closed one.
     */
    changed(): boolean {
        const d = this.host.state().dialog;
        const stale = isSavedDialog(d) ? !this.stillAsked(d) : isListDialog(d) && !this.inScope(d.scope);
        // (A delete asked before the view turned read-only is no longer one it may make.)
        if (!stale && isDelete(d) && this.host.readOnly()) {
            this.host.update({ dialog: null, dialogBusy: false, dialogError: null });
            return true;
        }
        if (!stale) return false;
        this.host.update({ dialog: null, dialogBusy: false, dialogError: null });
        if (isListDialog(d) && d.kind === 'usage') this.usageAgain(null);
        return true;
    }

    /** The chart and configuration generations a dialog opened from the Charts list now belongs to. */
    listScope(): ListScope {
        return { gen: this.host.generation(), config: this.host.configGeneration() };
    }

    /** Whether a dialog opened in `scope` still belongs to the chart and configuration on screen. */
    inScope(scope: ListScope): boolean {
        return scope.gen === this.host.generation() && scope.config === this.host.configGeneration();
    }

    // ----- Save -----

    /** The toolbar's Save: the saved chart on screen saved again when the user may, else the Save dialog. */
    save(): void {
        const saved = this.host.state().saved;
        if (saved && saved.canEdit) void this.saveExisting();
        else this.openSave('save');
    }

    /** Counts the times the roles to share with were asked: only the latest answer is shown. */
    private rolesAsked = 0;

    /**
     * Opens the Save, Save a copy, Rename or Share dialog, its fields from the chart on screen now.
     * One that shares asks the gateway for the roles to share with (the previous answer shows
     * meanwhile), shown while that dialog is still open.
     */
    openSave(mode: SaveMode): void {
        const s = this.host.state();
        const saved = s.saved;
        const initial: SaveValues = mode === 'copy'
            ? { title: saved ? `Copy of ${saved.title}` : '', tags: saved ? saved.tags : [], visibility: 'private', roles: [] }
            : saved && mode !== 'save'
                ? { title: saved.title, tags: saved.tags, visibility: saved.visibility, roles: saved.roles }
                : { title: this.host.suggestedTitle(), tags: [], visibility: 'private', roles: [] };
        // (Rename and Share are about a saved chart: without one there is nothing to open.)
        if (!saved && (mode === 'rename' || mode === 'share')) return;
        const d: SavedDialog = { kind: 'save', mode, asked: this.asked(), initial };
        this.host.update({ dialog: d, dialogBusy: false, dialogError: null });
        if (mode === 'rename' || !s.user.canShare) return;
        const ask = ++this.rolesAsked;
        void this.host.savedCharts.shareRoles().then((shareRoles) => {
            if (this.host.mounted() && ask === this.rolesAsked && this.host.state().dialog === d) this.host.update({ shareRoles });
        });
    }

    /**
     * Rename or Share from a Charts row: for the saved chart on screen at the revision the row showed, the toolbar's
     * (`openSave`); for any other, a dialog about the row's own chart as the list showed it (`ListedSave`), which a
     * submit names at that revision. Share asks for the roles to share with, as `openSave` does.
     */
    openSaveListed(mode: 'rename' | 'share', c: SavedTarget & { tags: string[]; visibility: string; roles: string[] }): void {
        const s = this.host.state();
        if (s.saved?.id === c.id && s.saved.revision === c.revision) {
            this.openSave(mode);
            return;
        }
        const visibility = (c.visibility === 'everyone' || c.visibility === 'roles' ? c.visibility : 'private') as SaveValues['visibility'];
        const d: ListedSave = { kind: 'saveListed', mode, target: { id: c.id, title: c.title, revision: c.revision },
            initial: { title: c.title, tags: c.tags, visibility, roles: c.roles }, scope: this.listScope() };
        this.host.update({ dialog: d, dialogBusy: false, dialogError: null });
        if (mode === 'rename' || !s.user.canShare) return;
        const ask = ++this.rolesAsked;
        void this.host.savedCharts.shareRoles().then((shareRoles) => {
            if (this.host.mounted() && ask === this.rolesAsked && this.host.state().dialog === d) this.host.update({ shareRoles });
        });
    }

    /**
     * The Rename or Share dialog of a Charts row submitted: the title and tags, or the sharing, of the chart it
     * was opened on, at the revision it showed. Refused, and the dialog closed, once another chart or configuration
     * is on screen; the list is read again once it is made.
     */
    async submitSaveListed(v: SaveValues): Promise<void> {
        const d = this.host.state().dialog;
        if (!d || d.kind !== 'saveListed') return;
        const listed = d as ListedSave;
        if (!this.inScope(listed.scope) || this.host.readOnly()) {
            this.host.update({ dialog: null, dialogBusy: false, dialogError: null });
            return;
        }
        this.host.update({ dialogBusy: true, dialogError: null });
        const r = await this.host.savedCharts.updateListed(listed.target, listed.mode === 'rename'
            ? { title: v.title, tags: v.tags } : { visibility: v.visibility, roles: v.roles });
        if (!this.host.mounted()) return;
        const open = this.host.state().dialog === d;
        const done = listed.mode === 'rename' ? 'Renamed.' : v.visibility === 'private' ? 'The chart is private.' : 'Sharing updated.';
        if (r.ok) {
            if (open) this.host.update({ dialog: null, dialogBusy: false });
            this.host.toast(isHidden(r.value) ? `${done} You can no longer open that chart (your roles or the configuration changed).` : done);
        } else if (open) {
            this.host.update({ dialogBusy: false, dialogError: errorText(r.error) });
        } else {
            this.host.toast(`Not done: ${errorText(r.error)}`);
        }
    }

    /** Saves the chart on screen onto its saved chart (Save, no dialog). */
    private async saveExisting(): Promise<void> {
        const saved = this.host.state().saved!;
        const state = this.host.state().chart;
        const refused = notesRefusal(state);
        if (refused) {
            this.host.update({ notice: { kind: 'error', text: `Not saved: ${refused}` } });
            return;
        }
        // (A second click while the first save is on its way is not sent again.)
        const r = await this.host.savedCharts.save(saved, state);
        if (!this.host.mounted() || !r) return;
        if (r.ok && !r.current) {
            // Another chart is on screen now: the reply belongs to the one that was saved.
            this.host.toast(isHidden(r.value) ? hiddenWrite('Saved.') : 'Saved.');
            void this.host.savedCharts.load();
        } else if (r.ok) {
            const next = r.value;
            if (isHidden(next)) {
                this.detach(hiddenWrite('Saved.'));
                return;
            }
            this.host.focusIntent(next.id);
            this.host.update({ saved: { ...next, state }, notice: null });
            this.host.toast('Saved.');
            this.host.fire('onChartSaved', { chartId: next.id, title: next.title });
            void this.host.savedCharts.load();
        } else if (!r.current) {
            this.host.toast(`A chart was not saved: ${errorText(r.error)}`);
        } else if (!this.host.savedCharts.lostBy(r.error, saved.id)) {
            this.host.update({ notice: { kind: 'error', text: `Not saved: ${errorText(r.error)}` } });
        }
    }

    /**
     * The Save, Save a copy, Rename or Share dialog submitted: a new chart from the chart on screen,
     * or the title, tags or sharing of the saved chart the dialog opened on, at the revision it
     * opened at. Refused unless the dialog is still about the chart on screen.
     */
    async submitSave(v: SaveValues): Promise<void> {
        const d = this.current();
        if (!d || d.kind !== 'save') return;
        const s = this.host.state();
        const saved = s.saved;
        const fresh = d.mode === 'save' || d.mode === 'copy';
        if (!fresh && !saved) return;
        const state = s.chart;
        const refused = fresh ? notesRefusal(state) : null;
        if (refused) {
            this.host.update({ dialogBusy: false, dialogError: refused });
            return;
        }
        this.host.update({ dialogBusy: true, dialogError: null });
        const r = fresh
            ? await this.host.savedCharts.create({ title: v.title, tags: v.tags, visibility: v.visibility, roles: v.roles, state })
            : await this.host.savedCharts.update(saved!, d.mode === 'rename'
                ? { title: v.title, tags: v.tags } : { visibility: v.visibility, roles: v.roles });
        if (!this.host.mounted()) return;
        // (Whether this dialog is still open: it closes when the chart on screen changed meanwhile.)
        const open = this.host.state().dialog === d;
        const done = d.mode === 'copy' ? 'Saved as a copy.' : d.mode === 'save' ? 'Saved.' : d.mode === 'rename' ? 'Renamed.'
            : v.visibility === 'private' ? 'The chart is private.' : 'Sharing updated.';
        const close: Partial<DialogState> = open ? { dialog: null, dialogBusy: false } : {};
        if (r.ok && !r.current) {
            // Another chart is on screen now: the list shows what was done.
            this.host.update(close);
            this.host.toast(isHidden(r.value) ? hiddenWrite(done) : fresh ? `${done} "${r.value.title}" is in the Charts tab.` : done);
            void this.host.savedCharts.load();
            return;
        }
        if (r.ok && isHidden(r.value)) {
            // Made, but nothing of it is shown: a new chart is not attached, and the saved chart on
            // screen (renamed or shared) is no longer one this user can open.
            this.host.update(close);
            if (fresh) {
                this.host.toast(hiddenWrite(done));
                void this.host.savedCharts.load();
            } else {
                this.detach(hiddenWrite(done));
            }
            return;
        }
        if (r.ok) {
            const value = r.value as SavedChart;
            if (fresh) {
                const next = { ...value, state };
                this.host.focusIntent(next.id);
                this.host.update({ ...close, saved: next, notice: null, history: emptyHistory(state) });
                this.host.navigate(next.id, true);
                this.host.fire('onChartSaved', { chartId: next.id, title: next.title });
            } else {
                // Rename and share do not save the chart on screen: keep the saved state as it was.
                this.host.update({ ...close, saved: { ...value, state: saved!.state } });
            }
            this.host.toast(done);
            void this.host.savedCharts.load();
            return;
        }
        // (Renamed or shared after someone else deleted it: said as on a link to it.)
        if (r.current && !fresh && this.host.savedCharts.lostBy(r.error, saved!.id)) return;
        // The dialog shows the error only while it is still open about the chart on screen.
        if (open) this.host.update({ dialogBusy: false, dialogError: errorText(r.error) });
        else this.host.toast(`Not done: ${errorText(r.error)}`);
    }

    // ----- Delete and Revert -----

    /**
     * Opens the Delete confirmation about the saved chart on screen as it is now (its id, title and
     * revision): the toolbar's Delete, and the Charts list's for the chart on screen. `cleanUp` is the
     * clean-up list it was deleted from (null: none); not given (the toolbar's), the clean-up list on
     * screen when it lists the chart, so that delete is checked as one from its row (`SavedCharts.cleanUpOf`).
     */
    openDelete(cleanUp?: CleanUpRead | null): void {
        const asked = this.asked();
        if (!asked.chart) return;
        const from = cleanUp === undefined ? this.host.savedCharts.cleanUpOf(asked.chart.id) : cleanUp;
        const d: SavedDialog = { kind: 'delete', asked: { ...asked, chart: asked.chart }, opensLostSince: from?.opensLostSince ?? null,
            listedAt: from?.listedAt ?? null };
        this.host.update({ dialog: d, dialogBusy: false, dialogError: null });
    }

    /** Deletes the saved chart the confirmation was about, at the revision it showed. */
    async submitDelete(): Promise<void> {
        const d = this.current();
        if (!d || d.kind !== 'delete') return;
        if (this.host.readOnly()) {
            this.host.update({ dialog: null, dialogBusy: false, dialogError: null });
            return;
        }
        const target = d.asked.chart;
        const config = this.host.configGeneration();
        this.host.update({ dialogBusy: true, dialogError: null });
        const r = await this.host.savedCharts.remove(target, cleanUpOfDialog(d));
        if (!this.host.mounted()) return;
        const open = this.host.state().dialog === d;
        // (Refused from the clean-up list, as opened since it was read: the list read again, the clean-up with it.
        // Not when busy: nothing was written, and the dialog stays for a retry the read would keep from its turn.)
        if (!r.ok && d.listedAt && codeOf(r.error) !== 'busy' && config === this.host.configGeneration()) {
            void this.host.savedCharts.load();
        }
        if (r.ok && config !== this.host.configGeneration()) {
            // (Made under the configuration before: what the list and the chart on screen show now are
            // another configuration's, so only the delete itself is said.)
            if (open) this.host.update({ dialog: null, dialogBusy: false });
            this.host.toast(`"${target.title}" was deleted.`);
            this.host.fire('onChartDeleted', { chartId: target.id });
        } else if (r.ok && !r.current) {
            // (Another chart was opened before the answer came: the delete said, with its Undo.)
            if (open) this.host.update({ dialog: null, dialogBusy: false });
            this.deletedToast(`"${target.title}" was deleted.`, this.undo(r.value, null));
            this.host.fire('onChartDeleted', { chartId: target.id });
            void this.host.savedCharts.load();
        } else if (r.ok) {
            const was = this.host.state().saved;
            this.host.update({ saved: null, ...(open ? { dialog: null, dialogBusy: false } : {}) });
            this.host.navigate(null, false);
            this.host.scheduleUrl();
            this.deletedToast('Chart deleted. What is on screen is kept as an unsaved chart.', this.undo(r.value, was?.id === target.id ? was : null));
            this.host.fire('onChartDeleted', { chartId: target.id });
            void this.host.savedCharts.load();
        } else if (open) {
            // The dialog shows the error only while it is still open about the chart on screen.
            this.host.update({ dialogBusy: false, dialogError: errorText(r.error) });
        } else {
            this.host.toast(`Not deleted: ${errorText(r.error)}`);
        }
    }

    /**
     * A delete said in a toast; with its Undo, which lasts only as long as the toast, also where the chart can be
     * restored after that: "Also in Recently deleted for 30 days." (`RESTORE_DAYS`, the gateway's `ChartUsage.RESTORE_DAYS`).
     */
    private deletedToast(text: string, undo: { label: string; run: () => void } | undefined) {
        if (!undo) {
            this.host.toast(text);
            return;
        }
        this.host.toast(`${text} Also in Recently deleted for ${RESTORE_DAYS} days.`, undo);
    }

    /**
     * A delete's Undo (none when the gateway did not say what it deleted, or the view is read-only): a
     * restore of that deletion, under the configuration it was made in only, and not once the view is
     * read-only (asked when it is clicked). It only restores: it asks for no chart and replaces nothing on
     * screen. `was`: the saved chart that was on screen as the delete left it there as an unsaved copy;
     * while that copy is still on screen (no other chart asked for or shown since, none attached), it is
     * attached to the restored chart at the revision the restore made, as stored (the copy's own saved
     * state when the delete was of its revision; else, deleted from a row at another revision, the stored
     * state read without opening anything, `storedState`), so what was changed on screen before or after
     * the delete stays and shows as Changed where it differs. Else the toast says where to find it.
     */
    private undo(d: Deletion | null, was: SavedChart | null): { label: string; run: () => void } | undefined {
        if (!d || this.host.readOnly()) return undefined;
        const config = this.host.configGeneration();
        const generation = this.host.generation();
        const asked = this.host.askedGeneration();
        const copyStill = () => !!was && this.host.mounted() && config === this.host.configGeneration()
            && generation === this.host.generation() && asked === this.host.askedGeneration() && !this.host.state().saved;
        return {
            label: 'Undo',
            run: () => void (async () => {
                if (this.host.readOnly()) {
                    this.host.toast(`"${d.title}" was not restored: the chart is read-only now.`);
                    return;
                }
                if (config !== this.host.configGeneration()) {
                    this.host.toast(`"${d.title}" was not restored: the chart uses another configuration now.`);
                    return;
                }
                const r = await this.host.savedCharts.restore(d, false);
                if (!r || !this.host.mounted()) return;
                const c = r.chart;
                // (Restored with its acknowledgement alone, the fuller answer missing: the restore is the
                // deletion's revision and one, everything else as it was, so the copy still on screen is put
                // back on it all the same; the check after it says what the user may do with it.)
                const revision = c ? c.revision! : r.hidden ? null : d.revision + 1;
                const stored = was && revision !== null && copyStill()
                    ? (was.revision === d.revision ? was.state : await this.host.savedCharts.storedState(d.id, revision))
                    : null;
                if (was && revision !== null && stored && copyStill()) {
                    this.host.update({ saved: c ? { ...was, title: c.title, tags: c.tags, visibility: c.visibility as SavedChart['visibility'],
                        roles: c.roles, owner: c.owner, mine: c.mine, canEdit: c.canEdit, canShare: c.canShare ?? was.canShare,
                        revision, state: stored } : { ...was, revision, state: stored } });
                    this.host.navigate(d.id, false);
                    this.host.scheduleUrl();
                    this.host.toast(`"${d.title}" was restored.`);
                    void this.host.savedCharts.check();
                } else {
                    this.host.toast(`"${d.title}" was restored: open it from the Charts tab.`);
                }
            })()
        };
    }

    /**
     * Delete from the Charts list: for the saved chart on screen, the toolbar's Delete (`openDelete`: its
     * words, and what is on screen kept as an unsaved chart); for any other, a confirmation about the
     * row's own chart, title and revision as the list showed them: the delete is refused when the chart
     * was saved since. From the clean-up list (`cleanUp`): refused when the chart was opened since it was
     * read, and while opens were lost (`opensLostSince`) the confirmation says so.
     */
    openDeleteListed(target: SavedTarget, owner: string | null, cleanUp: CleanUpRead | null = null): void {
        // (The chart on screen at the revision the row showed: the toolbar's Delete. Saved again since the
        // list was read, the row's revision is the one confirmed, which the gateway then refuses.)
        const saved = this.host.state().saved;
        if (saved?.id === target.id && saved.revision === target.revision) {
            this.openDelete(cleanUp);
            return;
        }
        const d: ListedDelete = { kind: 'deleteListed', target: { id: target.id, title: target.title, revision: target.revision }, owner,
            scope: this.listScope(), opensLostSince: cleanUp?.opensLostSince ?? null, listedAt: cleanUp?.listedAt ?? null };
        this.host.update({ dialog: d, dialogBusy: false, dialogError: null });
    }

    /**
     * Deletes the chart the list's confirmation was about, at the revision it showed; the list is read
     * again. Refused, and the dialog closed, once another chart or configuration is on screen. An answer that
     * comes after a switch of configuration says the delete and nothing more: the list and the chart
     * on screen are another configuration's by then.
     */
    async submitDeleteListed(): Promise<void> {
        const d = this.host.state().dialog;
        if (!d || d.kind !== 'deleteListed') return;
        const listed = d as ListedDelete;
        if (!this.inScope(listed.scope)) {
            this.host.update({ dialog: null, dialogBusy: false, dialogError: null });
            return;
        }
        if (this.host.readOnly()) {
            this.host.update({ dialog: null, dialogBusy: false, dialogError: null });
            return;
        }
        const target = listed.target;
        this.host.update({ dialogBusy: true, dialogError: null });
        const r = await this.host.savedCharts.removeListed(target, cleanUpOfDialog(listed));
        if (!this.host.mounted()) return;
        const open = this.host.state().dialog === d;
        if (r.ok) {
            if (open) this.host.update({ dialog: null, dialogBusy: false });
            const here = listed.scope.config === this.host.configGeneration();
            const was = here ? this.host.state().saved : null;
            if (was?.id === target.id) {
                // (The chart on screen, at another revision than the row's, or opened meanwhile: kept as an
                // unsaved chart, as the toolbar's Delete keeps it, and its Undo attaches it again.)
                this.host.update({ saved: null });
                this.host.navigate(null, false);
                this.host.scheduleUrl();
                this.deletedToast('Chart deleted. What is on screen is kept as an unsaved chart.', this.undo(r.value, was));
            } else {
                this.deletedToast(`"${target.title}" was deleted.`, here ? this.undo(r.value, null) : undefined);
            }
            this.host.fire('onChartDeleted', { chartId: target.id });
        } else if (open) {
            this.host.update({ dialogBusy: false, dialogError: errorText(r.error) });
        } else {
            this.host.toast(`Not deleted: ${errorText(r.error)}`);
        }
    }

    // ----- usage -----

    /** Counts the usage dialogs opened: an answer goes only into the dialog that asked, still open. */
    private usageAsked = 0;
    /** The usage dialog's read again of counts that were busy, waiting (`usageAgain`). */
    private usageRetry: ReturnType<typeof setTimeout> | null = null;

    /**
     * Opens the usage dialog of a saved chart and reads its opens per week; the answer, or why it did
     * not come, goes into that dialog only while it is still the one open (closed, replaced, or closed
     * by a switch of chart or configuration: dropped).
     */
    openUsage(id: string, title: string): void {
        const ask = ++this.usageAsked;
        this.usageAgain(null);
        const d: UsageView = { kind: 'usage', id, title, usage: null, error: null, scope: this.listScope() };
        this.host.update({ dialog: d, dialogBusy: false, dialogError: null });
        // (Still the dialog that asked: open, of this chart, under the chart and configuration it opened in.)
        const open = () => {
            const now = this.host.state().dialog;
            return this.host.mounted() && ask === this.usageAsked && now?.kind === 'usage' && (now as UsageView).id === id
                && this.inScope(d.scope) ? (now as UsageView) : null;
        };
        const into = (patch: Partial<UsageView>) => {
            const now = open();
            if (now) this.host.update({ dialog: { ...now, ...patch } });
        };
        const read = (tries: number) => {
            this.host.savedCharts.usage(id).then((usage) => {
                // (Counts busy, another read held their turn: read again while the dialog is open, as the list is.)
                if (usage.busy === true && tries < COUNTS_BUSY_RETRY_MS.length && open()) {
                    into({ usage: { ...usage, problem: USAGE_BUSY_AGAIN } });
                    this.usageAgain(busyWait(tries), () => { if (open()) read(tries + 1); });
                    return;
                }
                into({ usage: usage.busy === true ? { ...usage, problem: USAGE_BUSY_LATER } : usage });
            // (A read again that failed: its error alone, the busy line it was to replace gone.)
            }, (e: unknown) => into({ error: errorText(e), usage: null }));
        };
        read(0);
    }

    /** The usage dialog's next read of busy counts (null: none, the one waiting dropped). */
    private usageAgain(wait: number | null, then?: () => void): void {
        if (this.usageRetry !== null) clearTimeout(this.usageRetry);
        this.usageRetry = null;
        if (wait === null || !then) return;
        this.usageRetry = setTimeout(() => {
            this.usageRetry = null;
            then();
        }, wait);
    }

    /** Opens the Revert to saved confirmation about the saved chart on screen. */
    openRevert(): void {
        const asked = this.asked();
        if (!asked.chart) return;
        const d: SavedDialog = { kind: 'revert', asked: { ...asked, chart: asked.chart } };
        this.host.update({ dialog: d, dialogError: null });
    }

    /** Puts the saved chart's state back on screen, as Open has it: cut to what the configuration allows now. */
    revert(): void {
        const d = this.current();
        const saved = this.host.state().saved;
        if (!d || d.kind !== 'revert' || !saved) return;
        const cut = this.host.adapted(saved.state);
        this.host.update({ chart: cut.chart, history: emptyHistory(saved.state), dialog: null, notice: cut.notice ?? this.host.state().notice });
    }

    // ----- gone -----

    /**
     * The saved chart on screen was written but can no longer be opened by this user: what is on
     * screen stays, as an unsaved chart (its title, star and link go), and the toast says why.
     */
    private detach(text: string): void {
        this.host.update({ saved: null, notice: null });
        this.host.navigate(null, false);
        this.host.scheduleUrl();
        this.host.toast(text);
        if (this.host.listsCharts()) void this.host.savedCharts.load();
    }

    /**
     * The saved chart on screen was deleted (or unshared) by someone else: said as a link to it
     * would say it, and what is on screen stays, as an unsaved chart (its title, star and link go;
     * a dialog about it closes, see `changed`).
     */
    lost(id: string, status: string, reload = true): void {
        if (this.host.state().saved?.id !== id) return;
        this.host.update({ saved: null, notice: { kind: 'error', text: lostChart(status) } });
        this.host.navigate(null, false);
        this.host.scheduleUrl();
        // The Charts list as it is now (unless it was what said so): it still had this chart, and
        // maybe more of the owner's, deleted with it.
        if (reload && this.host.listsCharts()) void this.host.savedCharts.load();
    }
}

/** The clean-up list a delete dialog was opened from, as the delete names it (null: none). */
function cleanUpOfDialog(d: { listedAt?: number | null; opensLostSince?: number | null }): CleanUpRead | null {
    return d.listedAt ? { listedAt: d.listedAt, opensLostSince: d.opensLostSince ?? null } : null;
}
