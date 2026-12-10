package com.mustrysolutions.powerchartultra.gateway.charts;

import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import com.inductiveautomation.ignition.common.sqltags.model.types.DataType;

/**
 * A real in-memory database for the store tests, with a schema installer that does what
 * DBTableSchema does on a gateway: create the table, or add the columns it lacks.
 */
public final class TestDb implements ChartStore.ConnectionSource, ChartStore.SchemaInstaller {

    private final String url;
    private final Connection keepAlive;
    private final boolean sqlite;
    /** Text compares without case, as SQL Server's and MySQL's default collations do. */
    private final boolean noCase;
    /** Tables the installer refuses to create, as a database account without the right would. */
    private final Set<String> refused = new HashSet<>();

    private TestDb(String url, boolean sqlite, boolean noCase) throws SQLException {
        this.url = url;
        this.sqlite = sqlite;
        this.noCase = noCase;
        this.keepAlive = DriverManager.getConnection(url);
    }

    public static TestDb h2(String name) throws SQLException {
        return new TestDb("jdbc:h2:mem:" + name + ";DB_CLOSE_DELAY=-1", false, false);
    }

    public static TestDb sqlite(String name) throws SQLException {
        return new TestDb("jdbc:sqlite:file:" + name + "?mode=memory&cache=shared", true, false);
    }

    /** H2 comparing text without case (its IGNORECASE mode). */
    static TestDb h2NoCase(String name) throws SQLException {
        return new TestDb("jdbc:h2:mem:" + name + ";DB_CLOSE_DELAY=-1;IGNORECASE=TRUE", false, true);
    }

    /**
     * H2 keeping unquoted names as they are written and comparing them with case, as MySQL and
     * MariaDB do on Linux (a table {@code line1_chart} is not {@code Line1_chart} there).
     */
    static TestDb h2CaseSensitive(String name) throws SQLException {
        return new TestDb("jdbc:h2:mem:" + name + ";DB_CLOSE_DELAY=-1;DATABASE_TO_UPPER=FALSE", false, false);
    }

    /** SQLite with every text column in the NOCASE collation. */
    static TestDb sqliteNoCase(String name) throws SQLException {
        return new TestDb("jdbc:sqlite:file:" + name + "?mode=memory&cache=shared", true, true);
    }

    /** Whether this is SQLite. */
    boolean isSqlite() {
        return sqlite;
    }

    /** From now on the installer fails to create (or extend) this table. */
    void refuse(String table) {
        refused.add(table.toLowerCase(Locale.ROOT));
    }

    /** The installer creates the table again. */
    void allow(String table) {
        refused.remove(table.toLowerCase(Locale.ROOT));
    }

    @Override
    public Connection open() throws SQLException {
        return DriverManager.getConnection(url);
    }

    public void exec(String sql) throws SQLException {
        try (Statement st = keepAlive.createStatement()) {
            st.execute(sql);
        }
    }

    private String type(DataType t) {
        if (t == DataType.Text) {
            return sqlite ? "TEXT" : "CLOB";
        }
        if (t == DataType.Int8) {
            return "BIGINT";
        }
        return sqlite && noCase ? "VARCHAR(255) COLLATE NOCASE" : "VARCHAR(255)";
    }

    @Override
    public void ensure(Connection c, String table, List<StoreSchema.Column> columns, boolean upperCase)
            throws Exception {
        if (refused.contains(table.toLowerCase(Locale.ROOT))) {
            throw new SQLException("permission denied for schema public (CREATE TABLE " + table + ")");
        }
        String name = StoreSchema.cased(table, upperCase);
        Set<String> existing = new HashSet<>();
        DatabaseMetaData meta = c.getMetaData();
        try (ResultSet rs = meta.getColumns(null, null, name, null)) {
            while (rs.next()) {
                existing.add(rs.getString("COLUMN_NAME").toLowerCase(Locale.ROOT));
            }
        }
        try (Statement st = c.createStatement()) {
            if (existing.isEmpty()) {
                StringBuilder ddl = new StringBuilder("CREATE TABLE " + name + " (");
                for (int i = 0; i < columns.size(); i++) {
                    StoreSchema.Column col = columns.get(i);
                    ddl.append(i == 0 ? "" : ", ").append(col.name()).append(' ').append(type(col.type()));
                    if (col.primaryKey()) {
                        ddl.append(" NOT NULL PRIMARY KEY");
                    }
                }
                st.execute(ddl.append(')').toString());
            } else {
                for (StoreSchema.Column col : columns) {
                    if (!existing.contains(col.name())) {
                        st.execute("ALTER TABLE " + name + " ADD COLUMN " + col.name() + " " + type(col.type()));
                    }
                }
            }
        }
    }
}
