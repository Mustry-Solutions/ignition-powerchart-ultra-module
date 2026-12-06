package com.mustrysolutions.powerchartultra.gateway.config;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.util.EnumSet;
import java.util.List;

import com.inductiveautomation.ignition.common.db.schema.ColumnProperty;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.datasource.SRConnection;
import com.inductiveautomation.ignition.gateway.db.DBTranslator;
import com.inductiveautomation.ignition.gateway.db.schema.DBTableSchema;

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
 * and that fails. So it is given a connection whose metadata reads {@code ""} as any schema, as
 * on 8.3.
 */
public final class SchemaSetup implements ChartStore.SchemaInstaller {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Schema");

    @Override
    public void ensure(Connection c, String table, List<StoreSchema.Column> columns, boolean upperCase)
            throws Exception {
        DBTranslator translator = ((SRConnection) c).getParentDatasource().getTranslator();
        DBTableSchema schema = new DBTableSchema(StoreSchema.cased(table, upperCase), translator);
        for (StoreSchema.Column col : columns) {
            String name = StoreSchema.cased(col.name(), upperCase);
            if (col.primaryKey()) {
                schema.addRequiredColumn(name, col.type(), EnumSet.of(ColumnProperty.PrimaryKey, ColumnProperty.NotNull));
            } else {
                schema.addRequiredColumn(name, col.type());
            }
        }
        SRConnection any = anySchema((SRConnection) c);
        boolean existed = schema.refreshTableState(any).getTableExists();
        schema.verifyAndUpdate(any);
        if (!existed) {
            log.infof("Created table %s.", table);
        }
    }

    /** {@code c}, its metadata reading the schema pattern {@code ""} as any schema. */
    static SRConnection anySchema(SRConnection c) {
        return (SRConnection) Proxy.newProxyInstance(SchemaSetup.class.getClassLoader(), new Class<?>[] {SRConnection.class},
            (proxy, m, args) -> {
                Object r = call(c, m, args);
                return "getMetaData".equals(m.getName()) && r != null ? anySchema((DatabaseMetaData) r) : r;
            });
    }

    /** {@code meta}, its tables and columns under the schema pattern {@code ""} those of any schema. */
    static DatabaseMetaData anySchema(DatabaseMetaData meta) {
        return (DatabaseMetaData) Proxy.newProxyInstance(SchemaSetup.class.getClassLoader(), new Class<?>[] {DatabaseMetaData.class},
            (proxy, m, args) -> {
                if (("getTables".equals(m.getName()) || "getColumns".equals(m.getName()))
                        && args != null && args.length > 1 && "".equals(args[1])) {
                    args = args.clone();
                    args[1] = null;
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
