package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.gson.JsonNull;
import com.inductiveautomation.ignition.common.gson.JsonPrimitive;

/** The hideTagsWithoutHistory prop as the gateway reads it. */
class ListingChoiceTest {

    @Test
    void onlyTrueOrFalseIsAChoiceAnythingElseFollowsTheConfiguration() {
        assertEquals(Boolean.TRUE, ListingChoice.of(true));
        assertEquals(Boolean.FALSE, ListingChoice.of(new JsonPrimitive(false)));
        assertNull(ListingChoice.of(null));
        assertNull(ListingChoice.of(JsonNull.INSTANCE));
        assertNull(ListingChoice.of(new JsonPrimitive("false")));
        assertNull(ListingChoice.of(new JsonPrimitive(0)));
        assertNull(ListingChoice.of("true"));
        ListingChoice c = new ListingChoice();
        assertNull(c.current());
        c.set(new JsonPrimitive(true));
        assertEquals(Boolean.TRUE, c.current());
        c.set(JsonNull.INSTANCE);
        assertNull(c.current());
    }
}
