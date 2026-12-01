/**
 * Which chart actions the toolbar offers. The gateway checks every action again; this
 * only keeps the menu honest. Pure.
 */

export interface UserInfo {
    authenticated: boolean;
    /** The roles that may save here, to say what is missing (empty: any signed-in user). */
    saveRoles?: string[];
    canSave: boolean;
    canShare: boolean;
    isAdmin: boolean;
}

export interface OpenChart {
    id: string;
    canEdit: boolean;
    canShare: boolean;
}

export interface Actions {
    save: boolean;
    saveCopy: boolean;
    rename: boolean;
    share: boolean;
    revert: boolean;
    remove: boolean;
    /** Why Save is not offered, shown as a hint. */
    saveHint: string;
}

export function chartActions(user: UserInfo, chart: OpenChart | null, changed: boolean, readOnly: boolean): Actions {
    if (readOnly) {
        return { save: false, saveCopy: false, rename: false, share: false, revert: false, remove: false, saveHint: '' };
    }
    const saveHint = !user.authenticated ? 'Sign in to save charts.'
        : !user.canSave ? (user.saveRoles && user.saveRoles.length
            ? `Saving here needs the role ${user.saveRoles.join(' or ')}.` : 'You may not save charts here.') : '';
    if (!chart) {
        return { save: user.canSave, saveCopy: false, rename: false, share: false, revert: false, remove: false,
            saveHint };
    }
    return {
        save: chart.canEdit && changed,
        saveCopy: user.canSave,
        rename: chart.canEdit,
        // Someone who may not share can still make a shared chart of theirs private.
        share: chart.canEdit,
        revert: changed,
        remove: chart.canEdit,
        saveHint: chart.canEdit ? '' : saveHint || 'Only the owner can change this chart. Save a copy to keep your changes.'
    };
}

/**
 * Message for a chart that could not be opened. Never contains the chart's title. instead: what is
 * shown in its place, said after the reason so it is not taken for the chart the link meant: the
 * view's new chart (its starting pens), or an empty one.
 */
export function openFailure(status: string, signedIn = true, instead?: 'new' | 'empty'): string {
    const then = instead === 'new' ? ' Showing a new chart instead.' : instead === 'empty' ? ' Showing an empty chart instead.' : '';
    switch (status) {
        case 'noAccess':
            return (signedIn ? 'You do not have access to this chart. Ask its owner to share it with you.'
                : 'You do not have access to this chart. Sign in, or ask its owner to share it with everyone.') + then;
        case 'removed':
            return `This chart was deleted.${then}`;
        case 'notFound':
            return `There is no chart at this link.${then}`;
        default:
            return `This chart could not be opened.${then}`;
    }
}

/**
 * What a chart says when a saved chart could not be opened, and whether the link's chart state
 * goes from the address: only when the gateway said why (no access, removed, not found). An
 * answer that did not come (busy, timed out, not connected) leaves the link as it is, so a reload
 * opens it again.
 */
export function openRefused(r: { status: string } | { error: unknown }, signedIn: boolean, instead: 'new' | 'empty'):
    { text: string; clearLink: boolean } {
    if ('status' in r) return { text: openFailure(r.status, signedIn, instead), clearLink: true };
    const why = r.error instanceof Error ? r.error.message : String(r.error);
    return { text: `This chart could not be opened: ${why.replace(/[.!?]?$/, '.')} Reload the page to try again.`, clearLink: false };
}

/**
 * What a chart says as it starts, also again after a switch of configuration: a link that could
 * not be read, else a problem of the configuration, else what was cut of the chart it shows (the
 * view's, or the one on screen kept under the new configuration). While a saved chart opens
 * instead (the view or the page's path asks for one), that chart is not what will be on screen:
 * nothing is said of it, and the saved chart's answer says its own (what was cut of it, or why it
 * could not be opened).
 */
export function startNotice<N>(n: { link: N | null; config: N | null; chart: N | null }, opensSaved: boolean): N | null {
    return n.link ?? n.config ?? (opensSaved ? null : n.chart);
}

