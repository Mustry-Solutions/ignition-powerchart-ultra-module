package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.List;
import java.util.Locale;

import com.inductiveautomation.ignition.common.sqltags.model.types.DataType;

/**
 * The module's tables. Columns are only ever added (by {@code DBTableSchema}), never
 * dropped or renamed, so an upgrade keeps every saved chart.
 */
public final class StoreSchema {

    public record Column(String name, DataType type, boolean primaryKey) {
        Column(String name, DataType type) {
            this(name, type, false);
        }
    }

    /** Longest text in a String column. */
    public static final int MAX_STRING = 255;

    /** Saved charts; deleted charts stay as tombstones so a link can say "removed". */
    public static final List<Column> CHART_COLUMNS = List.of(
        new Column("chart_id", DataType.String, true),
        new Column("owner_source", DataType.String),
        new Column("owner_user", DataType.String),
        new Column("owner_name", DataType.String),
        new Column("title", DataType.String),
        new Column("folder", DataType.String),
        new Column("visibility", DataType.String),
        new Column("share_roles", DataType.Text),
        new Column("chart_state", DataType.Text),
        new Column("created_at", DataType.Int8),
        new Column("updated_at", DataType.Int8),
        new Column("updated_by", DataType.String),
        new Column("revision", DataType.Int8),
        new Column("deleted_at", DataType.Int8),
        // (A JSON array of the chart's tags; NULL on a chart saved before tags, whose folder then
        // reads as its one tag, ChartTags.of.)
        new Column("tags", DataType.Text),
        // (Who deleted the chart, its identity provider and username as one key, ChartStore.deleterKey:
        // NULL on a chart deleted before it, or never deleted.)
        new Column("deleted_by_key", DataType.String));

    /**
     * Which configuration a chart table belongs to: one row (slot 1). Two configurations
     * that reach the same table (through two connection names, say) would otherwise share
     * charts under different admin and save roles. {@code claim_id} is new with every claim
     * (never used again), so the claim read through two connections tells whether they reach
     * one table. {@code config_key} is the configuration's resource {@code uuid}, which a rename
     * keeps: the claim stays its own under any name.
     */
    public static final List<Column> OWNER_COLUMNS = List.of(
        new Column("owner_slot", DataType.Int8, true),
        new Column("config_name", DataType.String),
        new Column("claimed_at", DataType.Int8),
        new Column("claim_id", DataType.String),
        new Column("config_key", DataType.String));

    /**
     * Charts users starred, one row per user and chart. The key is a hash of user source,
     * user name and chart id, so starring twice keeps one row. A star stays when its chart
     * is deleted or no longer shared with the user: the user's list then says why it
     * cannot be opened, and the user removes the star.
     */
    public static final List<Column> FAVOURITE_COLUMNS = List.of(
        new Column("favourite_id", DataType.String, true),
        new Column("user_source", DataType.String),
        new Column("user_name", DataType.String),
        new Column("chart_id", DataType.String),
        new Column("created_at", DataType.Int8));

    /**
     * How often each chart was opened, one row per chart, day and viewer: {@code view_id} a hash of
     * the three, so an open counted twice adds to one row; {@code view_day} the UTC epoch day,
     * {@code view_week} the week it is in (Monday to Sunday, UTC, {@link ChartUsage#weekOf});
     * {@code viewer} a keyed code of the user's identity provider and username ({@link ChartViews#viewerOf}),
     * never who, and every anonymous session the one viewer {@link ChartViews#ANONYMOUS}; {@code opens}
     * the opens counted; {@code last_at} the latest of them (epoch milliseconds). One row with no chart
     * marks when the table started counting ({@link ChartOpens#COUNTING_SINCE}). Rows older than
     * {@link ChartUsage#KEEP_DAYS} days are pruned once a day after an open is counted.
     */
    public static final List<Column> VIEW_COLUMNS = List.of(
        new Column("view_id", DataType.String, true),
        new Column("chart_id", DataType.String),
        new Column("view_day", DataType.Int8),
        new Column("view_week", DataType.Int8),
        new Column("viewer", DataType.String),
        new Column("opens", DataType.Int8),
        new Column("last_at", DataType.Int8));

