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
        assertTrue(tooLong.getMessage().contains("at most 255 in the column tags"), tooLong.getMessage());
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

    /** The tables as v1.3.0 made them through {@code t}, with one chart it saved (in the folder Energy). */
    private static void released(TestDb db, DBTranslator t) throws Exception {
        try (Connection c = db.open()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            SchemaSetup.install(c, t, "pcu_chart", RELEASED_CHART_COLUMNS, upper);
            SchemaSetup.install(c, t, "pcu_owner", StoreSchema.OWNER_COLUMNS, upper);
            SchemaSetup.install(c, t, "pcu_favourite", StoreSchema.FAVOURITE_COLUMNS, upper);
            try (PreparedStatement ps = c.prepareStatement("INSERT INTO pcu_chart (chart_id, owner_source, owner_user, "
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

    private static Set<String> columns(Connection c, String table) throws SQLException {
        Set<String> out = new HashSet<>();
        try (ResultSet rs = c.getMetaData().getColumns(null, null, table, null)) {
            while (rs.next()) {
                out.add(rs.getString("COLUMN_NAME").toLowerCase(Locale.ROOT));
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
