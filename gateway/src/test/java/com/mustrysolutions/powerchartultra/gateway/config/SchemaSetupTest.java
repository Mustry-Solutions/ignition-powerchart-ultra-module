package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertSame;

import java.lang.reflect.Proxy;
import java.sql.DatabaseMetaData;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.gateway.datasource.SRConnection;

/**
 * The metadata DBTableSchema is given: it looks a PostgreSQL table and its columns up under the
 * schema pattern {@code ""}, which the PostgreSQL JDBC driver of Ignition 2027 reads as no schema;
 * the driver is asked for the connection's own schema instead (any schema, null, where it names
 * none), and everything else is passed on as it is. Any other database's connection is given
 * unchanged.
 */
class SchemaSetupTest {

    @Test
    void theEmptySchemaPatternAsksForTheGivenSchema() throws SQLException {
        List<String> asked = new ArrayList<>();
        DatabaseMetaData driver = (DatabaseMetaData) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {DatabaseMetaData.class}, (proxy, m, args) -> {
                if ("getDatabaseProductName".equals(m.getName())) {
                    return "PostgreSQL";
                }
                asked.add(m.getName() + " schema=" + args[1] + " table=" + args[2]);
                return null;
            });
        DatabaseMetaData own = SchemaSetup.inSchema(driver, "charts");

        own.getTables(null, "", "pcu_chart", null);
        own.getColumns(null, "", "pcu_chart", "%");
        own.getTables("db", "public", "pcu_chart", new String[] {"TABLE"});
        own.getColumns(null, null, "pcu_owner", "%");
        SchemaSetup.inSchema(driver, null).getTables(null, "", "pcu_note", null);

        assertEquals(List.of(
            "getTables schema=charts table=pcu_chart",
            "getColumns schema=charts table=pcu_chart",
            "getTables schema=public table=pcu_chart",
            "getColumns schema=null table=pcu_owner",
            "getTables schema=null table=pcu_note"), asked);
        assertEquals("PostgreSQL", own.getDatabaseProductName());
    }

    @Test
    void theOwnSchemaIsMatchedLiterally() {
        // (So pcu_chart in a schema "aXb" is not taken for one in "a_b".)
        assertEquals("a\\_b", SchemaSetup.pattern("a_b", "\\"));
        assertEquals("100\\%", SchemaSetup.pattern("100%", "\\"));
        assertEquals("a\\\\b", SchemaSetup.pattern("a\\b", "\\"));
        assertEquals("public", SchemaSetup.pattern("public", "\\"));
        assertEquals("a_b", SchemaSetup.pattern("a_b", ""));
        assertEquals(null, SchemaSetup.pattern(null, "\\"));
    }

    @Test
    void onlyAPostgreSqlConnectionIsWrapped() throws SQLException {
        assertNotSame(connection("PostgreSQL"), SchemaSetup.forTables(connection("PostgreSQL")));
        for (String product : List.of("Microsoft SQL Server", "Oracle", "MySQL", "MariaDB", "H2", "SQLite")) {
            SRConnection c = connection(product);
            assertSame(c, SchemaSetup.forTables(c), product);
        }
    }

    @Test
    void aPostgreSqlConnectionLooksTablesUpInItsOwnSchema() throws SQLException {
        // (Not archive.pcu_chart: an unqualified CREATE TABLE puts pcu_chart in the connection's schema.)
        List<String> asked = new ArrayList<>();
        SRConnection c = connection("PostgreSQL", "charts", asked);
        SchemaSetup.forTables(c).getMetaData().getTables(null, "", "pcu_chart", null);
        SchemaSetup.forTables(connection("PostgreSQL", null, asked)).getMetaData().getTables(null, "", "pcu_chart", null);
        assertEquals(List.of("getTables schema=charts", "getTables schema=null"), asked);
    }

    private SRConnection connection(String product) {
        return connection(product, "public", new ArrayList<>());
    }

    private SRConnection connection(String product, String schema, List<String> asked) {
        DatabaseMetaData meta = (DatabaseMetaData) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {DatabaseMetaData.class}, (proxy, m, args) -> switch (m.getName()) {
                case "getDatabaseProductName" -> product;
                case "getSearchStringEscape" -> "\\";
                case "getTables" -> {
                    asked.add("getTables schema=" + args[1]);
                    yield null;
                }
                default -> null;
            });
        return (SRConnection) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {SRConnection.class}, (proxy, m, args) -> switch (m.getName()) {
                case "getMetaData" -> meta;
                case "getSchema" -> schema;
                default -> null;
            });
    }
}
