package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.browsing.BrowseFilter;
import com.inductiveautomation.ignition.common.browsing.Results;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.tags.browsing.NodeDescription;
import com.inductiveautomation.ignition.common.tags.config.types.TagObjectType;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * The tag browser behind the side panel: it collects the folders and tags under the
 * configuration's browse roots, through the session's tag manager, under the session's security
 * levels: a folder or tag those levels may not read is left out as it is listed (asked of
 * {@link TagAccess}; the platform's browse lists it all the same), so nothing more of it is read
 * and a search does not walk into it. Search walks the same tree, bounded. What it collected is
 * checked once more by {@link TagRequests} before it is answered.
 */
public final class TagBrowser {

    /** One row in the browser. */
    public record Node(String path, String name, boolean folder, boolean hasChildren, TagInfo info) {
        JsonObject toJson() {
            JsonObject o = new JsonObject();
            o.addProperty("path", path);
            o.addProperty("name", name);
            o.addProperty("folder", folder);
            o.addProperty("hasChildren", hasChildren);
            if (info != null) {
                o.add("info", info.toJson());
            }
            return o;
        }
    }

    public static final int MAX_CHILDREN = 2000;
    public static final int SEARCH_MAX_NODES = 20_000;
    public static final int SEARCH_MAX_RESULTS = 200;

    private final TagManager tags;
    private final Supplier<List<String>> providers;
    private final PathRules rules;
    private final TagInfoReader infos;
    private final TagAccess.Clearance clearance;
    private final TagAccess access;

    public TagBrowser(TagManager tags, Supplier<List<String>> providers, PathRules rules, TagInfoReader infos,
            TagAccess access, TagAccess.Clearance clearance) {
        this.tags = tags;
        this.providers = providers;
        this.rules = rules;
        this.infos = infos;
        this.clearance = clearance;
        this.access = access;
    }

    /** The top of the browser: the browse roots, or every tag provider but [System]. */
    public List<Node> roots() {
        List<Node> out = new ArrayList<>();
        if (rules.restrictsRoots()) {
            for (TagRef r : rules.roots()) {
                out.add(new Node(r.full(), r.parts().isEmpty() ? r.provider() : r.full(), true, true, null));
            }
        } else {
            for (String p : providers.get()) {
                if (rules.allowsProvider(p)) {
                    out.add(new Node("[" + p + "]", p, true, true, null));
                }
            }
        }
        return out;
    }

    /** A folder's children as shown: at most a number of them, and whether there were more. */
    public record Listing(List<Node> items, boolean truncated) {}

    /**
     * Children of a folder the rules allow browsing: the first {@link #MAX_CHILDREN} by name, folders
     * first, each tag with its history settings as read from it now (see {@link TagInfoReader#histories}).
     */
    public Listing children(String path) throws Exception {
        return children(path, MAX_CHILDREN, BROWSE_WAIT_MS, true);
    }

    /** Longest wait for one folder's children. */
    static final long BROWSE_WAIT_MS = 30_000;
    /** Longest a search walks before it answers with what it found. */
    public static final long SEARCH_TIMEOUT_MS = 30_000;

    /**
     * Children of a folder the rules allow browsing, at most {@code max} (folders first, each by
     * name), waited for at most {@code waitMs}. With {@code freshHistory} each tag's history settings
     * are read from it now; without, they may come from the cache (a search, which reads them again
     * for its hits only).
     */
    Listing children(String path, int max, long waitMs, boolean freshHistory) throws Exception {
        TagRef folder = PathRules.parse(path).orElseThrow(() -> new Errors.Invalid("Not a tag path: " + path));
        if (!rules.allowsBrowse(folder) || !rules.allowsProvider(folder.provider())) {
            throw new Errors.Refused("This folder is outside the tags this chart may use.");
        }
        long until = System.currentTimeMillis() + Math.max(1, waitMs);
        Results<NodeDescription> res = tags.browseAsync(TagPathParser.parse(folder.full()), BrowseFilter.NONE,
            clearance.context()).get(Math.max(1, waitMs), TimeUnit.MILLISECONDS);
        if (res.getResultQuality() != null && res.getResultQuality().isNotGood()) {
            throw new Errors.Told("Browse failed: " + res.getResultQuality());
        }
        List<Node> folders = new ArrayList<>();
        List<NodeDescription> leaves = new ArrayList<>();
        List<NodeDescription> found = new ArrayList<>();
        List<TagRef> refs = new ArrayList<>();
        for (NodeDescription d : res.getResults()) {
            TagObjectType type = d.getObjectType();
            TagRef ref = type == TagObjectType.Property || type == TagObjectType.UdtType ? null : child(folder, d.getName());
            if (ref != null && rules.allowsBrowse(ref)) {
                found.add(d);
                refs.add(ref);
            }
        }
        // (What the session's security levels may not read is left out: one read for the folder's children.)
        Map<String, String> refused = access.unreadable(refs, clearance, until);
        for (NodeDescription d : found) {
            TagObjectType type = d.getObjectType();
            if (type == TagObjectType.Property || type == TagObjectType.UdtType) {
                continue;
            }
            TagRef ref = child(folder, d.getName());
            if (ref == null || refused.containsKey(TagAccess.key(ref))) {
                continue;
            }
            boolean isFolder = type == TagObjectType.Folder || type == TagObjectType.UdtInstance
                || type == TagObjectType.Provider || (type != TagObjectType.AtomicTag && d.hasChildren());
            if (isFolder) {
                if (rules.allowsBrowse(ref)) {
                    folders.add(new Node(ref.full(), d.getName(), true, d.hasChildren(), null));
                }
            } else if (rules.allowsTag(ref)) {
                leaves.add(d);
            }
        }
        // (Sorted before the cut, so the first ones by name are shown, never an arbitrary part.)
        folders.sort((a, b) -> a.name().compareToIgnoreCase(b.name()));
        leaves.sort((a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        boolean truncated = folders.size() + leaves.size() > max;
        List<Node> out = new ArrayList<>(folders.subList(0, Math.min(folders.size(), max)));
        out.addAll(describe(folder, leaves.subList(0, Math.min(leaves.size(), Math.max(0, max - out.size()))),
            freshHistory ? System.currentTimeMillis() + Math.max(1, waitMs) : 0));
        return new Listing(out, truncated);
    }

    /**
     * Whether the rules show this node: a folder they allow browsing, a tag inside the roots whose
     * historian (when it stores history) they allow, and that stores history where they hide tags
     * without ({@link TagInfoReader.History#listedBy}). Reads nothing: for the check of what was read
     * against the rules in force when the answer goes out.
     */
    public static boolean shown(PathRules rules, Node n) {
        TagRef ref = PathRules.parse(n.path()).orElse(null);
        if (ref == null) {
            return false;
        }
        if (n.folder()) {
            return rules.allowsBrowse(ref) && rules.allowsProvider(ref.provider());
        }
        TagInfo i = n.info();
        return rules.allowsTag(ref) && (i == null || i.history().listedBy(rules));
    }

    /**
     * The tags as rows with their info, those whose historian the rules do not allow left out (and those
     * without history, where the rules hide them). With a
     * {@code freshUntil} (not 0) their history settings are read from the tags now, waited for until
     * then, and replace the cached ones.
     */
    private List<Node> describe(TagRef folder, List<NodeDescription> leaves, long freshUntil) throws Exception {
        List<TagRef> refs = new ArrayList<>();
        for (NodeDescription d : leaves) {
            refs.add(child(folder, d.getName()));
        }
        Map<String, TagInfo> info = infos.readAll(refs);
        if (freshUntil != 0) {
            info = withHistories(info, refs, freshUntil);
        }
        List<Node> out = new ArrayList<>();
        for (TagRef r : refs) {
            TagInfo i = info.get(TagAccess.key(r));
            if (i != null && !i.history().listedBy(rules)) {
                continue;
            }
            out.add(new Node(r.full(), r.name(), false, false, i));
        }
        out.sort((a, b) -> a.name().compareToIgnoreCase(b.name()));
        return out;
    }

    /** The infos with each tag's history settings as read from it now. */
    private Map<String, TagInfo> withHistories(Map<String, TagInfo> info, List<TagRef> refs, long until)
            throws Exception {
        Map<String, TagInfoReader.History> now = infos.histories(refs, until);
        Map<String, TagInfo> out = new LinkedHashMap<>();
        info.forEach((k, i) -> {
            TagInfoReader.History h = now.get(k);
            out.put(k, h == null ? i : i.withHistory(h));
        });
        return out;
    }

    /** What a search found: its hits (at most {@link #SEARCH_MAX_RESULTS}), whether it saw every tag, and whether it ran out of time. */
    public record Found(List<Node> hits, boolean complete, boolean timedOut) {
        /** Only the hits the rules show (see {@link #shown}). */
        public Found shownBy(PathRules rules) {
            return new Found(hits.stream().filter(n -> shown(rules, n)).toList(), complete, timedOut);
        }

        public JsonObject toJson() {
            JsonObject out = new JsonObject();
            out.add("items", TagBrowser.toJson(hits));
            out.addProperty("complete", complete);
            if (timedOut) {
                out.addProperty("timedOut", true);
            }
            return out;
        }
    }

    /**
     * Tags whose name, path or friendly name contains every word of the query, under the
     * browse roots. Walks at most {@link #SEARCH_MAX_NODES} nodes, and at most until
     * {@code deadline}: then it answers with what it found ({@code complete} false,
     * {@code timedOut} true). Once {@code replaced} says so (a newer search of the chart came) it
     * stops at once ({@link Replaced}).
     */
    public Found find(String query, BooleanSupplier replaced, long deadline) throws Exception {
        String[] words = query == null ? new String[0] : query.toLowerCase(Locale.ROOT).trim().split("\\s+");
        if (words.length == 0 || words[0].isEmpty()) {
            return new Found(List.of(), true, false);
        }
        Deque<String> todo = new ArrayDeque<>();
        roots().forEach(n -> todo.add(n.path()));
        int visited = 0;
        List<Node> hits = new ArrayList<>();
        boolean complete = true;
        boolean timedOut = false;
        while (!todo.isEmpty()) {
            if (replaced.getAsBoolean()) {
                throw new Replaced();
            }
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) {
                timedOut = true;
                complete = false;
                break;
            }
            String folder = todo.poll();
            List<Node> kids;
            try {
                // (A folder is searched as far as the search goes, not only the part a folder shows;
                // one cut there was not searched whole.)
                Listing l = children(folder, Math.max(1, SEARCH_MAX_NODES - visited), Math.min(BROWSE_WAIT_MS, left), false);
                kids = l.items();
                if (l.truncated()) {
                    complete = false;
                }
            } catch (TimeoutException e) {
                timedOut = System.currentTimeMillis() >= deadline;
                complete = false;
                if (timedOut) {
                    break;
                }
                continue;
            } catch (Exception e) {
                // (A folder that could not be browsed: what it holds was not searched.)
                complete = false;
                continue;
            }
            for (Node n : kids) {
                visited++;
                if (n.folder()) {
                    todo.add(n.path());
                } else if (matches(n, words)) {
                    hits.add(n);
                }
            }
            if (visited >= SEARCH_MAX_NODES || hits.size() >= SEARCH_MAX_RESULTS) {
                complete = complete && todo.isEmpty();
                break;
            }
        }
        List<Node> found = fresh(hits.stream().limit(SEARCH_MAX_RESULTS).toList(), deadline);
        return new Found(found, complete && hits.size() < SEARCH_MAX_RESULTS, timedOut);
    }

    /** Longest the hits of a search that ran out of time still wait for their history settings. */
    static final long HITS_WAIT_MS = 5_000;

    /**
     * The hits with each tag's history settings as read from it now (the walk may have read them from
     * the cache), those whose historian the rules do not allow left out (and those without history,
     * where the rules hide them).
     */
    private List<Node> fresh(List<Node> hits, long deadline) throws Exception {
        if (hits.isEmpty()) {
            return hits;
        }
        List<TagRef> refs = new ArrayList<>();
        for (Node n : hits) {
            refs.add(PathRules.parse(n.path()).orElseThrow());
        }
        Map<String, TagInfoReader.History> now = infos.histories(refs,
            Math.max(deadline, System.currentTimeMillis() + HITS_WAIT_MS));
        List<Node> out = new ArrayList<>();
        for (int k = 0; k < hits.size(); k++) {
            Node n = hits.get(k);
            TagInfoReader.History h = now.get(TagAccess.key(refs.get(k)));
            if (h != null && h.listedBy(rules)) {
                out.add(new Node(n.path(), n.name(), n.folder(), n.hasChildren(), n.info() == null ? null : n.info().withHistory(h)));
            }
        }
        return out;
    }

    /** A search a newer one of the same chart replaced. */
    public static final class Replaced extends RuntimeException {
        Replaced() {
            super("A newer search replaced this one.", null, false, false);
        }
    }

    static boolean matches(Node n, String[] words) {
        String hay = (n.path() + " " + (n.info() == null ? "" : n.info().friendlyName() + " " + n.info().description()))
            .toLowerCase(Locale.ROOT);
        for (String w : words) {
            if (!hay.contains(w)) {
                return false;
            }
        }
        return true;
    }

    private static TagRef child(TagRef folder, String name) {
        return PathRules.parse(folder.full() + (folder.parts().isEmpty() ? "" : "/") + name).orElse(null);
    }

    public static JsonArray toJson(List<Node> nodes) {
        JsonArray a = new JsonArray();
        nodes.forEach(n -> a.add(n.toJson()));
        return a;
    }
}