    private StoreSchema() {
    }

    /**
     * Name of the owner table for a (validated) prefix. The module's tables are named in lower case,
     * as the installer creates them on every database but those that store unquoted names in upper
     * case ({@link #cased}), so its unquoted SQL finds them also where table names compare with case
     * (MySQL and MariaDB on Linux). Where they do not, the name is the same table as before: tables
     * made from a prefix with capitals keep their charts.
     */
    public static String ownerTable(String prefix) {
        return named(prefix, "owner");
    }

    /** Name of the chart table for a (validated) prefix, in lower case as {@link #ownerTable}. */
    public static String chartTable(String prefix) {
        return named(prefix, "chart");
    }

    /** Name of the favourite table for a (validated) prefix, in lower case as {@link #ownerTable}. */
    public static String favouriteTable(String prefix) {
        return named(prefix, "favourite");
    }

    /** Name of the table of chart opens for a (validated) prefix, in lower case as {@link #ownerTable}. */
    public static String viewTable(String prefix) {
        return named(prefix, "chart_view");
    }

    /** Name of the index of the opens table by chart and day, for a (validated) prefix. */
    public static String viewIndex(String prefix) {
        return named(prefix, "view_day");
    }

    /** Name of the index of the opens table by day, which the daily prune finds its rows by. */
    public static String dayIndex(String prefix) {
        return named(prefix, "view_days");
    }

    /**
     * Name of the index of the chart table by when a chart was deleted, which the recently deleted list
     * reads by ({@link ChartStore#deleted}).
     */
    public static String deletedIndex(String prefix) {
        return named(prefix, "chart_del");
    }

    /**
     * Name of the unique index on the key column of one of the module's tables of a (validated) prefix,
     * made where the database gave the table no primary key ({@link TableIndexes#ensureKey}).
     */
    public static String keyIndex(String prefix, String table) {
        String t = table.substring(TablePrefix.require(prefix).length()).toLowerCase(Locale.ROOT);
        return named(prefix, switch (t) {
            case "chart" -> "chart_key";
            case "owner" -> "owner_key";
            case "favourite" -> "fav_key";
            case "chart_view" -> "view_key";
            default -> throw new IllegalArgumentException("No key index for " + table);
        });
    }

    /** The key column of a table's columns (its primary key). */
    public static String keyColumn(List<Column> columns) {
        return columns.stream().filter(Column::primaryKey).map(Column::name).findFirst().orElseThrow();
    }

    /**
     * The longest a table or index name may be: an Oracle before 12.2 refuses longer ones in bytes, and
     * every name here, with the longest prefix ({@link TablePrefix#MAX_LENGTH}), fits.
     */
    public static final int MAX_NAME_BYTES = 30;

    /** Every table and index name of a (validated) prefix. */
    public static java.util.List<String> names(String prefix) {
        return java.util.List.of(ownerTable(prefix), chartTable(prefix), favouriteTable(prefix), viewTable(prefix),
            viewIndex(prefix), dayIndex(prefix), deletedIndex(prefix), keyIndex(prefix, chartTable(prefix)),
            keyIndex(prefix, ownerTable(prefix)), keyIndex(prefix, favouriteTable(prefix)),
            keyIndex(prefix, viewTable(prefix)));
    }

    private static String named(String prefix, String table) {
        return (TablePrefix.require(prefix) + table).toLowerCase(Locale.ROOT);
    }

    /** A name in the case the database stores unquoted identifiers in. */
    public static String cased(String name, boolean upperCase) {
        return upperCase ? name.toUpperCase(Locale.ROOT) : name.toLowerCase(Locale.ROOT);
    }
}
