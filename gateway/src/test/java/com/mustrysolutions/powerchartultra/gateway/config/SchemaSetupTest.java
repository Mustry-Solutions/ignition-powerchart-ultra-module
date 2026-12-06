package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.lang.reflect.Proxy;
import java.sql.DatabaseMetaData;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

/**
 * The metadata DBTableSchema is given: it looks a PostgreSQL table and its columns up under the
 * schema pattern {@code ""}, which the PostgreSQL JDBC driver of Ignition 2027 reads as no schema;
 * the driver is asked for any schema (null) instead, and everything else is passed on as it is.
 */
class SchemaSetupTest {

    @Test
    void theEmptySchemaPatternAsksForAnySchema() throws SQLException {
        List<String> asked = new ArrayList<>();
        DatabaseMetaData driver = (DatabaseMetaData) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {DatabaseMetaData.class}, (proxy, m, args) -> {
                if ("getDatabaseProductName".equals(m.getName())) {
                    return "PostgreSQL";
                }
                asked.add(m.getName() + " schema=" + args[1] + " table=" + args[2]);
                return null;
            });
        DatabaseMetaData any = SchemaSetup.anySchema(driver);

        any.getTables(null, "", "pcu_chart", null);
        any.getColumns(null, "", "pcu_chart", "%");
        any.getTables("db", "public", "pcu_chart", new String[] {"TABLE"});
        any.getColumns(null, null, "pcu_owner", "%");

        assertEquals(List.of(
            "getTables schema=null table=pcu_chart",
            "getColumns schema=null table=pcu_chart",
            "getTables schema=public table=pcu_chart",
            "getColumns schema=null table=pcu_owner"), asked);
        assertEquals("PostgreSQL", any.getDatabaseProductName());
    }
}
