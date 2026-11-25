package com.mustrysolutions.powerchartultra.gateway.config;

import java.sql.Connection;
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
        boolean existed = schema.refreshTableState(c).getTableExists();
        schema.verifyAndUpdate(c);
        if (!existed) {
            log.infof("Created table %s.", table);
        }
    }
}
