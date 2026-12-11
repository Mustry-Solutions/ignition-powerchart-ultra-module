package com.mustrysolutions.powerchartultra.gateway.config;

import java.sql.Connection;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

import com.inductiveautomation.ignition.common.db.schema.Column;
import com.inductiveautomation.ignition.common.db.schema.ColumnProperty;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.datasource.SRConnection;
import com.inductiveautomation.ignition.gateway.db.DBTranslator;
import com.inductiveautomation.ignition.gateway.db.schema.ColumnList;
import com.inductiveautomation.ignition.gateway.db.schema.DBTableSchema;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartStore;
import com.mustrysolutions.powerchartultra.gateway.charts.StoreSchema;
import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;

/**
 * Creates the tables, or adds missing columns, through Ignition's {@link DBTableSchema}, which picks the column
 * types of the connection's database. Column names are passed in the case the database stores unquoted names in
 * (upper case on Oracle), so the module's unquoted SQL finds them everywhere.
 *
 * <p>Whether the table is there and which columns it has is read by the module ({@link TableClaims#columnsOf}),
 * never by {@code DBTableSchema.refreshTableState}: that passes the table name to the metadata as a pattern, its
 * {@code _} a wildcard, and takes every row, so the check of {@code pcu_chart} found the columns of
 * {@code pcu1chart} (another configuration's prefix) and added none; and on PostgreSQL it asks under the schema
 * pattern {@code ""}, which the JDBC driver of Ignition 2027 reads as no schema at all. {@code columnsOf} escapes
 * the name and the schema, compares every row's catalog, schema and table exactly and looks where an unqualified
 * {@code CREATE TABLE} makes the table ({@link TableClaims#columnsOf}): only in the connection's own schema where
 * it names one (also one that holds no table yet), else in its own catalog, never outside a catalog it names
 * (MySQL's database, so an empty one of its own is not taken for another's with the table), and in the whole
 * database only where the connection names neither (SQLite); a listed row only of its own catalog and schema.
 *
 * <p>Missing columns are added one {@code ALTER TABLE} each: {@code DBTableSchema}'s own update puts every
 * missing column in one statement ({@code ADD COLUMN a ..., ADD COLUMN b ...}, 8.3.6), which SQLite refuses
 * and the GENERIC translator's H2 too, so an upgrade adding two would fail there.
 */
public final class SchemaSetup implements ChartStore.SchemaInstaller {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Schema");

    @Override
    public void ensure(Connection c, String table, List<StoreSchema.Column> columns, boolean upperCase)
            throws Exception {
        install(c, ((SRConnection) c).getParentDatasource().getTranslator(), table, columns, upperCase);
    }

    /**
     * The table created through {@code translator}, or its missing columns added one statement each, through
     * {@link DBTableSchema} as on a gateway (the tests give it the platform's own translators).
     */
    public static void install(Connection c, DBTranslator translator, String table, List<StoreSchema.Column> columns,
            boolean upperCase) throws Exception {
        String name = StoreSchema.cased(table, upperCase);
        DBTableSchema schema = new DBTableSchema(name, translator);
        List<Column> wanted = new ArrayList<>();
        for (StoreSchema.Column col : columns) {
            String cased = StoreSchema.cased(col.name(), upperCase);
            Column column = col.primaryKey()
                ? new Column(cased, col.type(), EnumSet.of(ColumnProperty.PrimaryKey, ColumnProperty.NotNull))
                : new Column(cased, col.type());
            schema.addRequiredColumn(column);
            wanted.add(column);
        }
        Optional<Set<String>> present = TableClaims.columnsOf(c, name);
        if (present.isEmpty()) {
            schema.createTable(c);
            log.infof("Created table %s.", table);
            return;
        }
        for (Column missing : wanted) {
            if (!present.get().contains(missing.getName().toLowerCase(Locale.ROOT))) {
                ColumnList one = new ColumnList();
                one.add(missing);
                schema.addColumnsToTable(c, one);
                log.infof("Added the column %s to the table %s.", missing.getName(), table);
            }
        }
    }
}
