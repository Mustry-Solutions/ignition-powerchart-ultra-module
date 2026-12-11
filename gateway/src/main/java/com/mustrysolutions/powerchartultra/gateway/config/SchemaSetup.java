package com.mustrysolutions.powerchartultra.gateway.config;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.SQLException;
import java.util.EnumSet;
import java.util.List;

import com.inductiveautomation.ignition.common.db.schema.Column;
import com.inductiveautomation.ignition.common.db.schema.ColumnProperty;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.datasource.SRConnection;
import com.inductiveautomation.ignition.gateway.db.DBTranslator;
import com.inductiveautomation.ignition.gateway.db.schema.ColumnList;
import com.inductiveautomation.ignition.gateway.db.schema.DBTableSchema;
import com.inductiveautomation.ignition.gateway.db.schema.TableState;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartStore;
import com.mustrysolutions.powerchartultra.gateway.charts.StoreSchema;

/**
 * Creates the tables, or adds missing columns, through Ignition's {@link DBTableSchema},
 * which picks the column types of the connection's database. Column names are passed in
 * the case the database stores unquoted names in (upper case on Oracle), so the module's
 * unquoted SQL finds them everywhere.
 *
 * <p>{@code DBTableSchema} looks a PostgreSQL table up under the schema pattern {@code ""}, which
 * the PostgreSQL JDBC driver read as any schema up to 42.7.2 (Ignition 8.3.6) and reads as none in
 * 42.7.14 (Ignition 2027.2.0-beta3; measured): there every table looks missing, is created again,
 * and that fails. So a PostgreSQL connection is given with metadata that reads {@code ""} as the
 * connection's own schema (where an unqualified {@code CREATE TABLE} puts the table), so a table of
 * that name in another schema is not taken for ours; as any schema only where the connection names
 * none. Any other database's connection is given as it is.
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
        DBTableSchema schema = new DBTableSchema(StoreSchema.cased(table, upperCase), translator);
        for (StoreSchema.Column col : columns) {
            String name = StoreSchema.cased(col.name(), upperCase);
            if (col.primaryKey()) {
                schema.addRequiredColumn(name, col.type(), EnumSet.of(ColumnProperty.PrimaryKey, ColumnProperty.NotNull));
            } else {
                schema.addRequiredColumn(name, col.type());
            }
        }
        Connection own = c instanceof SRConnection sr ? forTables(sr) : c;
        TableState state = schema.refreshTableState(own);
        if (!state.getTableExists()) {
            schema.createTable(own);
            log.infof("Created table %s.", table);
            return;
        }
        for (Column missing : List.copyOf(state.getMissingColumns())) {
            ColumnList one = new ColumnList();
            one.add(missing);
            schema.addColumnsToTable(own, one);
            log.infof("Added the column %s to the table %s.", missing.getName(), table);
        }
    }

    /**
     * The connection DBTableSchema is given: on PostgreSQL {@code c} with the schema pattern
     * {@code ""} read as its own schema (see {@link #inSchema}), any other connection as it is.
     */
    static SRConnection forTables(SRConnection c) throws SQLException {
        DatabaseMetaData meta = c.getMetaData();
        if (!"PostgreSQL".equalsIgnoreCase(meta.getDatabaseProductName())) {
            return c;
        }
        return inSchema(c, pattern(c.getSchema(), meta.getSearchStringEscape()));
    }

    /** {@code schema} as a pattern that matches only it; null (any schema) for none. */
    static String pattern(String schema, String escape) {
        if (schema == null) {
            return null;
        }
        if (escape == null || escape.isEmpty()) {
            return schema;
        }
        StringBuilder b = new StringBuilder(schema.length() + 4);
        for (char ch : schema.toCharArray()) {
            if (ch == '%' || ch == '_' || escape.indexOf(ch) >= 0) {
                b.append(escape);
            }
            b.append(ch);
        }
        return b.toString();
    }

    /** {@code c}, its metadata reading the schema pattern {@code ""} as {@code schema} (null: any). */
    static SRConnection inSchema(SRConnection c, String schema) {
        return (SRConnection) Proxy.newProxyInstance(SchemaSetup.class.getClassLoader(), new Class<?>[] {SRConnection.class},
            (proxy, m, args) -> {
                Object r = call(c, m, args);
                return "getMetaData".equals(m.getName()) && r != null ? inSchema((DatabaseMetaData) r, schema) : r;
            });
    }

    /** {@code meta}, its tables and columns under the schema pattern {@code ""} those of {@code schema} (null: any). */
    static DatabaseMetaData inSchema(DatabaseMetaData meta, String schema) {
        return (DatabaseMetaData) Proxy.newProxyInstance(SchemaSetup.class.getClassLoader(), new Class<?>[] {DatabaseMetaData.class},
            (proxy, m, args) -> {
                if (("getTables".equals(m.getName()) || "getColumns".equals(m.getName()))
                        && args != null && args.length > 1 && "".equals(args[1])) {
                    args = args.clone();
                    args[1] = schema;
                }
                return call(meta, m, args);
            });
    }

    private static Object call(Object target, Method m, Object[] args) throws Throwable {
        try {
            return m.invoke(target, args);
        } catch (InvocationTargetException e) {
            throw e.getCause();
        }
    }
}