/** What of a configuration decides whether a chart takes it in place or starts again under it. */
export interface ConfigIdentity {
    exists: boolean;
    savesCharts: boolean;
    /**
     * The chart table configured (an opaque text the gateway gives, the same while the database
     * connection and table prefix are); null: none configured; absent: not said.
     */
    chartTable?: string | null;
}

/**
 * How a chart takes its configuration read again after the gateway said it changed
 * (`configChanged`): `switch` when it came or went, or its chart table did (its saved charts are
 * another table's: as a switch of configuration), else `apply`, in place, the chart on screen kept.
 * The chart table the gateway names decides, also while it is out of use for a moment (saving off,
 * the same table); a gateway that does not name it: whether the configuration saves charts.
 */
export function configChange(before: ConfigIdentity | null, after: ConfigIdentity): 'switch' | 'apply' {
    if (!before || before.exists !== after.exists) return 'switch';
    if (before.chartTable !== undefined || after.chartTable !== undefined) {
        return (before.chartTable ?? null) !== (after.chartTable ?? null) ? 'switch' : 'apply';
    }
    return before.savesCharts !== after.savesCharts ? 'switch' : 'apply';
}

/** What a chart says of its configuration: that it is missing, or why its settings are not valid; else null. */
export function configProblem(c: { name: string; exists: boolean; problem?: string }): string | null {
    return !c.exists || c.problem ? c.problem ?? `No configuration named '${c.name}'.` : null;
}

/** Statuses (and error codes) that mean a saved chart is gone for this user: deleted, unshared, or unknown. */
export const LOST_STATUSES: ReadonlySet<string> = new Set(['removed', 'noAccess', 'notFound']);

/**
 * What the chart says when a request learns that the saved chart on screen was deleted (or
 * unshared) by someone else: the reason as a link to it would say it, nothing more of the chart,
 * and that what is on screen stays, as an unsaved chart.
 */
export function lostChart(status: string): string {
    const then = ' What is on screen stays as an unsaved chart: Save keeps it as a new one.';
    switch (status) {
        case 'noAccess':
            return `This chart is no longer shared with you.${then}`;
        case 'removed':
            return `This chart was deleted.${then}`;
        default:
            return `This chart no longer exists.${then}`;
    }
}

/**
 * Whether a list of the user's charts says the open chart is gone: its status from the
 * favourites when it is starred, 'ask' when it is missing from the list without one (the chart
 * itself must be asked), null when it is there.
 */
export function openChartGone(id: string, items: Array<{ id: string }>, favourites: Array<{ id: string; status: string }>): string | 'ask' | null {
    if (items.some((c) => c.id === id)) return null;
    const fav = favourites.find((f) => f.id === id);
    if (fav) return LOST_STATUSES.has(fav.status) ? fav.status : null;
    return 'ask';
}

/** The saved chart a dialog about it (Save, Save a copy, Rename, Share, Revert, Delete) is about, as it was when it opened. */
export interface SavedTarget {
    id: string;
    title: string;
    revision: number;
}

/** What a dialog opened now is about: the saved chart on screen now, null without one. */
export function savedTarget(saved: SavedTarget | null): SavedTarget | null {
    return saved ? { id: saved.id, title: saved.title, revision: saved.revision } : null;
}

/** The chart a dialog was opened on: the chart generation then (see `stillAsked`) and its saved chart, if any. */
export interface Asked {
    gen: number;
    chart: SavedTarget | null;
}

/**
 * Whether a dialog still asks about the chart on screen: the same chart generation (no other chart
 * was opened, made new, brought back by browser Back or Forward or pasted since) and the same
 * saved chart at the same revision, or still none. Once another chart is on screen, or the chart
 * was saved again (a Save on its way when the dialog opened), what the user typed or confirmed was
 * about a chart that is no longer there: the dialog closes, and is never applied to another.
 */
export function stillAsked(asked: Asked, gen: number, saved: { id: string; revision: number } | null): boolean {
    if (asked.gen !== gen) return false;
    if (!asked.chart) return !saved;
    return !!saved && saved.id === asked.chart.id && saved.revision === asked.chart.revision;
}
