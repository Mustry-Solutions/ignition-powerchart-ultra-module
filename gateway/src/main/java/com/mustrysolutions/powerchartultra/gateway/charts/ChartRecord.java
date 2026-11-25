package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.List;

/**
 * A saved chart as stored.
 *
 * @param id random id, also the page parameter
 * @param ownerSource identity provider of the owner
 * @param ownerUser user name of the owner
 * @param ownerName display name of the owner
 * @param title chart title
 * @param folder folder path of the chart in its owner's list, "" for the top level, parts split by "/"
 * @param visibility who else may open it
 * @param shareRoles roles that may open it when the visibility is {@link Visibility#ROLES}
 * @param state the chart state, JSON as the component writes it
 * @param createdAt epoch milliseconds
 * @param updatedAt epoch milliseconds
 * @param updatedBy user name of the last editor
 * @param revision increases with every change
 * @param deletedAt epoch milliseconds of the deletion, 0 when not deleted
 */
public record ChartRecord(String id, String ownerSource, String ownerUser, String ownerName, String title,
        String folder, Visibility visibility, List<String> shareRoles, String state, long createdAt,
        long updatedAt, String updatedBy, long revision, long deletedAt) {

    public ChartRecord {
        ownerSource = ownerSource == null ? "" : ownerSource;
        ownerUser = ownerUser == null ? "" : ownerUser;
        ownerName = ownerName == null ? ownerUser : ownerName;
        title = title == null ? "" : title;
        folder = folder == null ? "" : folder;
        visibility = visibility == null ? Visibility.PRIVATE : visibility;
        shareRoles = shareRoles == null ? List.of() : List.copyOf(shareRoles);
        state = state == null ? "{}" : state;
        updatedBy = updatedBy == null ? "" : updatedBy;
    }

    public boolean deleted() {
        return deletedAt > 0;
    }
}
