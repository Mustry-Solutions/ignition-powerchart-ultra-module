package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Supplier;
import java.util.concurrent.TimeUnit;

import com.inductiveautomation.ignition.common.browsing.BrowseFilter;
import com.inductiveautomation.ignition.common.browsing.Results;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.tags.browsing.NodeDescription;
import com.inductiveautomation.ignition.common.tags.config.types.TagObjectType;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * The tag browser behind the side panel: folders and tags under the configuration's
 * browse roots, through the session's tag manager. Search walks the same tree, bounded.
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

    public TagBrowser(TagManager tags, Supplier<List<String>> providers, PathRules rules, TagInfoReader infos) {
        this.tags = tags;
        this.providers = providers;
        this.rules = rules;
        this.infos = infos;
    }

    /** The top of the browser: the browse roots, or every tag provider. */
    public List<Node> roots() {
        List<Node> out = new ArrayList<>();
        if (rules.restrictsRoots()) {
            for (TagRef r : rules.roots()) {
                out.add(new Node(r.full(), r.parts().isEmpty() ? r.provider() : r.full(), true, true, null));
            }
        } else {
            for (String p : providers.get()) {
                if (!p.equalsIgnoreCase("System")) {
                    out.add(new Node("[" + p + "]", p, true, true, null));
                }
            }
        }
        return out;
    }

    /** A folder's children as shown: at most a number of them, and whether there were more. */
    public record Listing(List<Node> items, boolean truncated) {}

    /** Children of a folder the rules allow browsing: the first {@link #MAX_CHILDREN} by name, folders first. */
    public Listing children(String path) throws Exception {
        return children(path, MAX_CHILDREN, BROWSE_WAIT_MS);
    }

    /** Longest wait for one folder's children. */
    static final long BROWSE_WAIT_MS = 30_000;
    /** Longest a search walks before it answers with what it found. */
    public static final long SEARCH_TIMEOUT_MS = 30_000;

    /**
     * Children of a folder the rules allow browsing, at most {@code max} (folders first, each by
     * name), waited for at most {@code waitMs}.
     */
    Listing children(String path, int max, long waitMs) throws Exception {
        TagRef folder = PathRules.parse(path).orElseThrow(() -> new Errors.Invalid("Not a tag path: " + path));
        if (!rules.allowsBrowse(folder) || !rules.allowsProvider(folder.provider())) {
            throw new SecurityException("This folder is outside the tags this chart may use.");
        }
        Results<NodeDescription> res = tags.browseAsync(TagPathParser.parse(folder.full()), BrowseFilter.NONE)
            .get(Math.max(1, waitMs), TimeUnit.MILLISECONDS);
        if (res.getResultQuality() != null && res.getResultQuality().isNotGood()) {
            throw new Errors.Told("Browse failed: " + res.getResultQuality());
        }
        List<Node> folders = new ArrayList<>();
        List<NodeDescription> leaves = new ArrayList<>();
        for (NodeDescription d : res.getResults()) {
            TagObjectType type = d.getObjectType();
            if (type == TagObjectType.Property || type == TagObjectType.UdtType) {
                continue;
            }
            TagRef ref = child(folder, d.getName());
            if (ref == null) {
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
        out.addAll(describe(folder, leaves.subList(0, Math.min(leaves.size(), Math.max(0, max - out.size())))));
        return new Listing(out, truncated);
    }

    /**
     * Whether the rules show this node: a folder they allow browsing, a tag inside the roots whose
     * historian (when it stores history) they allow. Reads nothing: for the check of what was read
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
        return rules.allowsTag(ref) && (i == null || !i.historyEnabled() || rules.allowsHistorian(i.historyProvider()));
    }

    private List<Node> describe(TagRef folder, List<NodeDescription> leaves) throws Exception {
        List<TagRef> refs = new ArrayList<>();
        for (NodeDescription d : leaves) {
            refs.add(child(folder, d.getName()));
        }
        Map<String, TagInfo> info = infos.readAll(refs);
        List<Node> out = new ArrayList<>();
        for (TagRef r : refs) {
            TagInfo i = info.get(r.full().toLowerCase(Locale.ROOT));
            if (i != null && !rules.allowsHistorian(i.historyProvider()) && i.historyEnabled()) {
                continue;
            }
            out.add(new Node(r.full(), r.name(), false, false, i));
        }
        out.sort((a, b) -> a.name().compareToIgnoreCase(b.name()));
        return out;
    }

    /**
     * Tags whose name, path or friendly name contains every word of the query, under the
     * browse roots. Walks at most {@link #SEARCH_MAX_NODES} nodes, and at most until
     * {@code deadline}: then it answers with what it found ({@code complete} false,
     * {@code timedOut} true). Once {@code replaced} says so (a newer search of the chart came) it
     * stops at once, answered with nothing. (The gateway searches through {@link #find}; tests
     * read the answer here.)
     */
    JsonObject search(String query, java.util.function.BooleanSupplier replaced, long deadline) throws Exception {
        return find(query, replaced, deadline).toJson();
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

    /** As {@link #search}, before it is put into an answer. */
    public Found find(String query, java.util.function.BooleanSupplier replaced, long deadline) throws Exception {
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
                // (A folder is searched as far as the search goes, not only the part a folder shows.)
                kids = children(folder, Math.max(1, SEARCH_MAX_NODES - visited), Math.min(BROWSE_WAIT_MS, left)).items();
            } catch (java.util.concurrent.TimeoutException e) {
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
                complete = todo.isEmpty();
                break;
            }
        }
        return new Found(hits.stream().limit(SEARCH_MAX_RESULTS).toList(), complete && hits.size() < SEARCH_MAX_RESULTS,
            timedOut);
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
