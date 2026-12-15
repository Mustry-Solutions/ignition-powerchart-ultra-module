package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.function.Function;

import com.inductiveautomation.ignition.gateway.config.actions.ResourceActionSet;
import org.junit.jupiter.api.Test;

/**
 * The checked actions against the SDK the tests run on: 8.3.0 (the build's default) has no
 * validating actions, so the platform's own are wrapped; a newer SDK (-PignitionSdk=8.3.6 in CI)
 * has them, and they are found by name. 2027 (ops/ignition-2027.env) has them too, with another
 * refusal type.
 */
class ConfigurationActionsTest {

    @Test
    void everyActionThatStoresAConfigurationIsChecked() {
        boolean platformValidates;
        try {
            ResourceActionSet.Builder.class.getMethod("withValidatingCreate", Function.class);
            platformValidates = true;
        } catch (NoSuchMethodException e) {
            platformValidates = false;
        }
        assertEquals(platformValidates, ConfigurationActions.validationFailure().isPresent());
        if (platformValidates) {
            Object refusal = ConfigurationActions.validationFailure().orElseThrow().apply("no");
            // (8.3 answers a refusal with ResourceAction.ValidationFailure; 2027 no longer has it.)
            boolean eightThree = hasClass("actions.ResourceAction$ValidationFailure");
            assertEquals(eightThree ? "ValidationFailure" : "ValidationErrors", refusal.getClass().getSimpleName());
            assertTrue(refusal.toString().contains("no"));
        }

        ResourceActionSet.Builder builder = ResourceActionSet.newBuilder();
        ConfigurationActions.add(builder);
        ResourceActionSet actions = builder.build();

        String expected = platformValidates ? "Validating" : "Checked";
        assertTrue(actions.create().orElseThrow().getClass().getSimpleName().startsWith(expected));
        assertTrue(actions.modify().orElseThrow().getClass().getSimpleName().startsWith(expected));
        assertTrue(actions.copy().orElseThrow().getClass().getSimpleName().startsWith(expected));
        assertTrue(actions.rename().orElseThrow().getClass().getSimpleName().startsWith(expected));
    }

    /** Whether the SDK has {@code com.inductiveautomation.ignition.gateway.config.<name>}. */
    private static boolean hasClass(String name) {
        try {
            Class.forName("com.inductiveautomation.ignition.gateway.config." + name);
            return true;
        } catch (ClassNotFoundException e) {
            return false;
        }
    }
}
