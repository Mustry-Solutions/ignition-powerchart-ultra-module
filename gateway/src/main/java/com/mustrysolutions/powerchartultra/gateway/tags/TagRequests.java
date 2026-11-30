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

import com.mustrysolutions.powerchartultra.gateway.history.PathRules;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * The tag requests of one chart: browse, search and tag info, under the configuration's rules
 * and through the session's tag manager (so tag security applies). A search ends at its
 * deadline with what it found, and a newer search of the chart stops the one before.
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

    private TagBrowser browser(PathRules rules) {
        return new TagBrowser(tags, providers, rules, infos);
    }

    public JsonObject browse(PathRules rules, String path) throws Exception {
        TagBrowser b = browser(rules);
        JsonObject out = new JsonObject();
        if (path == null || path.isBlank()) {
            out.add("items", TagBrowser.toJson(b.roots()));
        } else {
            TagBrowser.Listing l = b.children(path);
            out.add("items", TagBrowser.toJson(l.items()));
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
    public JsonObject search(PathRules rules, String query, long number) throws Exception {
        if (query.length() > 200) {
            throw new IllegalArgumentException("Search text is too long.");
        }
        return browser(rules).search(query, () -> searchReplaced(number),
            System.currentTimeMillis() + TagBrowser.SEARCH_TIMEOUT_MS);
    }

    /**
     * Info for pens that came from a saved chart or URL; refused paths say so per path. Only the
     * tags in {@code limitPaths} (pens that show limits from their tag) have their alarms read for
     * their limits; with {@code fresh}, those are read from the tags rather than the cache (at
     * most every 5 seconds per chart): the chart asks so every 15 seconds while such a pen is shown.
     */
    public JsonObject tagInfo(PathRules rules, int maxPens, List<String> paths, List<String> limitPaths, boolean fresh)
            throws Exception {
        if (paths.size() > (long) maxPens * 2 + 10 || limitPaths.size() > (long) maxPens + 10) {
            throw new IllegalArgumentException("Too many tags.");
        }
        JsonObject items = new JsonObject();
        List<TagRef> ok = new ArrayList<>();
        for (String p : paths) {
            Optional<TagRef> t = rules.allowedTag(p);
            if (t.isEmpty()) {
                items.add(p, error("forbidden", "This tag is outside the tags this chart may use."));
            } else {
                ok.add(t.get());
            }
        }
        Map<String, TagInfo> info = infos.readAll(ok);
        // (Limits only of tags that exist and may be shown here, each once.)
        Set<String> wanted = new HashSet<>();
        for (String p : limitPaths) {
            rules.allowedTag(p).ifPresent(t -> wanted.add(key(t)));
        }
        List<TagRef> withLimits = new ArrayList<>();
        for (TagRef t : ok) {
            TagInfo i = info.get(key(t));
            if (i != null && i.exists() && (!i.historyEnabled() || rules.allowsHistorian(i.historyProvider()))
                && wanted.remove(key(t))) {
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
        for (TagRef t : ok) {
            String k = key(t);
            TagInfo i = info.get(k);
            if (i == null || !i.exists()) {
                items.add(t.full(), error("notFound", "This tag does not exist."));
            } else if (i.historyEnabled() && !rules.allowsHistorian(i.historyProvider())) {
                items.add(t.full(), error("forbidden", "This tag's historian is not allowed here."));
            } else {
                TagInfoReader.LimitInfo l = limits.get(k);
                items.add(t.full(), (l == null ? i : i.withLimits(l)).toJson());
            }
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        return out;
    }

    private static String key(TagRef t) {
        return t.full().toLowerCase(Locale.ROOT);
    }

    private static JsonObject error(String code, String message) {
        JsonObject e = new JsonObject();
        e.addProperty("error", code);
        e.addProperty("message", message);
        return e;
    }
}
