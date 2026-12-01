package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TreeSet;

/**
 * The Perspective session user a request comes from, as the gateway sees it. Never
 * built from anything the browser sends.
 *
 * @param source the identity provider (user source) of the session, empty when anonymous
 * @param userName the user name, empty when anonymous
 * @param displayName a name to show other users
 * @param roles the user's roles
 * @param authenticated whether the session is signed in
 */
public record ChartUser(String source, String userName, String displayName, Set<String> roles,
        boolean authenticated) {

    public static final ChartUser ANONYMOUS = new ChartUser("", "", "", Set.of(), false);

    public ChartUser {
        source = source == null ? "" : source;
        userName = userName == null ? "" : userName;
        displayName = displayName == null || displayName.isBlank() ? userName : displayName;
        roles = roles == null ? Set.of() : Set.copyOf(roles);
        authenticated = authenticated && !userName.isEmpty();
    }

    public static ChartUser of(String source, String userName, List<String> roles) {
        return new ChartUser(source, userName, userName, roles == null ? Set.of() : new TreeSet<>(roles), true);
    }

    /** Whether the user has the role, ignoring case as Ignition's role checks do. */
    public boolean hasRole(String role) {
        if (role == null || role.isBlank()) {
            return false;
        }
        String wanted = role.trim().toLowerCase(Locale.ROOT);
        return roles.stream().anyMatch(r -> r.toLowerCase(Locale.ROOT).equals(wanted));
    }

    public boolean hasAnyRole(List<String> wanted) {
        return wanted.stream().anyMatch(this::hasRole);
    }

    /**
     * The user now is still the one a request started for ({@code started}): the same identity
     * provider and user name, signed in or not as then; else the request is refused as stale.
     */
    public void requireSame(ChartUser started) throws ChartException {
        if (!source.equals(started.source) || !userName.equals(started.userName)
                || authenticated != started.authenticated) {
            throw new ChartException(ChartException.Code.STALE, "You signed in or out while this request waited. Try again.");
        }
    }

    /**
     * Whether this user owns a chart stored with the given owner. An empty identity provider name is
     * one value, whether the session has it empty or the database gave it back as NULL (Oracle stores
     * an empty text so), as the chart list asks for it ({@code ChartStore.candidates}) and a star is
     * matched ({@code ChartStore.samePrincipal}).
     */
    public boolean owns(String ownerSource, String ownerUser) {
        return authenticated && source.equals(ownerSource == null ? "" : ownerSource) && userName.equals(ownerUser);
    }
}
