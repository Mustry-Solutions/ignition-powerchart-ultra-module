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
