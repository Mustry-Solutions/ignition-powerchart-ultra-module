package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiPredicate;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * Who is told that a configuration changed: each chart follows the configuration its component
 * names ({@link #follow}), and is told once what runs under that name was replaced (its settings
 * edited, enabled, disabled, renamed away or to it, its tables' check failed or recovered), after
 * the change has applied, so it reads its configuration again.
 */
public final class ConfigurationChanges {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Config");

    private record Follower(Supplier<String> name, Runnable told) {}

    private final Set<Follower> followers = ConcurrentHashMap.newKeySet();

    /**
     * Tells {@code told} of every change of the configuration named by {@code name} as it is then
     * (ignoring case; null: none). Running what it returns stops it. {@code told} must not block: it
     * runs on the thread that applied the change.
     */
    public Runnable follow(Supplier<String> name, Runnable told) {
        Follower f = new Follower(name, told);
        followers.add(f);
        return () -> followers.remove(f);
    }

    /** Tells the followers of these configurations (names in lower case) that they changed. */
    void changed(Set<String> names) {
        if (names.isEmpty()) {
            return;
        }
        for (Follower f : followers) {
            String name = f.name().get();
            if (name != null && names.contains(name.trim().toLowerCase(Locale.ROOT))) {
                try {
                    f.told().run();
                } catch (RuntimeException e) {
                    log.debugf("A chart could not be told its configuration changed: %s", e.toString());
                }
            }
        }
    }

    /** The names (lower case) whose running configuration is another one {@code after} than {@code before}, or none. */
    static <T> Set<String> changedNames(Map<String, T> before, Map<String, T> after) {
        return changedNames(before, after, (a, b) -> false);
    }

    /**
     * As above, leaving out a name whose configuration {@code after} is another one that its
     * charts are told the same of ({@code same}, asked only when both are there).
     */
    static <T> Set<String> changedNames(Map<String, T> before, Map<String, T> after, BiPredicate<T, T> same) {
        Set<String> names = new HashSet<>();
        Set<String> all = new HashSet<>(before.keySet());
        all.addAll(after.keySet());
        for (String n : all) {
            T was = before.get(n);
            T now = after.get(n);
            if (was != now && (was == null || now == null || !same.test(was, now))) {
                names.add(n);
            }
        }
        return names;
    }

    /** How many charts follow a configuration (tests). */
    int followers() {
        return followers.size();
    }
}
