package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.datasource.DatabaseVendor;
import com.inductiveautomation.ignition.common.db.schema.ColumnProperty;
import com.inductiveautomation.ignition.gateway.datasource.config.DbTranslatorResource;
import com.inductiveautomation.ignition.gateway.db.DBTranslator;
import com.inductiveautomation.ignition.gateway.db.DefaultDBTranslator;
import com.inductiveautomation.ignition.gateway.db.schema.DBTableSchema;

import com.mustrysolutions.powerchartultra.gateway.config.SchemaSetup;

/**
 * The tables as a release before tags made them, then this release's check of them, through the gateway's
 * own installer ({@link SchemaSetup#install}: {@code DBTableSchema} with the platform's translators, as built
 * for a vendor), on SQLite (the SQLITE translator) and H2 (the GENERIC one).
 */
class SchemaUpgradeTest {

    private static final AtomicInteger DB = new AtomicInteger();
    private static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));

    /** The chart table's columns as v1.3.0 made them: every one before {@code tags} and {@code deleted_by_key}. */
    private static final List<StoreSchema.Column> RELEASED_CHART_COLUMNS = StoreSchema.CHART_COLUMNS.stream()
        .filter(c -> !c.name().equals("tags") && !c.name().equals("deleted_by_key")).toList();

    private static DBTranslator translator(DatabaseVendor vendor) {
        return new DefaultDBTranslator(DbTranslatorResource.Companion.createForVendor(vendor));
    }

    @Test
    void theWidthsAreThoseOfTheTableInItsOwnSchemaNotOfASchemaThePatternMatches() throws Exception {
        // (Schema AREA_A as a pattern matches AREAaA too, which sorts after it and keeps tags narrower.)
        TestDb db = TestDb.h2("widths" + DB.incrementAndGet());
        try (Connection c = db.open(); var st = c.createStatement()) {
            st.execute("CREATE SCHEMA AREA_A");
            st.execute("CREATE SCHEMA \"AREAaA\"");
            st.execute("CREATE TABLE AREA_A.PCU_CHART (CHART_ID VARCHAR(40), TAGS VARCHAR(4000))");
            st.execute("CREATE TABLE \"AREAaA\".PCU_CHART (CHART_ID VARCHAR(40), TAGS VARCHAR(255))");
            c.setSchema("AREA_A");
            assertEquals(new ChartStore.Width(4000, false), ChartStore.widths(c, "PCU_CHART").get("tags"));
            c.setSchema("AREAaA");
            assertEquals(new ChartStore.Width(255, false), ChartStore.widths(c, "PCU_CHART").get("tags"));
        }
    }

    @Test
    void dbTableSchemasOwnUpdateAddsBothNewColumnsInOneStatementWhichSqliteRefuses() throws Exception {
        TestDb db = TestDb.sqlite("upgrade" + DB.incrementAndGet());
        DBTranslator sqlite = translator(DatabaseVendor.SQLITE);
        try (Connection c = db.open()) {
            SchemaSetup.install(c, sqlite, "pcu_chart", RELEASED_CHART_COLUMNS, false);
            DBTableSchema schema = new DBTableSchema("pcu_chart", sqlite);
            for (StoreSchema.Column col : StoreSchema.CHART_COLUMNS) {
                if (col.primaryKey()) {
                    schema.addRequiredColumn(col.name(), col.type(),
                        EnumSet.of(ColumnProperty.PrimaryKey, ColumnProperty.NotNull));
                } else {
                    schema.addRequiredColumn(col.name(), col.type());
                }
            }
            // (Why SchemaSetup adds a column a statement: DBTableSchema's own update fails here, 8.3.6.)
            Exception refused = assertThrows(Exception.class, () -> schema.verifyAndUpdate(c));
            assertTrue(refused.getMessage().contains("ADD COLUMN \"deleted_by_key\" TEXT, ADD COLUMN \"tags\" TEXT"),
                refused.getMessage());
            assertFalse(columns(c, "pcu_chart").contains("tags"));
        }
    }

    @Test
    void aSqliteChartTableFromBeforeTagsGetsItsColumnsAndKeysAndKeepsItsCharts() throws Exception {
        TestDb db = TestDb.sqlite("upgrade" + DB.incrementAndGet());
        released(db, translator(DatabaseVendor.SQLITE));
        ChartStore store = store(db);
        ChartService s = service(store);
        store.ensureSchema();
        try (Connection c = db.open()) {
            assertTrue(columns(c, "pcu_chart").containsAll(List.of("tags", "deleted_by_key")));
            // (SQLite's translator makes no primary key: each table's key gets a unique index instead.)
            for (String table : List.of("pcu_chart", "pcu_owner", "pcu_favourite", "pcu_chart_view")) {
                assertFalse(TableIndexes.hasPrimaryKey(c, table), table);
                assertTrue(TableIndexes.has(c, table, StoreSchema.keyIndex("pcu_", table)), table);
            }
            assertTrue(plan(c, "SELECT 1 FROM pcu_chart_view WHERE view_id = 'x'").contains("pcu_view_key"));
            assertTrue(plan(c, "SELECT 1 FROM pcu_chart WHERE chart_id = 'x'").contains("pcu_chart_key"));
            // (A key stored twice is refused.)
            insertMarker(c);
            assertThrows(SQLException.class, () -> insertMarker(c));
        }
        ChartRecord old = s.open(ALICE, "old1").chart();
        assertEquals(ReadStatus.OK, s.open(ALICE, "old1").status());
        assertEquals(List.of("Energy"), old.tags(), "its folder as its one tag");
        ChartRecord made = Charts.create(s, ALICE, "Tagged", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord tagged = Charts.update(s, ALICE, made.id(),
            new ChartService.Patch(null, longest(), null, null, null));
        assertEquals(longest(), tagged.tags());
        Charts.delete(s, ALICE, made.id());
    }

    @Test
    void anH2ChartTableFromBeforeTagsThroughTheGenericTranslatorGetsItsColumnsAndRefusesWhatItsColumnsCannotHold()
            throws Exception {
        TestDb db = TestDb.h2Generic("upgrade" + DB.incrementAndGet());
        released(db, translator(DatabaseVendor.GENERIC));
        ChartStore store = store(db);
        ChartService s = service(store);
        store.ensureSchema();
        try (Connection c = db.open()) {
            assertTrue(columns(c, "PCU_CHART").containsAll(List.of("tags", "deleted_by_key")));
            // (The GENERIC translator makes primary keys: no key index besides.)
            for (String table : List.of("PCU_CHART", "PCU_OWNER", "PCU_FAVOURITE", "PCU_CHART_VIEW")) {
                assertTrue(TableIndexes.hasPrimaryKey(c, table), table);
                assertFalse(TableIndexes.has(c, table, StoreSchema.keyIndex("pcu_", table.toLowerCase(Locale.ROOT))),
                    table);
            }
        }
        assertEquals(List.of("Energy"), s.open(ALICE, "old1").chart().tags());
        ChartRecord made = Charts.create(s, ALICE, "Tagged", "", Visibility.EVERYONE, List.of(), "{}");
        // (Its text columns are VARCHAR(255) there: ten tags of 40 characters take 431. Refused with why, before
        // the statement, and the chart stays as it was.)
        ChartException tooLong = assertThrows(ChartException.class,
            () -> Charts.update(s, ALICE, made.id(), new ChartService.Patch(null, longest(), null, null, null)));
        assertEquals(ChartException.Code.INVALID, tooLong.code());
        assertTrue(tooLong.getMessage().contains("at most 255 characters in the column tags"), tooLong.getMessage());
        assertEquals(List.of(), s.open(ALICE, made.id()).chart().tags());
        ChartException state = assertThrows(ChartException.class, () -> Charts.create(s, ALICE, "Big", "",
            Visibility.EVERYONE, List.of(), "{\"note\":\"" + "x".repeat(300) + "\"}"));
        assertTrue(state.getMessage().contains("column chart_state"), state.getMessage());
    }

    /** Ten tags of the longest a tag may be. */
    private static List<String> longest() {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < ChartTags.MAX_TAGS; i++) {
            out.add((i + "-").repeat(ChartTags.MAX_TAG).substring(0, ChartTags.MAX_TAG));
        }
        return out;
    }

    @Test
    void aStarStoredTwiceBeforeTheKeyIndexIsKeptOnceSoTheIndexIsMade() throws Exception {
        // (A SQLite favourites table from before has no key: two sessions starring at one moment stored the star
        // twice. The index could never be made over it, and the user counted as two stars.)
        TestDb db = TestDb.sqlite("upgrade" + DB.incrementAndGet());
        released(db, translator(DatabaseVendor.SQLITE));
        try (Connection c = db.open()) {
            star(c, "fav1", "alice", 2000);
            star(c, "fav1", "alice", 2001);
            star(c, "fav1", "alice", 2001);
            star(c, "fav2", "bob", 3000);
        }
        store(db).ensureSchema();
        try (Connection c = db.open()) {
            assertTrue(TableIndexes.has(c, "pcu_favourite", "pcu_fav_key"));
            assertEquals(List.of("fav1 alice old1 2000", "fav2 bob old1 3000"), stars(c));
            assertThrows(SQLException.class, () -> star(c, "fav2", "bob", 4000));
        }
    }

    private static void star(Connection c, String id, String user, long at) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("INSERT INTO pcu_favourite (favourite_id, user_source, "
                + "user_name, chart_id, created_at) VALUES (?, 'default', ?, 'old1', ?)")) {
            ps.setString(1, id);
            ps.setString(2, user);
            ps.setLong(3, at);
            ps.executeUpdate();
        }
    }

    private static List<String> stars(Connection c) throws SQLException {
        List<String> out = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT favourite_id, user_name, chart_id, created_at FROM "
                + "pcu_favourite ORDER BY favourite_id, created_at"); ResultSet rs = ps.executeQuery()) {
            while (rs.next()) {
                out.add(rs.getString(1) + " " + rs.getString(2) + " " + rs.getString(3) + " " + rs.getLong(4));
            }
        }
        return out;
    }

    @Test
    void onSqliteAnotherPrefixsTableWhoseNameTheUnderscoreMatchesNeverLendsItsColumns() throws Exception {
        twoPrefixes(TestDb.sqlite("upgrade" + DB.incrementAndGet()), translator(DatabaseVendor.SQLITE));
    }

    @Test
    void onH2AnotherPrefixsTableWhoseNameTheUnderscoreMatchesNeverLendsItsColumns() throws Exception {
        twoPrefixes(TestDb.h2Generic("upgrade" + DB.incrementAndGet()), translator(DatabaseVendor.GENERIC));
    }

    /**
     * Two configurations on the tables v1.3.0 made, prefixes {@code pcu_} and {@code pcu1}: {@code pcu1} upgraded
     * first, then {@code pcu_}, whose {@code _} matches the {@code 1} as a metadata pattern. Each table gets its
     * own columns and keeps its own chart.
     */
    private static void twoPrefixes(TestDb db, DBTranslator t) throws Exception {
        released(db, t, "pcu_");
        released(db, t, "pcu1");
        ChartStore first = Charts.store("pcu1", db, db);
        first.ensureSchema();
        try (Connection c = db.open()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            assertTrue(columns(c, StoreSchema.cased("pcu1chart", upper)).contains("tags"));
            assertFalse(columns(c, StoreSchema.cased("pcu_chart", upper)).contains("tags"), "not upgraded yet");
        }
        ChartStore second = store(db);
        second.ensureSchema();
        try (Connection c = db.open()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            assertTrue(columns(c, StoreSchema.cased("pcu_chart", upper)).containsAll(List.of("tags", "deleted_by_key")));
        }
        assertEquals(List.of("Energy"), service(second).open(ALICE, "old1").chart().tags());
        assertEquals(List.of("Energy"), service(first).open(ALICE, "old1").chart().tags());
    }

    /** The tables as v1.3.0 made them through {@code t}, with one chart it saved (in the folder Energy). */
    private static void released(TestDb db, DBTranslator t) throws Exception {
        released(db, t, "pcu_");
    }

    /** The tables of {@code prefix} as v1.3.0 made them through {@code t}, with one chart it saved (folder Energy). */
    private static void released(TestDb db, DBTranslator t, String prefix) throws Exception {
        try (Connection c = db.open()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            SchemaSetup.install(c, t, StoreSchema.chartTable(prefix), RELEASED_CHART_COLUMNS, upper);
            SchemaSetup.install(c, t, StoreSchema.ownerTable(prefix), StoreSchema.OWNER_COLUMNS, upper);
            SchemaSetup.install(c, t, StoreSchema.favouriteTable(prefix), StoreSchema.FAVOURITE_COLUMNS, upper);
            try (PreparedStatement ps = c.prepareStatement("INSERT INTO " + StoreSchema.chartTable(prefix)
                    + " (chart_id, owner_source, owner_user, "
                    + "owner_name, title, folder, visibility, share_roles, chart_state, created_at, updated_at, "
                    + "updated_by, revision, deleted_at) VALUES ('old1', 'default', 'alice', 'Alice', 'Old', 'Energy', "
                    + "'everyone', '[]', '{}', 1000, 1000, 'alice', 1, 0)")) {
                ps.executeUpdate();
            }
        }
    }

    private static ChartStore store(TestDb db) {
        return Charts.store("pcu_", db, db);
    }

    private static ChartService service(ChartStore store) {
        AtomicLong clock = new AtomicLong(1_796_119_200_000L);
        AtomicInteger ids = new AtomicInteger();
        store.clock(clock::get);
        return new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(), List.of()),
            clock::incrementAndGet, () -> "chart" + ids.incrementAndGet());
    }

    /** The columns of exactly {@code table}, by name (no pattern), in lower case. */
    private static Set<String> columns(Connection c, String table) throws SQLException {
        Set<String> out = new HashSet<>();
        try (ResultSet rs = c.getMetaData().getColumns(null, null, "%", null)) {
            while (rs.next()) {
                if (table.equals(rs.getString("TABLE_NAME"))) {
                    out.add(rs.getString("COLUMN_NAME").toLowerCase(Locale.ROOT));
                }
            }
        }
        return out;
    }

    private static String plan(Connection c, String sql) throws SQLException {
        StringBuilder out = new StringBuilder();
        try (PreparedStatement ps = c.prepareStatement("EXPLAIN QUERY PLAN " + sql); ResultSet rs = ps.executeQuery()) {
            while (rs.next()) {
                out.append(rs.getString("detail")).append('\n');
            }
        }
        return out.toString();
    }

    private static void insertMarker(Connection c) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("INSERT INTO pcu_chart_view (view_id, chart_id, view_day, "
                + "view_week, viewer, opens, last_at) VALUES ('dup', NULL, 1, 1, NULL, 0, 1)")) {
            ps.executeUpdate();
        }
    }
}
