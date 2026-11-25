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
        new Column("deleted_at", DataType.Int8));

    private StoreSchema() {
    }

    /** Name of the chart table for a (validated) prefix. */
    public static String chartTable(String prefix) {
        return TablePrefix.require(prefix) + "chart";
    }

    /** A name in the case the database stores unquoted identifiers in. */
    public static String cased(String name, boolean upperCase) {
        return upperCase ? name.toUpperCase(Locale.ROOT) : name.toLowerCase(Locale.ROOT);
    }
}
