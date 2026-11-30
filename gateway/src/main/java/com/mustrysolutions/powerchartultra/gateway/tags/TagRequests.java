package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.tags.model.TagManager;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * The tag requests of one chart: browse, search and tag info, under the configuration's rules
 * and through the session's tag manager (so tag security applies). A search ends at its
 * deadline with what it found, and a newer search of the chart stops the one before.
 *
 * <p>The rules are asked for ({@link Rules#now}) when a request starts, to decide what to read,
 * and again once the tags have been read, right before the answer is put together: what the
 * configuration in force at that moment no longer shows is left out, or refused.
 */
public final class TagRequests {

    /** When a fresh limits read was last done (see {@link #tagInfo}). */
    private final AtomicLong lastFreshInfo = new AtomicLong();
    /** Fresh limits reads at most this often per chart; more often, the cache answers. */
    static final long FRESH_INFO_MS = 5_000;

    private final TagManager tags;
    private final Supplier<List<String>> providers;
    private final TagInfoReader infos;
    /** Searches of the chart in the order they arrived: only the newest goes on. */
    private final AtomicLong searches = new AtomicLong();

    public TagRequests(TagManager tags, Supplier<List<String>> providers, TagInfoReader infos) {
        this.tags = tags;
        this.providers = providers;
        this.infos = infos;
    }

    /** The rules in force, resolved afresh on every call; throws when the request may no longer go on. */
    public interface Rules {
        PathRules now() throws Exception;
    }

    private TagBrowser browser(PathRules rules) {
        return new TagBrowser(tags, providers, rules, infos);
    }

    public JsonObject browse(Rules rules, String path) throws Exception {
        JsonObject out = new JsonObject();
        if (path == null || path.isBlank()) {
            // (Nothing to wait for: the roots of the rules now.)
            out.add("items", TagBrowser.toJson(browser(rules.now()).roots()));
        } else {
            TagBrowser.Listing l = browser(rules.now()).children(path);
            PathRules now = rules.now();
            TagRef folder = PathRules.parse(path).orElseThrow();
            if (!now.allowsBrowse(folder) || !now.allowsProvider(folder.provider())) {
                throw new SecurityException("This folder is outside the tags this chart may use.");
            }
            out.add("items", TagBrowser.toJson(l.items().stream().filter(n -> TagBrowser.shown(now, n)).toList()));
            if (l.truncated()) {
                out.addProperty("truncated", true);
                out.addProperty("shown", TagBrowser.MAX_CHILDREN);
            }
        }
        return out;
    }

    /** A search arrived: the ones before it stop. Its number, for {@link #search}. Called in arrival order. */
    public long searchArrived() {
        return searches.incrementAndGet();
    }

    /** Whether a newer search arrived after the one with this number. */
    public boolean searchReplaced(long number) {
        return searches.get() != number;
    }

    /**
     * Tags matching the query (see {@link TagBrowser#search}), until the deadline
     * ({@link TagBrowser#SEARCH_TIMEOUT_MS} after it starts); one a newer search replaced stops
     * with {@link TagBrowser.Replaced}.
     */
    public JsonObject search(Rules rules, String query, long number) throws Exception {
        if (query.length() > 200) {
            throw new Errors.Invalid("Search text is too long.");
        }
        TagBrowser.Found found;
        try {
            found = browser(rules.now()).find(query, () -> searchReplaced(number),
                System.currentTimeMillis() + TagBrowser.SEARCH_TIMEOUT_MS);
        } finally {
            // (A search reads many tags once: what it read is not kept past its time.)
            infos.pruneExpired();
        }
        return found.shownBy(rules.now()).toJson();
    }

    /** Longest wait for the history settings a tag info answer checks, each time they are read. */
    static final long HISTORY_WAIT_MS = 30_000;

    /**
     * Info for pens that came from a saved chart or URL; refused paths say so per path. Only the
     * tags in {@code limitPaths} (pens that show limits from their tag) have their alarms read for
     * their limits; with {@code fresh}, those are read from the tags rather than the cache (at
     * most every 5 seconds per chart): the chart asks so every 15 seconds while such a pen is shown.
     *
     * <p>The historian decides from the tags now, never from the cache: a tag's history settings
     * are read before its limits are (no limits read of a tag whose historian is not allowed) and
     * again once everything was read, right before the answer is put together; a tag whose historian
     * the rules in force then do not allow is refused, and its limits go out only when both reads
     * name the same historian. With allowed historians named, a tag whose history settings cannot
     * be read (see {@link TagInfoReader.History#known}) is refused, with why: it may store on any
     * historian, so it never counts as storing none. The info sent carries the settings of that last read.
     * Every item is keyed by its path as asked (spaces and all), so the chart finds it under the path
     * it holds; two paths asked for one tag each get its info.
     */
    public JsonObject tagInfo(Rules rulesNow, int maxPens, List<String> paths, List<String> limitPaths, boolean fresh)
            throws Exception {
        PathRules rules = rulesNow.now();
        if (paths.size() > (long) maxPens * 2 + 10 || limitPaths.size() > (long) maxPens + 10) {
            throw new Errors.Invalid("Too many tags.");
        }
        JsonObject items = new JsonObject();
        List<TagRef> ok = new ArrayList<>();
        // (Each tag with the paths it was asked by.)
        Map<String, List<String>> asked = new java.util.LinkedHashMap<>();
        for (String p : paths) {
            Optional<TagRef> t = rules.allowedTag(p);
            if (t.isEmpty()) {
                items.add(p, Errors.error("forbidden", "This tag is outside the tags this chart may use."));
            } else {
                if (!asked.containsKey(key(t.get()))) {
                    ok.add(t.get());
                }
                asked.computeIfAbsent(key(t.get()), k -> new ArrayList<>()).add(p);
            }
        }
        Map<String, TagInfo> info = infos.readAll(ok);
        // (Limits only of tags that exist and may be shown here, each once.)
        Set<String> wanted = new HashSet<>();
        for (String p : limitPaths) {
            rules.allowedTag(p).ifPresent(t -> wanted.add(key(t)));
        }
        List<TagRef> candidates = new ArrayList<>();
        for (TagRef t : ok) {
            TagInfo i = info.get(key(t));
            if (i != null && i.exists() && wanted.remove(key(t))) {
                candidates.add(t);
            }
        }
        Map<String, TagInfoReader.History> before = infos.histories(candidates,
            System.currentTimeMillis() + HISTORY_WAIT_MS);
        List<TagRef> withLimits = new ArrayList<>();
        for (TagRef t : candidates) {
            TagInfoReader.History h = before.get(key(t));
            if (h != null && h.allowedBy(rules)) {
                withLimits.add(t);
            }
        }
        Map<String, TagInfoReader.LimitInfo> limits = Map.of();
        if (!withLimits.isEmpty()) {
            long now = System.currentTimeMillis();
            long last = lastFreshInfo.get();
            boolean readFresh = fresh && now - last >= FRESH_INFO_MS && lastFreshInfo.compareAndSet(last, now);
            limits = infos.readLimits(withLimits, readFresh);
        }
        // (What was read, against the tags' historians and the rules in force now.)
        List<TagRef> existing = new ArrayList<>();
        for (TagRef t : ok) {
            TagInfo i = info.get(key(t));
            if (i != null && i.exists()) {
                existing.add(t);
            }
        }
        Map<String, TagInfoReader.History> after = infos.histories(existing, System.currentTimeMillis() + HISTORY_WAIT_MS);
        PathRules now = rulesNow.now();
        for (TagRef t : ok) {
            String k = key(t);
            TagInfo i = info.get(k);
            TagInfoReader.History h = after.get(k);
            JsonObject item;
            if (!now.allowsTag(t)) {
                item = Errors.error("forbidden", "This tag is outside the tags this chart may use.");
            } else if (i == null || !i.exists()) {
                item = Errors.error("notFound", "This tag does not exist.");
            } else if (h == null || !h.allowedBy(now)) {
                item = Errors.error("forbidden", (h == null ? TagInfoReader.History.UNKNOWN : h).refusal());
            } else {
                // (Without named historians which one holds its history does not matter.)
                TagInfoReader.LimitInfo l = now.historians().isEmpty() || h.same(before.get(k)) ? limits.get(k) : null;
                TagInfo shown = i.withHistory(h);
                item = (l == null ? shown : shown.withLimits(l)).toJson();
            }
            for (String p : asked.get(k)) {
                items.add(p, item);
            }
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        return out;
    }

    private static String key(TagRef t) {
        return t.full().toLowerCase(Locale.ROOT);
    }

}
