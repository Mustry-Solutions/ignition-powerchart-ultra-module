package com.mustrysolutions.powerchartultra.gateway.alarms;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class AlarmOverlayTest {

    @Test
    void anAlarmActiveBeforeTheRangeAndStillActiveIsShown() {
        assertTrue(AlarmOverlay.overlaps(100, 0, 500, 600));
        assertTrue(AlarmOverlay.overlaps(100, 550, 500, 600));
    }

    @Test
    void alarmsOutsideTheRangeAreNot() {
        assertFalse(AlarmOverlay.overlaps(100, 400, 500, 600));
        assertFalse(AlarmOverlay.overlaps(700, 0, 500, 600));
        assertFalse(AlarmOverlay.overlaps(0, 0, 500, 600));
    }
}
