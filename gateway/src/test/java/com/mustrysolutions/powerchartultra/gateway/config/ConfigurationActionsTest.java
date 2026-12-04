package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.function.Function;

import com.inductiveautomation.ignition.gateway.config.actions.ResourceActionSet;
import org.junit.jupiter.api.Test;

/**
 * The checked actions against the SDK the tests run on: 8.3.0 (the build's default) has no
 * validating actions, so the platform's own are wrapped; a newer SDK (-PignitionSdk=8.3.6 in CI)
 * has them, and they are found by name.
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

        ResourceActionSet.Builder builder = ResourceActionSet.newBuilder();
        ConfigurationActions.add(builder);
        ResourceActionSet actions = builder.build();

        String expected = platformValidates ? "Validating" : "Checked";
        assertTrue(actions.create().orElseThrow().getClass().getSimpleName().startsWith(expected));
        assertTrue(actions.modify().orElseThrow().getClass().getSimpleName().startsWith(expected));
        assertTrue(actions.copy().orElseThrow().getClass().getSimpleName().startsWith(expected));
        assertTrue(actions.rename().orElseThrow().getClass().getSimpleName().startsWith(expected));
    }
}
