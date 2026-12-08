package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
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
 * and the session's security levels (a tag they may not read by its own read permissions is not
 * shown and gets no info, {@link TagAccess}). A search ends at its deadline with what it found,
 * and a newer search of the chart stops the one before.
 *
 * <p>The rules are asked for ({@link Rules#now}) when a request starts, to decide what to read,
 * and again once the tags have been read, right before the answer is put together: what the
 * configuration in force at that moment no longer shows is left out, or refused. The session's
 * security levels are taken when a request starts and must be the same right before its answer
 * is put together, else it is refused.
 *
 * <p>A tag's read permissions can be tightened while its folder is browsed or searched, after
 * {@link TagBrowser} checked it and before its name, path and description go out. So the folders
 * and tags a browse or search collected are read once more under the same levels after all their
 * other reads (one permission read, by the request's deadline), and what they may no longer read
 * is left out; then the rules and the levels are asked again, right before the answer.
 */
public final class TagRequests {

    /** When a fresh limits read was last done (see {@link #tagInfo}). */
    private final AtomicLong lastFreshInfo = new AtomicLong();
    /** Fresh limits reads at most this often per chart; more often, the cache answers. */
    static final long FRESH_INFO_MS = 5_000;

    private final TagManager tags;
    private final Supplier<List<String>> providers;
    private final TagInfoReader infos;
    private final TagAccess access;
    /** Searches of the chart in the order they arrived: only the newest goes on. */
    private final AtomicLong searches = new AtomicLong();

    public TagRequests(TagManager tags, Supplier<List<String>> providers, TagInfoReader infos) {
        this.tags = tags;
        this.providers = providers;
        this.infos = infos;
        this.access = new TagAccess(tags);
    }

    /** The rules in force, resolved afresh on every call; throws when the request may no longer go on. */
    public interface Rules {
        PathRules now() throws Exception;

        /** The session's security levels now: none unless said. */
        default TagAccess.Clearance clearance() {
            return TagAccess.Clearance.NONE;
        }
    }

    private TagBrowser browser(PathRules rules, TagAccess.Clearance clearance) {
        return new TagBrowser(tags, providers, rules, infos, access, clearance);
    }

    /**
     * Of what a browse or search collected, the folders and tags {@code clearance} may still read:
     * one permission read of their paths, made after every other read of the request, waited for
     * until {@code deadline}.
     */
    private List<TagBrowser.Node> stillReadable(List<TagBrowser.Node> nodes, TagAccess.Clearance clearance,
            long deadline) throws Exception {
        List<TagRef> refs = new ArrayList<>();
        for (TagBrowser.Node n : nodes) {
            PathRules.parse(n.path()).ifPresent(refs::add);
        }
        Map<String, String> refused = access.unreadable(refs, clearance, deadline);
        return nodes.stream().filter(n -> PathRules.parse(n.path()).map(r -> !refused.containsKey(TagAccess.key(r)))
            .orElse(false)).toList();
    }

    /** The session still holds the security levels a request read under, right before its answer: else it is refused. */
    private static void sameClearance(Rules rules, TagAccess.Clearance read) {
        if (!read.equals(rules.clearance())) {
            throw new Errors.Refused("Your security levels changed while the tags were read. Try again.");
        }
    }

    /**
     * The rules now, with the chart's own choice of whether browse and search leave out tags that
     * store no history ({@link PathRules#hidingTagsWithoutHistory}; null: the configuration's).
     */
    private static PathRules listed(Rules rules, Boolean hideTagsWithoutHistory) throws Exception {
        return rules.now().hidingTagsWithoutHistory(hideTagsWithoutHistory);
    }

    /** A folder's children, or the roots for no path, as the configuration lists them; answered by {@code deadline}. */
    public JsonObject browse(Rules rules, String path, long deadline) throws Exception {
        return browse(rules, path, null, deadline);
    }

    /**
     * A folder's children, or the roots for no path; answered by {@code deadline}. With
     * {@code hideTagsWithoutHistory} not null, tags that store no history are left out or listed as it
     * says, whatever the configuration says.
     */
    public JsonObject browse(Rules rules, String path, Boolean hideTagsWithoutHistory, long deadline) throws Exception {
        JsonObject out = new JsonObject();
        if (path == null || path.isBlank()) {
            // (Nothing to wait for: the roots of the rules now.)
            out.add("items", TagBrowser.toJson(browser(listed(rules, hideTagsWithoutHistory), rules.clearance()).roots()));
        } else {
            TagAccess.Clearance c = rules.clearance();
            TagBrowser.Listing l = browser(listed(rules, hideTagsWithoutHistory), c).children(path);
            List<TagBrowser.Node> readable = stillReadable(l.items(), c, deadline);
            PathRules now = listed(rules, hideTagsWithoutHistory);
            sameClearance(rules, c);
            TagRef folder = PathRules.parse(path).orElseThrow();
            if (!now.allowsBrowse(folder) || !now.allowsProvider(folder.provider())) {
                throw new Errors.Refused("This folder is outside the tags this chart may use.");
            }
            out.add("items", TagBrowser.toJson(readable.stream().filter(n -> TagBrowser.shown(now, n)).toList()));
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
     * with {@link TagBrowser.Replaced}. Answered by {@code deadline}, the request's.
     */
    public JsonObject search(Rules rules, String query, long number, long deadline) throws Exception {
        return search(rules, query, null, number, deadline);
    }

    /** As {@link #search(Rules, String, long, long)}, tags without history left out or listed as {@link #browse} does. */
    public JsonObject search(Rules rules, String query, Boolean hideTagsWithoutHistory, long number, long deadline)
            throws Exception {
        if (query.length() > 200) {
            throw new Errors.Invalid("Search text is too long.");
        }
        TagBrowser.Found found;
        TagAccess.Clearance c = rules.clearance();
        try {
            found = browser(listed(rules, hideTagsWithoutHistory), c).find(query, () -> searchReplaced(number),
                System.currentTimeMillis() + TagBrowser.SEARCH_TIMEOUT_MS);
        } finally {
            // (A search reads many tags once: what it read is not kept past its time.)
            infos.pruneExpired();
        }
        List<TagBrowser.Node> readable = stillReadable(found.hits(), c, deadline);
        PathRules now = listed(rules, hideTagsWithoutHistory);
        sameClearance(rules, c);
        return new TagBrowser.Found(readable, found.complete(), found.timedOut()).shownBy(now).toJson();
    }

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
     *
     * <p>Every read (permissions, info, history settings, limits) ends by {@code deadline}, the
     * request's: a tag provider that does not answer by then fails the request with a
     * {@link java.util.concurrent.TimeoutException}, and an answer is put together only before it.
     */
    public JsonObject tagInfo(Rules rulesNow, int maxPens, List<String> paths, List<String> limitPaths, boolean fresh,
            long deadline) throws Exception {
        PathRules rules = rulesNow.now();
        TagAccess.Clearance clearance = rulesNow.clearance();
        if (paths.size() > (long) maxPens * 2 + 10 || limitPaths.size() > (long) maxPens + 10) {
            throw new Errors.Invalid("Too many tags.");
        }
        JsonObject items = new JsonObject();
        List<TagRef> ok = new ArrayList<>();
        // (Each tag with the paths it was asked by.)
        Map<String, List<String>> asked = new LinkedHashMap<>();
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
        // (A tag the session's security levels may not read is refused before anything of it is read.)
        Map<String, String> refused = new HashMap<>(access.unreadable(ok, clearance, deadline));
        List<TagRef> readable = ok.stream().filter(t -> !refused.containsKey(key(t))).toList();
        Map<String, TagInfo> info = infos.readAll(readable, deadline);
        // (Limits only of tags that exist and may be shown here, each once.)
        Set<String> wanted = new HashSet<>();
        for (String p : limitPaths) {
            rules.allowedTag(p).ifPresent(t -> wanted.add(key(t)));
        }
        List<TagRef> candidates = new ArrayList<>();
        for (TagRef t : readable) {
            TagInfo i = info.get(key(t));
            if (i != null && i.exists() && wanted.remove(key(t))) {
                candidates.add(t);
            }
        }
        Map<String, TagInfoReader.History> before = infos.histories(candidates, deadline);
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
            limits = infos.readLimits(withLimits, readFresh, deadline);
        }
        // (What was read, against the tags' historians and the rules in force now.)
        List<TagRef> existing = new ArrayList<>();
        for (TagRef t : readable) {
            TagInfo i = info.get(key(t));
            if (i != null && i.exists()) {
                existing.add(t);
            }
        }
        Map<String, TagInfoReader.History> after = infos.histories(existing, deadline);
        // (Read permissions again once everything was read, then the same security levels right before the answer.)
        refused.putAll(access.unreadable(readable, clearance, deadline));
        PathRules now = rulesNow.now();
        sameClearance(rulesNow, clearance);
        // (Past the deadline the browser has its answer, a timeout: nothing more goes out.)
        TagInfoReader.pastDeadline(deadline);
        for (TagRef t : ok) {
            String k = key(t);
            TagInfo i = info.get(k);
            TagInfoReader.History h = after.get(k);
            JsonObject item;
            if (refused.containsKey(k)) {
                item = Errors.error("forbidden", refused.get(k));
            } else if (!now.allowsTag(t)) {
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
        return TagAccess.key(t);
    }

}
