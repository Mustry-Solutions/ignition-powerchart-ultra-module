package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * The roles a user may pick from when sharing a chart: the roles of the user source behind the
 * session's identity provider. A chart's owner is kept by the identity provider's name
 * ({@link ChartUser#source()}); the roles live in a user source, which is often named as the
 * identity provider but need not be. The user source is found by the identity provider's name
 * first, else from the identity provider's own settings (an internal identity provider names its
 * user source, in its {@code config.json} as {@code settings.userSource}). When neither gives one (an OpenID Connect or SAML provider has none) the answer
 * says so, and the roles are typed by hand. Pure: the lookups are handed in.
 */
public final class ShareRoles {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /** Most roles offered. */
    static final int MAX = 200;

    /** The roles to offer, or why there are none. */
    public record Result(List<String> roles, String problem) {}

    /** The roles of a user source, empty when there is no user source of that name. */
    public interface Sources {
        Optional<Collection<String>> roles(String userSource) throws Exception;
    }

    /** An identity provider's settings ({@code config.json}), empty when there is no such identity provider. */
    public interface Providers {
        Optional<String> config(String identityProvider) throws Exception;
    }

    private ShareRoles() {
    }

    /** Most time a user source is given to list its roles. */
    public static final long LOOKUP_MS = 10_000;

    /**
     * As {@link #of}, run on {@code lookups} and waited for {@code waitMs} at most: a user source
     * that does not answer by then (a database user source whose database hangs) keeps a thread of
     * {@code lookups}, never the caller's, and the answer says the roles are to be typed.
     */
    public static Result within(ChartUser user, Sources sources, Providers providers, Executor lookups, long waitMs) {
        CompletableFuture<Result> lookup;
        try {
            lookup = CompletableFuture.supplyAsync(() -> of(user, sources, providers), lookups);
        } catch (RejectedExecutionException e) {
            return new Result(List.of(), "The gateway is busy listing roles: type the roles to share with.");
        }
        try {
            return lookup.get(Math.max(0, waitMs), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            lookup.cancel(false);
            return new Result(List.of(), "The user source did not list its roles in time: type the roles to share with.");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return new Result(List.of(), "The roles to share with could not be listed: type them.");
        } catch (ExecutionException e) {
            log.debugf("The roles to share with could not be listed: %s", String.valueOf(e.getCause()));
            return new Result(List.of(), "The roles to share with could not be listed: type them.");
        }
    }

    public static Result of(ChartUser user, Sources sources, Providers providers) {
        if (!user.authenticated() || user.source() == null || user.source().isBlank()) {
            return new Result(List.of(), null);
        }
        String idp = user.source();
        try {
            Optional<Collection<String>> same = sources.roles(idp);
            if (same.isPresent()) {
                return new Result(sorted(same.get()), null);
            }
            Optional<String> source = providers.config(idp).flatMap(ShareRoles::userSourceOf);
            if (source.isPresent()) {
                Optional<Collection<String>> roles = sources.roles(source.get());
                if (roles.isPresent()) {
                    return new Result(sorted(roles.get()), null);
                }
                return new Result(List.of(), "The user source '" + source.get() + "' of identity provider '" + idp
                    + "' was not found, so its roles cannot be listed: type the roles to share with.");
            }
            return new Result(List.of(), "Identity provider '" + idp + "' has no user source on this gateway to list "
                + "roles from: type the roles to share with.");
        } catch (Exception e) {
            // (The user source's own text stays in the log.)
            log.debugf("The roles to share with could not be listed: %s", e.toString());
            return new Result(List.of(), "The roles to share with could not be listed: type them.");
        }
    }

    private static JsonObject child(JsonObject o, String key) {
        return o.has(key) && o.get(key).isJsonObject() ? o.getAsJsonObject(key) : null;
    }

    /** The user source an identity provider's settings name ({@code settings.userSource}), if any. */
    static Optional<String> userSourceOf(String configJson) {
        try {
            JsonElement root = JsonParser.parseString(configJson);
            if (!root.isJsonObject()) {
                return Optional.empty();
            }
            JsonObject o = root.getAsJsonObject();
            // (8.3.6 keeps it in settings.userSource; config and the root are looked at too.)
            for (JsonObject at : new JsonObject[] {child(o, "settings"), child(o, "config"), o}) {
                if (at != null && at.has("userSource") && at.get("userSource").isJsonPrimitive()) {
                    String s = at.get("userSource").getAsString().trim();
                    if (!s.isEmpty()) {
                        return Optional.of(s);
                    }
                }
            }
            return Optional.empty();
        } catch (RuntimeException e) {
            return Optional.empty();
        }
    }

    private static List<String> sorted(Collection<String> roles) {
        return roles.stream().filter(n -> n != null && !n.isBlank()).distinct().sorted().limit(MAX).toList();
    }
}
