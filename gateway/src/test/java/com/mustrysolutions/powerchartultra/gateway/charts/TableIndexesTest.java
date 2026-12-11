package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

/**
 * The index check on databases that find a table by their own comparison of names, without a live server:
 * a driver answering as SQL Server's does for a table made in other letters before (it says it tells names
 * apart by case, whatever the database's collation does).
 */
class TableIndexesTest {

    /** A connection whose driver names {@code product} and lists one index of the table {@code listedTable}. */
    static Connection stub(String product, String listedTable, String listedIndex, List<String> calls) {
        // (A result set of its own for every read, as a driver's.)
        java.util.function.Supplier<ResultSet> rows = () -> (ResultSet) Proxy.newProxyInstance(TableIndexesTest.class.getClassLoader(),
            new Class<?>[] {ResultSet.class}, new java.lang.reflect.InvocationHandler() {
                private int row;

                @Override
                public Object invoke(Object proxy, java.lang.reflect.Method m, Object[] args) {
                    return switch (m.getName()) {
                        case "next" -> ++row == 1;
                        case "getString" -> "TABLE_NAME".equals(args[0]) ? listedTable : listedIndex;
                        default -> null;
                    };
                }
            });
        DatabaseMetaData meta = (DatabaseMetaData) Proxy.newProxyInstance(TableIndexesTest.class.getClassLoader(),
            new Class<?>[] {DatabaseMetaData.class}, (p, m, a) -> switch (m.getName()) {
                case "getDatabaseProductName" -> product;
                case "getIndexInfo" -> rows.get();
                case "storesMixedCaseIdentifiers", "supportsMixedCaseIdentifiers" -> true;
                case "storesUpperCaseIdentifiers", "storesLowerCaseIdentifiers" -> false;
                default -> null;
            });
        return (Connection) Proxy.newProxyInstance(TableIndexesTest.class.getClassLoader(),
            new Class<?>[] {Connection.class}, (p, m, a) -> {
                calls.add(m.getName());
                return switch (m.getName()) {
                    case "getMetaData" -> meta;
                    case "createStatement" -> throw new java.sql.SQLException("no statement expected");
                    default -> null;
                };
            });
    }

    @Test
    void anIndexOfATableInOtherLettersIsFoundWhereTheDatabaseFindsTheTable() throws Exception {
        for (String product : List.of("Microsoft SQL Server", "MySQL", "MariaDB")) {
            List<String> calls = new ArrayList<>();
            Connection c = stub(product, "PCU_Chart_View", "PCU_VIEW_DAY", calls);
            assertTrue(TableIndexes.has(c, "pcu_chart_view", "pcu_view_day"), product);
            // (Found: no CREATE INDEX again on every check.)
            TableIndexes.ensure(c, "pcu_chart_view", "pcu_view_day", "view_day");
            assertFalse(calls.contains("createStatement"), product);
        }
    }

    @Test
    void elsewhereATableInOtherLettersIsAnotherTable() throws Exception {
        List<String> calls = new ArrayList<>();
        Connection c = stub("H2", "PCU_Chart_View", "PCU_VIEW_DAY", calls);
        assertFalse(TableIndexes.has(c, "pcu_chart_view", "pcu_view_day"));
        // (Its own table in its own letters is found as before.)
        assertTrue(TableIndexes.has(stub("H2", "pcu_chart_view", "PCU_VIEW_DAY", calls), "pcu_chart_view", "pcu_view_day"));
        assertEquals(false, TableIndexes.resolvesNames(c));
    }

    @Test
    void aTableTheDatabaseListsInOtherLettersIsItsOwnOnSqlServerWhateverItsDriverSays() throws Exception {
        // (SQL Server's driver says it stores and tells apart mixed case: the collation chose the names it lists.)
        List<String> calls = new ArrayList<>();
        java.sql.DatabaseMetaData server = stub("Microsoft SQL Server", "x", "y", calls).getMetaData();
        assertTrue(TableClaims.sameName(server, "pcu_chart", "PCU_Chart"));
        assertFalse(TableClaims.sameName(server, "pcu_chart", "pcu_owner"));
        // (A database that tells names apart by case: only exactly.)
        assertFalse(TableClaims.sameName(stub("MySQL", "x", "y", calls).getMetaData(), "pcu_chart", "PCU_Chart"));
        assertFalse(TableClaims.sameName(stub("H2", "x", "y", calls).getMetaData(), "pcu_chart", "PCU_Chart"));
        assertTrue(TableClaims.sameName(stub("H2", "x", "y", calls).getMetaData(), "pcu_chart", "pcu_chart"));
    }
}
