package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Statement;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.datasource.DatabaseVendor;
import com.inductiveautomation.ignition.gateway.datasource.config.DbTranslatorResource;
import com.inductiveautomation.ignition.gateway.db.DBTranslator;
import com.inductiveautomation.ignition.gateway.db.DefaultDBTranslator;

import com.mustrysolutions.powerchartultra.gateway.charts.StoreSchema;
import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;
import com.mustrysolutions.powerchartultra.gateway.charts.TestDb;

/**
 * What the installer reads before it creates a table or adds its columns ({@link TableClaims#columnsOf}): exactly
 * the table asked for, in the connection's own schema, whatever else the metadata pattern matches.
 */
class SchemaSetupTest {

    private static final AtomicInteger DB = new AtomicInteger();
    private static final DBTranslator GENERIC =
        new DefaultDBTranslator(DbTranslatorResource.Companion.createForVendor(DatabaseVendor.GENERIC));

    @Test
    void aTableWhoseNameTheUnderscoreMatchesIsNotTheTable() throws Exception {
        TestDb db = TestDb.h2("setup" + DB.incrementAndGet());
        try (Connection c = db.open(); Statement st = c.createStatement()) {
            st.execute("CREATE TABLE PCU1CHART (CHART_ID VARCHAR(40), TAGS VARCHAR(255))");
            // (A driver that escapes nothing: the pattern PCU_CHART lists PCU1CHART, which is compared away.)
            Connection unescaped = withoutEscape(c);
            assertEquals(Optional.empty(), TableClaims.columnsOf(unescaped, "PCU_CHART"));
            assertEquals(Optional.of(Set.of("chart_id", "tags")), TableClaims.columnsOf(unescaped, "PCU1CHART"));
            SchemaSetup.install(unescaped, GENERIC, "pcu_chart", StoreSchema.CHART_COLUMNS, true);
            assertTrue(TableClaims.columnsOf(c, "PCU_CHART").orElseThrow().contains("tags"));
            assertEquals(Set.of("chart_id", "tags"), TableClaims.columnsOf(c, "PCU1CHART").orElseThrow());
        }
    }

    @Test
    void aTableOfThatNameInAnotherSchemaIsNotTheTable() throws Exception {
        // (Not archive.pcu_chart: an unqualified CREATE TABLE puts pcu_chart in the connection's own schema.)
        TestDb db = TestDb.h2("setup" + DB.incrementAndGet());
        try (Connection c = db.open(); Statement st = c.createStatement()) {
            st.execute("CREATE SCHEMA ARCHIVE");
            st.execute("CREATE TABLE ARCHIVE.PCU_CHART (CHART_ID VARCHAR(40))");
            assertEquals(Optional.empty(), TableClaims.columnsOf(c, "PCU_CHART"));
            SchemaSetup.install(c, GENERIC, "pcu_chart", StoreSchema.CHART_COLUMNS, true);
            Set<String> made = TableClaims.columnsOf(c, "PCU_CHART").orElseThrow();
            assertTrue(made.containsAll(Set.of("chart_id", "tags", "deleted_by_key")), made.toString());
        }
    }

    @Test
    void aDatabaseOfItsOwnHoldingNoTableIsNotWidenedToTheServer() throws Exception {
        // (MySQL and MariaDB name the connection's database as its catalog: an empty one of its own is where the
        // tables go, never another database's pcu_chart, here the schema OTHERDB under another catalog.)
        TestDb db = TestDb.h2("setup" + DB.incrementAndGet());
        try (Connection c = db.open(); Statement st = c.createStatement()) {
            st.execute("CREATE SCHEMA OTHERDB");
            st.execute("CREATE TABLE OTHERDB.PCU_CHART (CHART_ID VARCHAR(40))");
            Connection own = inCatalog(c, "NEWDB");
            assertEquals(Optional.empty(), TableClaims.columnsOf(own, "PCU_CHART"));
            SchemaSetup.install(own, GENERIC, "pcu_chart", StoreSchema.CHART_COLUMNS, true);
            Set<String> made = TableClaims.columnsOf(c, "PCU_CHART").orElseThrow();
            assertTrue(made.containsAll(Set.of("chart_id", "tags", "deleted_by_key")), made.toString());
            try (var rs = st.executeQuery("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS "
                    + "WHERE TABLE_SCHEMA = 'OTHERDB' AND TABLE_NAME = 'PCU_CHART'")) {
                rs.next();
                assertEquals(1, rs.getInt(1));
            }
        }
    }

    @Test
    void anEmptySchemaOfItsOwnIsNotWidenedToOneItsPatternMatches() throws Exception {
        // (SQL Server: the connection's schema area_a holds no table yet; areaxa, which the unescaped pattern
        // area_a matches, holds pcu_chart. Only the connection's own schema is looked in, each row's schema
        // compared with it.)
        TestDb db = TestDb.h2("setup" + DB.incrementAndGet());
        try (Connection c = db.open(); Statement st = c.createStatement()) {
            st.execute("CREATE SCHEMA AREA_A");
            st.execute("CREATE SCHEMA AREAXA");
            st.execute("CREATE TABLE AREAXA.PCU_CHART (CHART_ID VARCHAR(40))");
            c.setSchema("AREA_A");
            Connection unescaped = withoutEscape(c);
            assertEquals(Optional.empty(), TableClaims.columnsOf(unescaped, "PCU_CHART"));
            SchemaSetup.install(unescaped, GENERIC, "pcu_chart", StoreSchema.CHART_COLUMNS, true);
            Set<String> made = TableClaims.columnsOf(c, "PCU_CHART").orElseThrow();
            assertTrue(made.containsAll(Set.of("chart_id", "tags", "deleted_by_key")), made.toString());
            c.setSchema("AREAXA");
            assertEquals(Set.of("chart_id"), TableClaims.columnsOf(c, "PCU_CHART").orElseThrow());
        }
    }

    /**
     * {@code c} as a MySQL connection sees itself: its own database the catalog {@code catalog}, which lists no
     * table, and no schema, while the server's other databases list theirs.
     */
    private static Connection inCatalog(Connection c, String catalog) throws Exception {
        DatabaseMetaData meta = c.getMetaData();
        return (Connection) Proxy.newProxyInstance(SchemaSetupTest.class.getClassLoader(),
            new Class<?>[] {Connection.class}, (proxy, m, args) -> switch (m.getName()) {
                case "getCatalog" -> catalog;
                case "getSchema" -> null;
                case "getMetaData" -> meta;
                default -> call(c, m, args);
            });
    }

    /** {@code c}, its metadata saying it has no search string escape, so a name's {@code _} stays a wildcard. */
    private static Connection withoutEscape(Connection c) throws Exception {
        DatabaseMetaData meta = c.getMetaData();
        DatabaseMetaData plain = (DatabaseMetaData) Proxy.newProxyInstance(SchemaSetupTest.class.getClassLoader(),
            new Class<?>[] {DatabaseMetaData.class}, (proxy, m, args) -> "getSearchStringEscape".equals(m.getName())
                ? "" : call(meta, m, args));
        return (Connection) Proxy.newProxyInstance(SchemaSetupTest.class.getClassLoader(),
            new Class<?>[] {Connection.class}, (proxy, m, args) -> "getMetaData".equals(m.getName())
                ? plain : call(c, m, args));
    }

    private static Object call(Object target, Method m, Object[] args) throws Throwable {
        try {
            return m.invoke(target, args);
        } catch (InvocationTargetException e) {
            throw e.getCause();
        }
    }
}
