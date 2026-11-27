package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class ConfigurationsTest {

    @Test
    void tablesInPlaceCountTheCharts() {
        Configurations.TestResult r = Configurations.tablesResult(3, null);
        assertTrue(r.ok());
        assertEquals("Tables are in place. 3 saved charts.", r.message());
        assertEquals("Tables are in place. 1 saved chart.", Configurations.tablesResult(1, null).message());
    }

    @Test
    void aFavouriteTableThatCannotBeCreatedFaultsTheStatusWithTheReason() {
        Configurations.TestResult r = Configurations.tablesResult(2,
            "the table pcu_favourite could not be created: permission denied for schema public");
        assertFalse(r.ok());
        assertEquals(2, r.charts());
        assertEquals("Favourites are unavailable: the table pcu_favourite could not be created: permission denied for "
            + "schema public. Saved charts work (2 saved charts).", r.message());
    }
}
