package com.mustrysolutions.powerchartultra.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;


import com.inductiveautomation.ignition.common.util.LoggerEx;
import org.junit.jupiter.api.Test;

/** A failure's own text stays in the gateway log; the browser gets a plain message with a reference to it. */
class ErrorsTest {

    @Test
    void anExceptionsOwnTextIsLoggedUnderAReferenceTheMessageGives() {
        LoggerEx log = LoggerEx.newBuilder().build("test.Errors");
        String message = Errors.logged(log, "Could not save the chart", new java.sql.SQLException(
            "Connection to db01.plant.local:5432 refused, table pcu_chart"));
        assertTrue(message.startsWith("Could not save the chart. The gateway log has the details (reference "), message);
        assertFalse(message.contains("db01"), message);
        String ref = message.substring(message.indexOf("reference ") + 10, message.length() - 2);
        assertEquals(8, ref.length(), ref);
    }

    @Test
    void aMessageOfItsKindWhenItHasNone() {
        assertEquals("NullPointerException", Errors.messageOf(new NullPointerException()));
        assertEquals("x", Errors.messageOf(new IllegalStateException("x")));
        assertEquals("busy", Errors.error("busy", "Try again.").get("error").getAsString());
    }
}
