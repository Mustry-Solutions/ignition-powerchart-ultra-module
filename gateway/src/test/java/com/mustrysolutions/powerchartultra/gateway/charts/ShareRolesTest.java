package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.Test;

/** The roles to share with come from the user source behind the session's identity provider. */
class ShareRolesTest {

    private static final Map<String, Collection<String>> SOURCES = Map.of(
        "default", List.of("Operator", "Engineer", "Administrator", "Engineer", ""),
        "plant-users", List.of("Shift Lead"));

    private static final ShareRoles.Sources SOURCE = name -> Optional.ofNullable(SOURCES.get(name));

    private static ShareRoles.Providers providers(Map<String, String> configs) {
        return name -> Optional.ofNullable(configs.get(name));
    }

    @Test
    void anIdentityProviderNamedAsItsUserSourceListsItsRoles() {
        ShareRoles.Result r = ShareRoles.of(ChartUser.of("default", "alice", List.of()), SOURCE, providers(Map.of()));
        assertEquals(List.of("Administrator", "Engineer", "Operator"), r.roles());
        assertNull(r.problem());
    }

    @Test
    void anInternalIdentityProviderNamedOtherwiseIsFollowedToItsUserSource() {
        ShareRoles.Result r = ShareRoles.of(ChartUser.of("plant", "alice", List.of()), SOURCE,
            providers(Map.of("plant", "{\"profile\":{\"type\":\"internal\"},\"settings\":{\"authMethods\":[],"
                + "\"userSource\":\"plant-users\"}}")));
        assertEquals(List.of("Shift Lead"), r.roles());
        assertNull(r.problem());
    }

    @Test
    void anIdentityProviderWithoutAUserSourceSaysSoInsteadOfAnEmptyList() {
        ShareRoles.Result r = ShareRoles.of(ChartUser.of("okta", "alice", List.of()), SOURCE,
            providers(Map.of("okta", "{\"type\":\"oidc\",\"config\":{\"clientId\":\"x\"}}")));
        assertEquals(List.of(), r.roles());
        assertTrue(r.problem().contains("Identity provider 'okta'"), r.problem());
        ShareRoles.Result gone = ShareRoles.of(ChartUser.of("plant", "alice", List.of()), SOURCE,
            providers(Map.of("plant", "{\"config\":{\"userSource\":\"removed\"}}")));
        assertTrue(gone.problem().contains("'removed'"), gone.problem());
        ShareRoles.Result failed = ShareRoles.of(ChartUser.of("x", "alice", List.of()), name -> {
            throw new IllegalStateException("user source down");
        }, providers(Map.of()));
        // (The user source's own text stays in the gateway log.)
        assertEquals("The roles to share with could not be listed: type them.", failed.problem());
    }

    @Test
    void anAnonymousSessionHasNoRolesAndNoProblem() {
        ShareRoles.Result r = ShareRoles.of(ChartUser.ANONYMOUS, SOURCE, providers(Map.of()));
        assertEquals(List.of(), r.roles());
        assertNull(r.problem());
    }
}
