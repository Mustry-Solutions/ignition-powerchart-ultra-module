package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class TablePrefixTest {

    @ParameterizedTest
    @ValueSource(strings = {"pcu_", "PCU", "a", "trends_2026_", "x1234567890123456789"})
    void acceptsIdentifierPrefixes(String p) {
        assertTrue(TablePrefix.isValid(p));
    }

    @ParameterizedTest
    @ValueSource(strings = {"", " ", "1pcu", "_pcu", "pcu;", "pcu_chart; DROP TABLE users; --", "pcu-", "pcu.",
        "p\"cu", "p'cu", "pcu ", "a12345678901234567890", "pçu", "pcu\n"})
    void refusesAnythingElse(String p) {
        assertFalse(TablePrefix.isValid(p));
        assertThrows(IllegalArgumentException.class, () -> TablePrefix.require(p));
        assertThrows(IllegalArgumentException.class, () -> StoreSchema.chartTable(p));
    }

    @Test
    void nullIsRefused() {
        assertFalse(TablePrefix.isValid(null));
    }

    @Test
    void tableNameIsPrefixPlusChart() {
        assertEquals("pcu_chart", StoreSchema.chartTable("pcu_"));
    }
}
