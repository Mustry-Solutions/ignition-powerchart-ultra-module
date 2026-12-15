package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonNull;
import com.inductiveautomation.ignition.common.gson.JsonPrimitive;
import org.junit.jupiter.api.Test;

/** A request read under one configuration sends nothing once the component selects another. */
class ConfigSelectionTest {

    @Test
    void aSwitchToAnotherConfigurationEndsWhatTheOldSelectionRead() {
        ConfigSelection s = new ConfigSelection();
        assertFalse(s.isCurrent(s.current()), "nothing selected yet");
        assertFalse(s.select("broad"), "the first selection is no switch");
        ConfigSelection.Selection arrived = s.current();
        assertTrue(s.isCurrent(arrived));
        // (The same name again, a binding that fired without a change: still current.)
        assertFalse(s.select("broad"));
        assertTrue(s.isCurrent(arrived));
        assertTrue(s.select("restricted"));
        assertFalse(s.isCurrent(arrived), "a read that started under 'broad' goes out no more");
        assertEquals("restricted", s.current().name());
        // (And back: a new selection, not the old one again.)
        assertTrue(s.select("broad"));
        assertFalse(s.isCurrent(arrived));
        assertEquals(3, s.current().generation());
    }

    @Test
    void aPropValueNamesAConfigurationOnlyAsText() {
        assertEquals("default", ConfigSelection.nameOf(null));
        assertEquals("default", ConfigSelection.nameOf(JsonNull.INSTANCE));
        assertEquals("default", ConfigSelection.nameOf(new JsonPrimitive("  ")));
        assertEquals("Lab", ConfigSelection.nameOf(new JsonPrimitive(" Lab ")));
        assertTrue(ConfigSelection.notText(ConfigSelection.nameOf(new JsonArray())));
        assertFalse(ConfigSelection.notText(ConfigSelection.nameOf(new JsonPrimitive("Lab"))));
    }

    @Test
    void aRequestOfAnEarlierSelectionIsRefusedWhenChecked() {
        ConfigSelection s = new ConfigSelection();
        s.select("broad");
        ConfigSelection.Selection arrived = s.current();
        s.check(arrived);
        s.select("restricted");
        org.junit.jupiter.api.Assertions.assertThrows(ConfigSelection.Changed.class, () -> s.check(arrived));
        s.check(s.current());
    }
}
