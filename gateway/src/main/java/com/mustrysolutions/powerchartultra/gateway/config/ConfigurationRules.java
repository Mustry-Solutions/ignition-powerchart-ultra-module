package com.mustrysolutions.powerchartultra.gateway.config;

import java.io.Reader;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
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

    private ConfigurationRules() {
    }

    static void existing(Supplier<List<DecodedResource<ChartConfiguration>>> source) {
        existing = source == null ? List::of : source;
    }

    static void savedCharts(ToIntFunction<String> source) {
        savedCharts = source == null ? name -> -1 : source;
    }

    /**
     * Why a configuration may not be renamed to {@code newName} now for its chart table's sake, by
     * its name, key and settings as stored ({@link TableOwnership#renameProblem}), or empty.
     */
    @FunctionalInterface
    interface RenameGuard {
        Optional<String> problem(String name, String newName, String key, ChartConfiguration config);
    }

    private static volatile RenameGuard renameGuard = (name, newName, key, config) -> Optional.empty();

    static void renameGuard(RenameGuard guard) {
        renameGuard = guard == null ? (name, newName, key, config) -> Optional.empty() : guard;
    }

    /**
     * {@link #check(Collection, String, Collection)} against the stored configurations, then, for
     * a configuration whose charts would no longer show, {@link #tableChange}.
     */
    static Optional<ResourceAction.ValidationFailure> check(Collection<DecodedResource<ChartConfiguration>> toStore,
                                                           String copiedFrom) {
        List<DecodedResource<ChartConfiguration>> stored = existing.get();
        Optional<String> problem = check(toStore, copiedFrom, stored);
        if (problem.isEmpty() && copiedFrom == null) {
            for (DecodedResource<ChartConfiguration> r : toStore) {
                problem = tableChange(r.name(), r.config(), stored, savedCharts);
                if (problem.isPresent()) {
                    break;
                }
            }
        }
        return problem.map(ResourceAction.ValidationFailure::new);
    }

    /**
     * A change of database connection or table prefix on a configuration with saved charts points it
     * at other tables, where none of them are. It is stored only when the same submission ticks Switch
     * Chart Storage; else it is refused with what would happen (the page shows that as its error
     * message). Nothing is remembered between submissions and nothing expires: a refused Save, a
     * cancelled edit or another session never confirms a later one. A tick that was stored (Switch
     * Chart Storage is cleared at once after every Save, see {@link Configurations}) is not a
     * confirmation either: only one this submission sets.
     */
    static Optional<String> tableChange(String name, ChartConfiguration next, Collection<DecodedResource<ChartConfiguration>> stored,
                                        ToIntFunction<String> savedCharts) {
        Optional<String> warning = warning(name, next, stored, savedCharts);
        if (warning.isEmpty() || !next.switchChartStorage()) {
            return warning;
        }
        boolean storedTick = stored.stream().anyMatch(s -> s.name().equalsIgnoreCase(name) && s.config().switchChartStorage());
        return storedTick ? warning : Optional.empty();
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
        if (n == 0) {
            return Optional.empty();
        }
        // (The platform shows a refused Save as an error toast over the edit drawer, whose warning
        // says where the charts are and what changing back does: one line, with the count and how to
        // go on. Not known, the store not running or not answering: it may hold charts, so the switch
        // needs the same confirmation; the drawer then has no warning, so the line says what happens.)
        if (n < 0) {
            return Optional.of("Not saved: the saved charts of '" + before.name() + "' (their number could not be read just now) "
                + "would stop showing, as it would use other tables. Tick Switch Chart Storage to switch.");
        }
        String charts = n == 1 ? "1 saved chart" : String.format(Locale.ROOT, "%,d saved charts", n);
        return Optional.of("Not saved: " + charts + " would stop showing. Tick Switch Chart Storage to switch (see the warning above).");
    }

    /**
     * The first reason not to store these resources, or empty.
     *
     * @param copiedFrom the configuration a copy is made of, or null
     */
    public static Optional<String> check(Collection<DecodedResource<ChartConfiguration>> toStore, String copiedFrom,
                                         Collection<DecodedResource<ChartConfiguration>> stored) {
        Map<String, String> submitted = new HashMap<>();
        for (DecodedResource<ChartConfiguration> r : toStore) {
            String other = r.name() == null ? null : submitted.put(r.name().toLowerCase(Locale.ROOT), r.name());
            if (other != null && !other.equals(r.name())) {
                return Optional.of(caseTwin(r.name(), other));
            }
        }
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
        Optional<String> twin = caseTwin(name, null, stored.stream().map(DecodedResource::name).toList());
        if (twin.isPresent()) {
            return twin;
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

    /**
     * The first reason not to rename the configuration {@code oldName} to {@code r}'s name, or empty:
     * a usable name that no other configuration has but for case, and a chart table whose claim
     * holds the configuration's key (see {@link TableOwnership#renameProblem}). Its settings are not
     * judged (a configuration with a mistake can still be renamed), and its chart table goes with it.
     */
    static Optional<ResourceAction.ValidationFailure> checkRename(DecodedResource<ChartConfiguration> r, String oldName) {
        return checkRename(r, oldName, existing.get(), renameGuard).map(ResourceAction.ValidationFailure::new);
    }

    /**
     * {@link #checkRename(String, String, Collection)}, then whether its chart table keeps its claim
     * through the rename ({@code guard}, with the stored configuration's key and settings).
     */
    static Optional<String> checkRename(DecodedResource<ChartConfiguration> r, String oldName,
            Collection<DecodedResource<ChartConfiguration>> stored, RenameGuard guard) {
        Optional<String> problem = checkRename(r.name(), oldName, stored.stream().map(DecodedResource::name).toList());
        if (problem.isPresent()) {
            return problem;
        }
        DecodedResource<ChartConfiguration> before = stored.stream().filter(s -> s.name().equals(oldName)).findFirst()
            .orElse(null);
        if (before == null) {
            return Optional.empty();
        }
        String key = Inventory.key(before.resource());
        return guard.problem(before.name(), r.name(), key != null ? key : Inventory.key(r.resource()), before.config());
    }

    static Optional<String> checkRename(String name, String oldName, Collection<String> stored) {
        if (name == null || !NAME.matcher(name).matches()) {
            return Optional.of("A configuration name has 1 to 64 letters, digits, spaces, dots, dashes or "
                + "underscores, and starts with a letter or digit.");
        }
        return caseTwin(name, oldName, stored);
    }

    /**
     * Why {@code name} cannot be stored when another configuration (not {@code renamedFrom}, the one
     * renamed) has it but for case: a chart finds its configuration by name whatever the case, so
     * it could get the other's roots and permissions. Empty when there is none.
     */
    static Optional<String> caseTwin(String name, String renamedFrom, Collection<String> stored) {
        return stored.stream().filter(n -> !n.equals(renamedFrom) && n.equalsIgnoreCase(name) && !n.equals(name))
            .findFirst().map(n -> caseTwin(name, n));
    }

    private static String caseTwin(String name, String other) {
        return "Configuration '" + other + "' has this name but for case: a chart finds its configuration by name "
            + "whatever the case. Pick a name that differs in more than case from '" + other + "'.";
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
                return Optional.of(String.format(Locale.ROOT, "%s must be from %,d to %,d.", label, min, max));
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
