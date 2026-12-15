package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.stream.Collectors;

import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.util.ResourceUtil;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;

/**
 * Every configuration record at one moment, and what follows from them together: which run,
 * which names are shared but for case, which records are copies of one, which records cannot be
 * read, and who owns which chart table. All of it is decided from this one snapshot, so no
 * decision sees a record another one left out.
 *
 * <p>The snapshot is every record the platform keeps (enabled or not: a disabled configuration
 * still owns its chart table), with the update being applied over them by name (it can be newer).
 * A chart table's claim names its configuration by its key ({@link #key}: the resource's
 * {@code uuid}, which the platform's rename keeps and its copy makes new), and from before keys
 * by its name. An owner that cannot be told for sure (a record that cannot be read, two records
 * whose names differ only in case, two records of one key) keeps every chart table claimed under
 * it, until the gateway can tell where that configuration stores charts.
 */
final class Inventory {

    /**
     * One record: its name as stored, its settings when they could be read (else why not), whether
     * it is enabled, its key (null when it has none yet).
     */
    record Entry(String name, DecodedResource<ChartConfiguration> decoded, String unreadable, boolean enabled,
            String key) {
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
        Map<String, String> twice = new HashMap<>(copies(entries.values()));
        // (A name shared but for case says so first.)
        twice.putAll(ambiguous(entries.keySet()));
        this.ambiguous = Collections.unmodifiableMap(twice);
    }

    /**
     * A configuration's key: its resource's {@code uuid}, which the platform gives a configuration
     * made through the gateway page or its API, keeps through a rename and an edit, and makes new
     * for a copy. Null when it has none (a record written by hand before the module gave it one).
     */
    static String key(Resource r) {
        return r == null ? null : ResourceUtil.getUuid(r).map(UUID::toString).orElse(null);
    }

    /** Every record, with its key. */
    List<Entry> entries() {
        return List.copyOf(entries.values());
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
                entries.put(name, new Entry(name, d, null, d.enabled(), key(r)));
            } catch (Exception e) {
                entries.put(name, new Entry(name, null, Configurations.unreadableWhy(e), ResourceUtil.isEnabled(r), key(r)));
            }
        }
        for (DecodedResource<ChartConfiguration> d : update) {
            entries.put(d.name(), new Entry(d.name(), d, null, d.enabled(), key(d.resource())));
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

    /** Records that are disabled, by name in lower case. */
    Set<String> disabled() {
        Set<String> out = new HashSet<>();
        entries.values().stream().filter(e -> !e.enabled()).forEach(e -> out.add(e.name().toLowerCase(Locale.ROOT)));
        return out;
    }

    /**
     * Names two or more records share but for case, and names of records that share a key (copies of
     * one configuration), in lower case, with why none of them runs.
     */
    Map<String, String> ambiguous() {
        return ambiguous;
    }

    /**
     * The configurations that run: those of the update that are enabled, whose name no other record
     * shares but for case and whose key no other record has.
     */
    List<DecodedResource<ChartConfiguration>> runnable() {
        return update.stream().filter(DecodedResource::enabled)
            .filter(d -> !ambiguous.containsKey(d.name().toLowerCase(Locale.ROOT))).toList();
    }

    /**
     * Every record with its name, key and settings (null when they cannot be read), for chart table
     * ownership ({@link TableOwnership#keepsTable}).
     */
    TableOwnership.TableOwners owners() {
        return new TableOwnership.TableOwners(entries.values().stream()
            .map(e -> new TableOwnership.TableOwners.Owner(e.name(), e.key(), e.config())).toList());
    }

    /** The names that two or more of {@code names} share but for case, in lower case, with why they do not run. */
    static Map<String, String> ambiguous(Collection<String> names) {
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

    /**
     * The names of records that share a key, in lower case, with why none of them runs: a copy made
     * outside the platform's own copy (a resource folder copied on disk, a backup restored beside
     * the original) keeps the key, and both would take one chart table and its private charts.
     */
    static Map<String, String> copies(Collection<Entry> entries) {
        Map<String, TreeSet<String>> byKey = new HashMap<>();
        for (Entry e : entries) {
            if (e.key() != null) {
                byKey.computeIfAbsent(e.key(), k -> new TreeSet<>()).add(e.name());
            }
        }
        Map<String, String> out = new HashMap<>();
        byKey.forEach((key, same) -> {
            if (same.size() > 1) {
                String why = "The configurations " + same.stream().map(n -> "'" + n + "'")
                    .collect(Collectors.joining(", ")) + " are copies of one configuration (the same uuid "
                    + key + " in their resource.json), so none of them runs: each would take the other's chart "
                    + "table and its private charts. Delete the copy, or remove the uuid from the copy's "
                    + "resource.json so it gets one of its own.";
                same.forEach(n -> out.put(n.toLowerCase(Locale.ROOT), why));
            }
        });
        return out;
    }
}
