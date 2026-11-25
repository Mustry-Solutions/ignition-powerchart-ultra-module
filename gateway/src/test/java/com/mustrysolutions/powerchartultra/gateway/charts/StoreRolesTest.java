package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;

import org.junit.jupiter.api.Test;

class StoreRolesTest {

    @Test
    void rolesRoundTripAsJson() {
        List<String> roles = List.of("Engineer", "Shift \"A\"", "a,b");
        assertEquals(roles, ChartStore.parseRoles(ChartStore.rolesJson(roles)));
    }

    @Test
    void damagedRolesShareWithNobody() {
        assertEquals(List.of(), ChartStore.parseRoles("{not json"));
        assertEquals(List.of(), ChartStore.parseRoles(null));
        assertEquals(List.of(), ChartStore.parseRoles("\"Engineer\""));
    }
}
