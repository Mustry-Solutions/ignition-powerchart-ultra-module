package com.mustrysolutions.powerchartultra.gateway.config;

import java.io.Reader;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;
import java.util.function.Supplier;
import java.util.function.ToIntFunction;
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

    /** Saved charts a running configuration shows now, by its name; -1 when not known. */
    private static volatile ToIntFunction<String> savedCharts = name -> -1;

    /** Table changes warned about once; the same change saved again soon after is stored. */
    private static final TableChanges TABLE_CHANGES = new TableChanges(System::currentTimeMillis);

    private ConfigurationRules() {
    }

    static void existing(Supplier<List<DecodedResource<ChartConfiguration>>> source) {
        existing = source == null ? List::of : source;
    }

    static void savedCharts(ToIntFunction<String> source) {
        savedCharts = source == null ? name -> -1 : source;
    }

    /**
     * {@link #check(Collection, String, Collection)} against the stored configurations, then, for
     * a configuration whose charts would no longer show, the warning of {@link TableChanges}.
     */
    static Optional<ResourceAction.ValidationFailure> check(Collection<DecodedResource<ChartConfiguration>> toStore,
                                                           String copiedFrom) {
        List<DecodedResource<ChartConfiguration>> stored = existing.get();
        Optional<String> problem = check(toStore, copiedFrom, stored);
        if (problem.isEmpty() && copiedFrom == null) {
            for (DecodedResource<ChartConfiguration> r : toStore) {
                problem = TABLE_CHANGES.confirm(r.name(), r.config(), stored, savedCharts);
                if (problem.isPresent()) {
                    break;
                }
            }
        }
        return problem.map(ResourceAction.ValidationFailure::new);
    }

    /**
     * A change of database connection or table prefix on a configuration with saved charts points it
     * at other tables, where none of them are. The form has no place for a warning, so the first
     * Save is refused with what would happen (the page shows it as its error message); the same
     * change saved again within {@link #CONFIRM_MILLIS} is stored.
     */
    static final class TableChanges {

        static final long CONFIRM_MILLIS = 10 * 60_000;

        private final LongSupplier clock;
        private final Map<String, Long> warned = new ConcurrentHashMap<>();

        TableChanges(LongSupplier clock) {
            this.clock = clock;
        }

        Optional<String> confirm(String name, ChartConfiguration next, Collection<DecodedResource<ChartConfiguration>> stored,
                                 ToIntFunction<String> savedCharts) {
            Optional<String> warning = warning(name, next, stored, savedCharts);
            if (warning.isEmpty()) {
                return warning;
            }
            long now = clock.getAsLong();
            warned.values().removeIf(t -> now - t > CONFIRM_MILLIS);
            String key = name.toLowerCase(java.util.Locale.ROOT) + "|" + Configurations.storageKey(next);
            if (warned.remove(key) != null) {
                return Optional.empty();
            }
            warned.put(key, now);
            return warning;
        }

        /** What changing to {@code next}'s tables does to the charts the stored configuration shows, or empty. */
        static Optional<String> warning(String name, ChartConfiguration next, Collection<DecodedResource<ChartConfiguration>> stored,
                                        ToIntFunction<String> savedCharts) {
            DecodedResource<ChartConfiguration> before = stored.stream().filter(s -> s.name().equalsIgnoreCase(name))
                .findFirst().orElse(null);
            if (before == null || !before.config().savesCharts()
                || Configurations.storageKey(before.config()).equals(Configurations.storageKey(next))) {
                return Optional.empty();
            }
            int n = savedCharts.applyAsInt(before.name());
            if (n <= 0) {
                return Optional.empty();
            }
            ChartConfiguration b = before.config();
            String charts = n == 1 ? "1 saved chart" : String.format(java.util.Locale.ROOT, "%,d saved charts", n);
            // (The platform shows a refused Save as an error toast: the words start with what happens
            // and how to go on, so it reads as the confirmation step it is.)
            String to = !next.savesCharts() ? "with no database connection it saves no charts and shows none"
                : "with " + (b.databaseConnection().equalsIgnoreCase(next.databaseConnection()) ? ""
                    : "database " + next.databaseConnection() + " and ") + "table prefix " + next.tablePrefix()
                    + " it uses other tables, where none of them are";
            long minutes = CONFIRM_MILLIS / 60_000;
            return Optional.of("Not saved yet: " + charts + " would stop showing. Configuration '" + before.name() + "' shows "
                + (n == 1 ? "it" : "them") + " from the " + b.tablePrefix() + " tables on database " + b.databaseConnection()
                + "; " + to + " (" + (n == 1 ? "it stays" : "they stay") + " where " + (n == 1 ? "it is" : "they are")
                + ", and changing back shows " + (n == 1 ? "it" : "them") + " again). Save again within " + minutes
                + " minutes to switch.");
        }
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
