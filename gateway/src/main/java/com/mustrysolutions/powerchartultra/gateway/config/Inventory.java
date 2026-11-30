package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.stream.Collectors;

import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;

/**
 * Every configuration record at one moment, and what follows from them together: which run,
 * which names are shared but for case, which records cannot be read, and who owns which chart
 * table. All of it is decided from this one snapshot, so no decision sees a record another one
 * left out.
 *
 * <p>The snapshot is every record the platform keeps (enabled or not: a disabled configuration
 * still owns its chart table), with the update being applied over them by name (it can be newer).
 * A name whose owner cannot be told for sure (a record that cannot be read, or two records whose
 * names differ only in case) keeps every chart table claimed under it, until the gateway can tell
 * where that configuration stores charts.
 */
final class Inventory {

    /** One record: its name as stored, its settings when they could be read (else why not), whether it is enabled. */
    record Entry(String name, DecodedResource<ChartConfiguration> decoded, String unreadable, boolean enabled) {
        ChartConfiguration config() {
            return decoded == null ? null : decoded.config();
        }
    }

    /** The records by their name as stored. */
    private final Map<String, Entry> entries;
    /** The update being applied, the platform's word on which configurations run. */
    private final List<DecodedResource<ChartConfiguration>> update;
    private final Map<String, String> ambiguous;

    private Inventory(Map<String, Entry> entries, List<DecodedResource<ChartConfiguration>> update) {
        this.entries = entries;
        this.update = update;
        this.ambiguous = ambiguous(entries.keySet());
    }

    /**
     * The snapshot of these stored records (each read with the configuration codec), with
     * {@code update} applied over them by name.
     */
    static Inventory of(List<Resource> stored, List<DecodedResource<ChartConfiguration>> update) {
        Map<String, Entry> entries = new LinkedHashMap<>();
        for (Resource r : stored) {
            String name = r.getResourceName();
            try {
                DecodedResource<ChartConfiguration> d = ChartConfiguration.META.getCodec().decode(r);
                entries.put(name, new Entry(name, d, null, d.enabled()));
            } catch (Exception e) {
                entries.put(name, new Entry(name, null, Configurations.unreadableWhy(e),
                    com.inductiveautomation.ignition.common.util.ResourceUtil.isEnabled(r)));
            }
        }
        for (DecodedResource<ChartConfiguration> d : update) {
            entries.put(d.name(), new Entry(d.name(), d, null, d.enabled()));
        }
        return new Inventory(entries, List.copyOf(update));
    }

    /** Every record whose settings could be read. */
    List<DecodedResource<ChartConfiguration>> decoded() {
        return entries.values().stream().filter(e -> e.decoded() != null).map(Entry::decoded).toList();
    }

    /** Records that could not be read. */
    List<Entry> unread() {
        return entries.values().stream().filter(e -> e.decoded() == null).toList();
    }

    /** Records that could not be read, by name in lower case, with why. */
    Map<String, String> unreadable() {
        Map<String, String> out = new HashMap<>();
        unread().forEach(e -> out.put(e.name().toLowerCase(Locale.ROOT), e.unreadable()));
        return out;
    }

    /** Names two or more records share but for case, in lower case, with why none of them runs. */
    Map<String, String> ambiguous() {
        return ambiguous;
    }

    /** The configurations that run: those of the update that are enabled, and whose name no other record shares but for case. */
    List<DecodedResource<ChartConfiguration>> runnable() {
        return update.stream().filter(DecodedResource::enabled)
            .filter(d -> !ambiguous.containsKey(d.name().toLowerCase(Locale.ROOT))).toList();
    }

    /**
     * Every record by name in lower case with its settings, for chart table ownership
     * ({@link Configurations#keepsTable}): null where the owner of that name cannot be told for
     * sure (a record that cannot be read, or a name shared but for case), so it keeps what it owns.
     */
    Map<String, ChartConfiguration> owners() {
        Map<String, List<Entry>> byLower = new HashMap<>();
        entries.values().forEach(e -> byLower.computeIfAbsent(e.name().toLowerCase(Locale.ROOT), k -> new ArrayList<>()).add(e));
        Map<String, ChartConfiguration> out = new HashMap<>();
        byLower.forEach((lower, same) -> out.put(lower, same.size() == 1 ? same.get(0).config() : null));
        return Collections.unmodifiableMap(out);
    }

    /** The names that two or more of {@code names} share but for case, in lower case, with why they do not run. */
    static Map<String, String> ambiguous(java.util.Collection<String> names) {
        Map<String, TreeSet<String>> byLower = new HashMap<>();
        for (String n : names) {
            byLower.computeIfAbsent(n.toLowerCase(Locale.ROOT), k -> new TreeSet<>()).add(n);
        }
        Map<String, String> out = new HashMap<>();
        byLower.forEach((lower, same) -> {
            if (same.size() > 1) {
                out.put(lower, "The configurations " + same.stream().map(n -> "'" + n + "'")
                    .collect(Collectors.joining(", ")) + " differ only in case, so none of them runs: "
                    + "a chart finds its configuration by name whatever the case. Rename or delete all but one.");
            }
        });
        return out;
    }
}
