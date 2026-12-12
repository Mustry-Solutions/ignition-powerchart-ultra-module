package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * A table prefix with capitals: the tables are named in SQL in the case they are created in, so
 * they are found on a database that compares table names with case (MySQL and MariaDB on Linux),
 * and an install whose tables were made from such a prefix before keeps them.
 */
class TableNameCaseTest {

    static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    static final AtomicInteger DB = new AtomicInteger();

    static Stream<TestDb> databases() throws Exception {
        return Stream.of(TestDb.h2CaseSensitive("case" + DB.incrementAndGet()), TestDb.h2("case" + DB.incrementAndGet()),
            TestDb.sqlite("case" + DB.incrementAndGet()));
    }

    static ChartService service(TestDb db, String prefix) {
        AtomicLong clock = new AtomicLong(1000);
        AtomicInteger ids = new AtomicInteger();
        return new ChartService(Charts.store(prefix, db, db, "Line 1", TableClaims.Owners.NONE),
            new ChartPermissions("Administrator", List.of(), List.of(), List.of()), clock::incrementAndGet,
            () -> "c" + ids.incrementAndGet());
    }

    @Test
    void theTableNamesAreInLowerCase() {
        assertEquals("line1_chart", StoreSchema.chartTable("Line1_"));
        assertEquals("line1_owner", StoreSchema.ownerTable("Line1_"));
        assertEquals("line1_favourite", StoreSchema.favouriteTable("Line1_"));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aPrefixWithCapitalsSavesListsAndStars(TestDb db) throws Exception {
        ChartService s = service(db, "Line1_");
        ChartRecord r = Charts.create(s, ALICE, "Flow", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, ALICE, r.id(), true);
        assertEquals(List.of(r.id()), Charts.list(s, ALICE).stream().map(ChartRecord::id).toList());
        assertEquals(List.of(r.id()), Charts.favourites(s, ALICE).stream().map(ChartService.Favourite::chartId).toList());
        try (Connection c = db.open()) {
            assertEquals("Line 1", TableClaims.claimOf(c, "Line1_").orElseThrow().config());
            // (Each table is there once, under the name it was made with.)
            for (String t : List.of("line1_chart", "line1_owner", "line1_favourite")) {
                assertTrue(TableClaims.exists(c, StoreSchema.cased(t, c.getMetaData().storesUpperCaseIdentifiers())), t);
            }
        }
    }

    /**
     * A table and its index made from a prefix with capitals on a database that keeps the case of names and
     * compares them without it (SQLite) are seen as there; on one that tells them apart (H2 keeping case, as
     * MySQL on Linux) a table of other letters is another table.
     */
    @ParameterizedTest
    @MethodSource("databases")
    void aTableOfOtherLettersIsTheSameWhereTheDatabaseComparesNamesWithoutCase(TestDb db) throws Exception {
        try (Connection c = db.open(); var st = c.createStatement()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            st.execute("CREATE TABLE Line2_chart_view (view_id VARCHAR(64) PRIMARY KEY, view_day BIGINT)");
            st.execute("CREATE INDEX Line2_view_day ON Line2_chart_view (view_day)");
            boolean same = db.isSqlite() || upper;
            String table = StoreSchema.cased("line2_chart_view", upper);
            assertEquals(same, TableClaims.exists(c, table), "the table");
            assertEquals(same, TableIndexes.has(c, table, StoreSchema.cased("line2_view_day", upper)), "its index");
        }
    }

    /**
     * Tables made from a prefix with capitals before the names were lower case: the installer made
     * them in the case the database stores unquoted names in (as now), and the module's SQL named
     * them as typed, which these databases fold to that case. The charts stay.
     */
    @ParameterizedTest
    @MethodSource("databases")
    void tablesMadeBeforeFromSuchAPrefixAreKept(TestDb db) throws Exception {
        try (Connection c = db.open()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            db.ensure(c, "Line1_chart", StoreSchema.CHART_COLUMNS, upper);
            db.ensure(c, "Line1_owner", StoreSchema.OWNER_COLUMNS, upper);
            try (PreparedStatement ps = c.prepareStatement("INSERT INTO " + StoreSchema.cased("Line1_chart", upper)
                    + " (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, share_roles, "
                    + "chart_state, created_at, updated_at, updated_by, revision, deleted_at) "
                    + "VALUES ('old', 'default', 'alice', 'alice', 'Kept', '', 'everyone', '[]', '{}', 1, 1, 'alice', 1, NULL)")) {
                ps.executeUpdate();
            }
        }
        ChartService s = service(db, "Line1_");
        assertEquals(List.of("old"), Charts.list(s, ALICE).stream().map(ChartRecord::id).toList());
        try (Connection c = db.open()) {
            assertEquals(Optional.of("Line 1"), TableClaims.claimOf(c, "Line1_").map(TableClaims.Claim::config));
        }
    }
}
