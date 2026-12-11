package com.mustrysolutions.powerchartultra.gateway.charts;

import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Locale;

/**
 * The module's indexes ({@link StoreSchema#viewIndex}, {@link StoreSchema#dayIndex},
 * {@link StoreSchema#deletedIndex}, and a key index where a table has no primary key, {@link #ensureKey}): whether a table has one, and one made where it has none, by plain SQL
 * every database takes, each statement given up after {@link #INDEX_TIMEOUT_S} and on PostgreSQL its lock
 * after {@link #INDEX_LOCK_TIMEOUT}. The tables that need them make them ({@link ChartStore},
 * {@link ChartOpens}).
 */
final class TableIndexes {

    /** Longest the index statement may run (s), and how long it may wait for its lock on PostgreSQL. */
    static final int INDEX_TIMEOUT_S = 10;
    static final String INDEX_LOCK_TIMEOUT = "2s";

    private TableIndexes() {
    }

    /**
     * The index {@code index} on {@code columns} of {@code table}, made unless the database lists one of
     * that name for the table already (ignoring case); a failure to make it that leaves one of that name
     * there (made meanwhile) is no failure. Plain SQL every database takes, so the tables stay as
     * {@code DBTableSchema} made them and only this is added.
     */
    static void ensure(Connection c, String table, String index, String columns) throws SQLException {
        ensure(c, table, index, columns, false);
    }

    /**
     * The unique index {@code index} on the key {@code column} of {@code table}, unless the table has a primary
     * key: a translator whose primary key definition is empty (the platform's SQLITE and DB2) makes the table
     * without one, so nothing else keeps two rows of one key apart and every read by the key reads the whole table.
     * A table that holds two rows of one key already is refused it (the caller says so).
     */
    static void ensureKey(Connection c, String table, String index, String column) throws SQLException {
        if (hasPrimaryKey(c, table)) {
            return;
        }
        ensure(c, table, index, column, true);
    }

    /**
     * Whether the database lists a primary key for exactly the table {@code table} in the connection's own schema.
     * The table is a name there, not a pattern (JDBC), so it is passed as it is; each row's table is compared
     * exactly all the same ({@link TableClaims#sameName}), and its schema with the connection's
     * ({@link #ownSchema}), so a driver that matches either as a pattern never lends {@code pcu1chart}'s key
     * to {@code pcu_chart}, nor schema {@code areaza}'s to {@code area_a}. The same holds for {@link #has}.
     */
    static boolean hasPrimaryKey(Connection c, String table) throws SQLException {
        DatabaseMetaData meta = c.getMetaData();
        boolean byDatabase = resolvesNames(c);
        String schema = TableClaims.schemaOf(c);
        try (ResultSet rs = meta.getPrimaryKeys(TableClaims.catalogOf(c), schema, table)) {
            while (rs.next()) {
                String listed = rs.getString("TABLE_NAME");
                if (!ownSchema(schema, rs.getString("TABLE_SCHEM"))) {
                    continue;
                }
                if (byDatabase ? table.equalsIgnoreCase(listed) : TableClaims.sameName(meta, table, listed)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Whether a listed row's schema is the connection's own (either not said: no schemas, as on MySQL and SQLite),
     * ignoring case, as a schema a pattern also matches differs in more than case.
     */
    private static boolean ownSchema(String schema, String listed) {
        return schema == null || listed == null || schema.equalsIgnoreCase(listed);
    }

    private static void ensure(Connection c, String table, String index, String columns, boolean unique)
            throws SQLException {
        if (has(c, table, index)) {
            return;
        }
        boolean postgres = isPostgres(c);
        try (Statement st = c.createStatement()) {
            try {
                st.setQueryTimeout(INDEX_TIMEOUT_S);
            } catch (SQLException e) {
                // (A driver without query timeouts.)
            }
            if (postgres) {
                st.execute("SET lock_timeout = '" + INDEX_LOCK_TIMEOUT + "'");
            }
            try {
                st.execute("CREATE " + (unique ? "UNIQUE " : "") + "INDEX " + index + " ON " + table + " (" + columns
                    + ")");
            } finally {
                if (postgres) {
                    st.execute("RESET lock_timeout");
                }
            }
        } catch (SQLException e) {
            if (!has(c, table, index)) {
                throw e;
            }
        }
    }

    /**
     * Whether the database itself finds the table an index list names, by its own comparison of names: SQL
     * Server, MySQL and MariaDB ({@link #has}).
     */
    static boolean resolvesNames(Connection c) {
        return productHas(c, "sql server") || productHas(c, "mysql") || productHas(c, "mariadb");
    }

    static boolean isPostgres(Connection c) {
        return productHas(c, "postgres");
    }

    static boolean isSqlite(Connection c) {
        return productHas(c, "sqlite");
    }

    private static boolean productHas(Connection c, String name) {
        try {
            return c.getMetaData().getDatabaseProductName().toLowerCase(Locale.ROOT).contains(name);
        } catch (SQLException | RuntimeException e) {
            return false;
        }
    }

    /**
     * Whether the database lists an index {@code index} (ignoring case) of exactly the table {@code table}
     * (as the database compares table names, {@link TableClaims#sameName})
     * in the connection's own catalog and schema (another database or schema on the same server, as
     * MySQL's, may have a table of that name with such an index). On Oracle from its catalog view of the
     * connection's schema ({@link #oracleIndex}), since its driver's index list reads the table's
     * statistics; elsewhere from the driver's index list without them. On SQL Server, MySQL and MariaDB the
     * table name is no pattern there: the database finds the table by it as it compares names itself (its
     * collation, its {@code lower_case_table_names}), so a row it lists in other letters is that very table
     * ({@link #resolvesNames}); SQL Server's driver says it tells names apart by case
     * ({@code supportsMixedCaseIdentifiers()} true) whatever the database's collation does.
     */
    static boolean has(Connection c, String table, String index) throws SQLException {
        if (productHas(c, "oracle")) {
            return oracleIndex(c, table, index);
        }
        DatabaseMetaData meta = c.getMetaData();
        boolean byDatabase = resolvesNames(c);
        String schema = TableClaims.schemaOf(c);
        try (ResultSet rs = meta.getIndexInfo(TableClaims.catalogOf(c), schema, table, false, true)) {
            while (rs.next()) {
                String listed = rs.getString("TABLE_NAME");
                if (!ownSchema(schema, rs.getString("TABLE_SCHEM"))) {
                    continue;
                }
                boolean same = byDatabase ? table.equalsIgnoreCase(listed) : TableClaims.sameName(meta, table, listed);
                if (same && index.equalsIgnoreCase(rs.getString("INDEX_NAME"))) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Whether Oracle's catalog lists the index for the table in the connection's own schema
     * ({@code ALL_INDEXES} by owner, or {@code USER_INDEXES} when the connection names no schema): one
     * small query, given up after {@link #INDEX_TIMEOUT_S}.
     */
    private static boolean oracleIndex(Connection c, String table, String index) throws SQLException {
        String schema = TableClaims.schemaOf(c);
        String sql = schema == null ? "SELECT index_name FROM user_indexes WHERE table_name = ?"
            : "SELECT index_name FROM all_indexes WHERE table_name = ? AND table_owner = ?";
        try (PreparedStatement ps = ChartStore.prepare(c, sql, INDEX_TIMEOUT_S)) {
            ps.setString(1, table);
            if (schema != null) {
                ps.setString(2, schema);
            }
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    if (index.equalsIgnoreCase(rs.getString(1))) {
                        return true;
                    }
                }
            }
        }
        return false;
    }
}
