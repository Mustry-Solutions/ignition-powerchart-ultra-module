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
 * @param folder folder path from before tags, "" for none: kept as stored, never written again
 * @param tags the chart's tags; null (a chart saved before tags): its folder as its one tag ({@link ChartTags#of})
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
        String folder, List<String> tags, Visibility visibility, List<String> shareRoles, String state, long createdAt,
        long updatedAt, String updatedBy, long revision, long deletedAt) {

    /** A chart from before tags: its folder is its one tag. */
    public ChartRecord(String id, String ownerSource, String ownerUser, String ownerName, String title,
            String folder, Visibility visibility, List<String> shareRoles, String state, long createdAt,
            long updatedAt, String updatedBy, long revision, long deletedAt) {
        this(id, ownerSource, ownerUser, ownerName, title, folder, null, visibility, shareRoles, state, createdAt,
            updatedAt, updatedBy, revision, deletedAt);
    }

    public ChartRecord {
        ownerSource = ownerSource == null ? "" : ownerSource;
        ownerUser = ownerUser == null ? "" : ownerUser;
        ownerName = ownerName == null ? ownerUser : ownerName;
        title = title == null ? "" : title;
        folder = folder == null ? "" : folder;
        tags = tags == null ? ChartTags.fromFolder(folder) : List.copyOf(tags);
        visibility = visibility == null ? Visibility.PRIVATE : visibility;
        shareRoles = shareRoles == null ? List.of() : List.copyOf(shareRoles);
        state = state == null ? "{}" : state;
        updatedBy = updatedBy == null ? "" : updatedBy;
    }

    public boolean deleted() {
        return deletedAt > 0;
    }
}
