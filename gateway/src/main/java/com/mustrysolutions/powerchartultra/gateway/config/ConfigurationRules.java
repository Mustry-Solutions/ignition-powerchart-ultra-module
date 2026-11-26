package com.mustrysolutions.powerchartultra.gateway.config;

import java.io.Reader;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;
import java.util.regex.Pattern;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;
import com.inductiveautomation.ignition.gateway.config.actions.ResourceAction;

/**
 * What a configuration must satisfy before it is stored, through the platform's resource API
 * (the gateway page, a script or a REST call): a usable name, a valid table prefix, browse roots
 * and state colours, limits within range, and chart tables no other configuration uses. Stored
 * resources are never refused when read: one with a mistake runs as faulted, with the reason.
 */
public final class ConfigurationRules {

    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}");

    /** The configuration resources as stored now; empty until the module has started. */
    private static volatile Supplier<List<DecodedResource<ChartConfiguration>>> existing = List::of;

    private ConfigurationRules() {
    }

    static void existing(Supplier<List<DecodedResource<ChartConfiguration>>> source) {
        existing = source == null ? List::of : source;
    }

    /** {@link #check(Collection, String, Collection)} against the stored configurations. */
    static Optional<ResourceAction.ValidationFailure> check(Collection<DecodedResource<ChartConfiguration>> toStore,
                                                           String copiedFrom) {
        return check(toStore, copiedFrom, existing.get()).map(ResourceAction.ValidationFailure::new);
    }

    /**
     * The first reason not to store these resources, or empty.
     *
     * @param copiedFrom the configuration a copy is made of, or null
     */
    public static Optional<String> check(Collection<DecodedResource<ChartConfiguration>> toStore, String copiedFrom,
                                         Collection<DecodedResource<ChartConfiguration>> stored) {
        for (DecodedResource<ChartConfiguration> r : toStore) {
            Optional<String> problem = check(r.name(), r.config(), rawConfig(r), copiedFrom, stored);
            if (problem.isPresent()) {
                return problem;
            }
        }
        return Optional.empty();
    }

    /** The first reason not to store this configuration under this name, or empty. */
    public static Optional<String> check(String name, ChartConfiguration config, JsonObject raw, String copiedFrom,
                                         Collection<DecodedResource<ChartConfiguration>> stored) {
        if (name == null || !NAME.matcher(name).matches()) {
            return Optional.of("A configuration name has 1 to 64 letters, digits, spaces, dots, dashes or "
                + "underscores, and starts with a letter or digit.");
        }
        // Unchanged settings (enabling, disabling or describing one) are never refused, so a
        // configuration with a mistake can still be switched off.
        if (copiedFrom == null && stored.stream().anyMatch(s -> s.name().equals(name) && s.config().equals(config))) {
            return Optional.empty();
        }
        try {
            config.validate();
        } catch (IllegalArgumentException e) {
            return Optional.of(e.getMessage());
        }
        Optional<String> range = outOfRange(raw);
        if (range.isPresent()) {
            return range;
        }
        if (config.savesCharts()) {
            // One chart table per configuration: another on the same database and prefix would show
            // these charts under its own admin and save roles.
            String key = Configurations.storageKey(config);
            for (DecodedResource<ChartConfiguration> other : stored) {
                if (other.name().equalsIgnoreCase(name) || !other.config().savesCharts()
                    || !Configurations.storageKey(other.config()).equals(key)) {
                    continue;
                }
                if (copiedFrom != null && other.name().equalsIgnoreCase(copiedFrom)) {
                    return Optional.of("A copy of '" + copiedFrom + "' would store its charts in the same tables ("
                        + config.databaseConnection() + ", table prefix " + config.tablePrefix() + "). Create a new "
                        + "configuration with its own table prefix instead.");
                }
                return Optional.of("Table prefix " + config.tablePrefix() + " is used by configuration '"
                    + other.name() + "' on database " + config.databaseConnection() + ". Pick another table prefix.");
            }
        }
        return Optional.empty();
    }

    /** Limits outside what the gateway keeps (reading a stored configuration clamps them silently). */
    static Optional<String> outOfRange(JsonObject raw) {
        if (raw == null) {
            return Optional.empty();
        }
        for (Map.Entry<String, long[]> limit : Map.of(
                "maxPens", new long[] {1, ChartConfiguration.LIMIT_MAX_PENS},
                "maxRangeDays", new long[] {1, ChartConfiguration.LIMIT_MAX_RANGE_DAYS},
                "maxExportPoints", new long[] {1000, ChartConfiguration.LIMIT_MAX_EXPORT_POINTS}).entrySet()) {
            JsonElement e = raw.get(limit.getKey());
            if (e == null || e.isJsonNull()) {
                continue;
            }
            String label = switch (limit.getKey()) {
                case "maxPens" -> "Maximum Pens";
                case "maxRangeDays" -> "Maximum Range (days)";
                default -> "Maximum Export Points";
            };
            // (A number that is not whole never gets here: reading the request already refuses it.)
            double v;
            try {
                v = e.getAsDouble();
            } catch (RuntimeException ex) {
                continue;
            }
            long min = limit.getValue()[0];
            long max = limit.getValue()[1];
            if (v < min || v > max) {
                return Optional.of(String.format(java.util.Locale.ROOT, "%s must be from %,d to %,d.", label, min, max));
            }
        }
        return Optional.empty();
    }

    /** The resource's config.json as written, before reading clamped its limits; null if absent. */
    private static JsonObject rawConfig(DecodedResource<ChartConfiguration> r) {
        try {
            Optional<Reader> reader = r.resource().getDataReader("config.json");
            if (reader.isEmpty()) {
                return null;
            }
            try (Reader in = reader.get()) {
                JsonElement e = JsonParser.parseReader(in);
                return e.isJsonObject() ? e.getAsJsonObject() : null;
            }
        } catch (Exception e) {
            return null;
        }
    }
}
