package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.Connection;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/** Whether a chart table's owner table is there is told by its exact name only. */
class TableClaimsTest {

    private static final AtomicInteger DB = new AtomicInteger();

    static Stream<TestDb> databases() throws Exception {
        return Stream.of(TestDb.h2("claims" + DB.incrementAndGet()), TestDb.sqlite("claims" + DB.incrementAndGet()));
    }

    private static String cased(Connection c, String table) throws Exception {
        return StoreSchema.cased(table, c.getMetaData().storesUpperCaseIdentifiers());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aTableWhoseNameTheUnderscoreWouldMatchIsNotTheOwnerTable(TestDb db) throws Exception {
        // (In a metadata pattern "_" matches any one character: pcuxowner would pass for pcu_owner.)
        db.exec("CREATE TABLE pcuxowner (owner_slot BIGINT)");
        try (Connection c = db.open()) {
            assertFalse(TableClaims.exists(c, cased(c, "pcu_owner")));
            assertTrue(TableClaims.exists(c, cased(c, "pcuxowner")));
            // (Nor is an owner table made for a configuration that has none: a fresh install stays quiet.)
            assertEquals(Optional.empty(), TableClaims.upgradedClaim(c, db, "pcu_", "Plant", "k",
                TableClaims.Names.EXACT, false));
            assertFalse(TableClaims.exists(c, cased(c, "pcu_owner")));
        }
        db.exec("CREATE TABLE pcu_owner (owner_slot BIGINT NOT NULL PRIMARY KEY, config_name VARCHAR(255), "
            + "claimed_at BIGINT)");
        try (Connection c = db.open()) {
            assertTrue(TableClaims.exists(c, cased(c, "pcu_owner")));
        }
    }

    @Test
    void anOwnerTableInAnotherSchemaIsNotThisConnectionsOwn() throws Exception {
        TestDb db = TestDb.h2("claims" + DB.incrementAndGet());
        db.exec("CREATE SCHEMA other");
        db.exec("CREATE TABLE other.pcu_owner (owner_slot BIGINT)");
        db.exec("CREATE TABLE lab_chart (chart_id VARCHAR(64))");
        try (Connection c = db.open()) {
            assertFalse(TableClaims.exists(c, "PCU_OWNER"));
        }
        db.exec("CREATE TABLE pcu_owner (owner_slot BIGINT)");
        try (Connection c = db.open()) {
            assertTrue(TableClaims.exists(c, "PCU_OWNER"));
        }
    }

    @Test
    void aNameIsEscapedForTheDriversPatterns() {
        assertEquals("pcu\\_owner", TableClaims.escaped("pcu_owner", "\\"));
        assertEquals("a\\%b\\\\c", TableClaims.escaped("a%b\\c", "\\"));
        assertEquals("pcu_owner", TableClaims.escaped("pcu_owner", ""));
    }

    @Test
    void aConfigurationsStandingIsWhatItsOwnerRowHolds() {
        String key = "1d7f3c52-0b1e-4a8e-9b61-2f4c5d6e7a80";
        assertEquals(TableClaims.Standing.NOT_ITS, TableClaims.standing(Optional.empty(), "plant", key));
        assertEquals(TableClaims.Standing.KEYED,
            TableClaims.standing(Optional.of(new TableClaims.Claim("Site", "id", key)), "plant", key));
        // (Another key, whatever name it records, and any key for a configuration without one.)
        assertEquals(TableClaims.Standing.NOT_ITS,
            TableClaims.standing(Optional.of(new TableClaims.Claim("plant", "id", "other")), "plant", key));
        assertEquals(TableClaims.Standing.NOT_ITS,
            TableClaims.standing(Optional.of(new TableClaims.Claim("plant", "id", key)), "plant", null));
        // From before keys: its exact name, its name in other letters, another name.
        assertEquals(TableClaims.Standing.NAMED,
            TableClaims.standing(Optional.of(new TableClaims.Claim("plant", "id")), "plant", key));
        assertEquals(TableClaims.Standing.NAMED_OTHERWISE,
            TableClaims.standing(Optional.of(new TableClaims.Claim("Plant", "id")), "plant", key));
        assertEquals(TableClaims.Standing.NOT_ITS,
            TableClaims.standing(Optional.of(new TableClaims.Claim("Lab", null)), "plant", key));
    }
}
