package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.List;

/**
 * Who may do what with saved charts, from the configuration's roles. Pure: every check
 * the gateway makes before touching the chart table goes through here.
 *
 * <ul>
 *   <li>Read: the owner, the admin role, and per the chart's visibility everyone or the
 *       chart's roles. Anonymous sessions only read charts shared with everyone.</li>
 *   <li>Save a new chart (also Save a copy): signed-in users with a save role; with no save
 *       roles configured, every signed-in user.</li>
 *   <li>Edit, rename, move, delete: the owner or the admin role.</li>
 *   <li>Share (any visibility but private): an editor who has a share role or is admin;
 *       with no share roles configured, every editor who may save.</li>
 *   <li>Notes (historian annotations on the pens' tags): signed-in users with a note role or
 *       the admin role; with no note roles configured, everyone who may save. Notes live in the
 *       historian, so this does not need a chart database.</li>
 *   <li>Tags: the configuration's {@link ChartTags.Policy} (the tags it offers, and whether users
 *       make their own), for everyone who may save.</li>
 * </ul>
 */
public final class ChartPermissions {

    private final String adminRole;
    private final List<String> saveRoles;
    private final List<String> shareRoles;
    private final List<String> noteRoles;
    private final ChartTags.Policy tags;

    public ChartPermissions(String adminRole, List<String> saveRoles, List<String> shareRoles, List<String> noteRoles) {
        this(adminRole, saveRoles, shareRoles, noteRoles, ChartTags.Policy.OPEN);
    }

    public ChartPermissions(String adminRole, List<String> saveRoles, List<String> shareRoles, List<String> noteRoles,
            ChartTags.Policy tags) {
        this.tags = tags == null ? ChartTags.Policy.OPEN : tags;
        this.adminRole = adminRole == null ? "" : adminRole.trim();
        this.saveRoles = saveRoles == null ? List.of() : List.copyOf(saveRoles);
        this.shareRoles = shareRoles == null ? List.of() : List.copyOf(shareRoles);
        this.noteRoles = noteRoles == null ? List.of() : List.copyOf(noteRoles);
    }

    /** The tags a chart may carry under this configuration. */
    public ChartTags.Policy tags() {
        return tags;
    }

    /** Adds, changes and removes notes on the pens' tags. */
    public boolean canNote(ChartUser user) {
        if (!user.authenticated()) {
            return false;
        }
        if (isAdmin(user)) {
            return true;
        }
        return noteRoles.isEmpty() ? saveRoles.isEmpty() || user.hasAnyRole(saveRoles) : user.hasAnyRole(noteRoles);
    }

    public boolean isAdmin(ChartUser user) {
        return user.authenticated() && !adminRole.isEmpty() && user.hasRole(adminRole);
    }

    public boolean canSave(ChartUser user) {
        if (!user.authenticated()) {
            return false;
        }
        return isAdmin(user) || saveRoles.isEmpty() || user.hasAnyRole(saveRoles);
    }

    public boolean canShare(ChartUser user) {
        if (!canSave(user)) {
            return false;
        }
        return isAdmin(user) || shareRoles.isEmpty() || user.hasAnyRole(shareRoles);
    }

    public boolean canRead(ChartUser user, ChartRecord chart) {
        if (chart.deleted()) {
            return false;
        }
        if (user.owns(chart.ownerSource(), chart.ownerUser()) || isAdmin(user)) {
            return true;
        }
        return switch (chart.visibility()) {
            case EVERYONE -> true;
            case ROLES -> user.authenticated() && user.hasAnyRole(chart.shareRoles());
            case PRIVATE -> false;
        };
    }

    /** Owners and admins edit, rename, move and delete. */
    public boolean canEdit(ChartUser user, ChartRecord chart) {
        if (chart.deleted() || !user.authenticated()) {
            return false;
        }
        return isAdmin(user) || (user.owns(chart.ownerSource(), chart.ownerUser()) && canSave(user));
    }

    /**
     * Whether the user may see a deleted chart among the recently deleted: its owner, or an admin.
     */
    public boolean canSeeDeleted(ChartUser user, ChartRecord chart) {
        return chart.deleted() && user.authenticated()
            && (isAdmin(user) || user.owns(chart.ownerSource(), chart.ownerUser()));
    }

    /**
     * Whether the user may restore a deleted chart: an admin (also one whose owner may no longer save),
     * or its owner while they may save.
     */
    public boolean canRestore(ChartUser user, ChartRecord chart) {
        return chart.deleted() && user.authenticated()
            && (isAdmin(user) || (user.owns(chart.ownerSource(), chart.ownerUser()) && canSave(user)));
    }

    /** Whether the user may set this visibility on a chart they can edit. */
    public boolean canSetVisibility(ChartUser user, Visibility visibility) {
        return visibility == Visibility.PRIVATE ? canSave(user) : canShare(user);
    }

    /** Why a stored chart cannot be read; {@link ReadStatus#OK} when it can. */
    public ReadStatus readStatus(ChartUser user, ChartRecord chart) {
        if (chart == null) {
            return ReadStatus.NOT_FOUND;
        }
        if (chart.deleted()) {
            return ReadStatus.REMOVED;
        }
        return canRead(user, chart) ? ReadStatus.OK : ReadStatus.NO_ACCESS;
    }
}
