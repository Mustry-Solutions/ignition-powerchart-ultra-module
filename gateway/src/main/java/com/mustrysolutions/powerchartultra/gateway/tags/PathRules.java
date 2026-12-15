package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Which tag paths a configuration lets a chart browse, read and subscribe to. Every path
 * a session sends is checked here on the gateway, so a typed or edited URL cannot reach a
 * tag outside the browse roots, an excluded path, or a historian that is not allowed.
 *
 * <p>Paths are absolute ({@code [provider]folder/tag}), compared case-insensitively as
 * Ignition does. Indirection, relative parts and property references are refused.
 */
public final class PathRules {

    /** A parsed absolute tag path: provider and the parts below it. */
    public record TagRef(String provider, List<String> parts) {
        public String path() {
            return String.join("/", parts);
        }

        public String full() {
            return "[" + provider + "]" + path();
        }

        public String name() {
            return parts.isEmpty() ? provider : parts.get(parts.size() - 1);
        }

        boolean under(TagRef root) {
            if (!provider.equalsIgnoreCase(root.provider) || parts.size() < root.parts.size()) {
                return false;
            }
            for (int i = 0; i < root.parts.size(); i++) {
                if (!parts.get(i).equalsIgnoreCase(root.parts.get(i))) {
                    return false;
                }
            }
            return true;
        }

        /** Whether this is a folder above the root, on the way down to it. */
        boolean above(TagRef root) {
            if (!provider.equalsIgnoreCase(root.provider) || parts.size() >= root.parts.size()) {
                return false;
            }
            for (int i = 0; i < parts.size(); i++) {
                if (!parts.get(i).equalsIgnoreCase(root.parts.get(i))) {
                    return false;
                }
            }
            return true;
        }
    }

    public static final int MAX_PATH = 1000;

    private static final Pattern FULL = Pattern.compile("\\[([^\\[\\]]+)\\](.*)");
    /**
     * What no folder or tag name holds. Ignition's tag names match
     * {@code [\p{L}\d_][\p{L}\d_() '\-:]*} (8.3.6, {@code TagUtilities}), so a wildcard ({@code *},
     * {@code ?}, {@code %}) is never part of one: refused, since a path is also a pattern where it
     * reaches the alarm journal ({@code source LIKE}). ({@code _} is in real names and stays.)
     */
    private static final Pattern BAD_PART = Pattern.compile("[{}\\[\\]\\.*?%]");

    private final List<TagRef> roots;
    private final List<TagRef> excluded;
    private final boolean restrictsRoots;
    private final List<String> historians;
    private final boolean hidesTagsWithoutHistory;

    public PathRules(List<String> browseRoots, List<String> historianProviders) {
        this(browseRoots, historianProviders, List.of());
    }

    public PathRules(List<String> browseRoots, List<String> historianProviders, List<String> excludedTagPaths) {
        this(browseRoots, historianProviders, excludedTagPaths, false);
    }

    public PathRules(List<String> browseRoots, List<String> historianProviders, List<String> excludedTagPaths,
            boolean hideTagsWithoutHistory) {
        this.excluded = excludedTagPaths == null ? List.of()
            : excludedTagPaths.stream().map(PathRules::parseExcludedPath).toList();
        List<TagRef> configured = browseRoots == null ? List.of()
            : browseRoots.stream().map(PathRules::parseRoot).toList();
        this.restrictsRoots = !configured.isEmpty();
        this.roots = configured.stream().filter(root -> !excludes(root)).toList();
        this.historians = historianProviders == null ? List.of() : List.copyOf(historianProviders);
        this.hidesTagsWithoutHistory = hideTagsWithoutHistory;
    }

    private PathRules(PathRules rules, boolean hideTagsWithoutHistory) {
        this.excluded = rules.excluded;
        this.restrictsRoots = rules.restrictsRoots;
        this.roots = rules.roots;
        this.historians = rules.historians;
        this.hidesTagsWithoutHistory = hideTagsWithoutHistory;
    }

    /**
     * Whether the tag browser and search leave out tags that store no history. Only what they list:
     * such a tag stays readable within the roots (a pen on a chart, a link, live values).
     */
    public boolean hidesTagsWithoutHistory() {
        return hidesTagsWithoutHistory;
    }

    /**
     * These rules with a chart's own choice of whether the tag browser and search leave out tags
     * that store no history (its {@code hideTagsWithoutHistory} prop); null: the configuration's.
     * Either way, since it changes only what they list ({@link #hidesTagsWithoutHistory}); every
     * other rule stays the configuration's.
     */
    public PathRules hidingTagsWithoutHistory(Boolean hide) {
        return hide == null || hide == hidesTagsWithoutHistory ? this : new PathRules(this, hide);
    }

    public List<TagRef> roots() {
        return roots;
    }

    public boolean restrictsRoots() {
        return restrictsRoots;
    }

    /** Parses a configured browse root; throws for a value a person must correct. */
    public static TagRef parseRoot(String root) {
        return parse(root).orElseThrow(() -> new IllegalArgumentException(
            "Browse root must be an absolute tag path such as [default]Plant: '" + root + "'"));
    }

    /** Parses an excluded provider, folder or tag. */
    public static TagRef parseExcludedPath(String path) {
        return parse(path).orElseThrow(() -> new IllegalArgumentException(
            "Excluded tag path must be an absolute tag path such as [default]Plant/Diagnostics: '" + path + "'"));
    }

    /** Parses an absolute tag path, or empty when it is not one this module accepts. */
    public static Optional<TagRef> parse(String path) {
        if (path == null) {
            return Optional.empty();
        }
        String p = path.trim();
        if (p.isEmpty() || p.length() > MAX_PATH) {
            return Optional.empty();
        }
        Matcher m = FULL.matcher(p);
        if (!m.matches()) {
            return Optional.empty();
        }
        String provider = m.group(1).trim();
        // (A ":" makes the bracket another kind of path: [gw:System] names the System provider of
        // another gateway, so it would pass a check of the provider's name. A provider is a
        // resource, whose name holds no "*" or "?" (8.3.6, ResourceUtil); "%" it may.)
        if (provider.isEmpty() || provider.startsWith("~") || provider.startsWith(".")
                || provider.contains("/") || provider.contains("{") || provider.contains(":")
                || provider.contains("*") || provider.contains("?")) {
            return Optional.empty();
        }
        List<String> parts = new ArrayList<>();
        String rest = m.group(2);
        if (!rest.isEmpty()) {
            for (String part : rest.split("/", -1)) {
                String s = part.trim();
                if (s.isEmpty() || BAD_PART.matcher(s).find()) {
                    return Optional.empty();
                }
                parts.add(s);
            }
        }
        return Optional.of(new TagRef(provider, List.copyOf(parts)));
    }

    /**
     * Whether a pen may read this tag (its historian is checked separately). With no roots, every
     * provider but {@code [System]} (the gateway's own tags, which the browser does not show
     * either): a root under it allows those.
     */
    public boolean allowsTag(TagRef tag) {
        if (tag.parts().isEmpty() || excludes(tag)) {
            return false;
        }
        return restrictsRoots ? roots.stream().anyMatch(tag::under) : !system(tag.provider());
    }

    /** The gateway's own tag provider. */
    static boolean system(String provider) {
        return "System".equalsIgnoreCase(provider);
    }

    public Optional<TagRef> allowedTag(String path) {
        return parse(path).filter(this::allowsTag);
    }

    /** Whether the browser may list this folder: inside a root, or on the way down to one. */
    public boolean allowsBrowse(TagRef folder) {
        if (excludes(folder)) {
            return false;
        }
        return restrictsRoots ? roots.stream().anyMatch(r -> folder.under(r) || folder.above(r)) : !system(folder.provider());
    }

    /** Whether a tag provider is visible at the top of the browser. */
    public boolean allowsProvider(String provider) {
        return allowsBrowse(new TagRef(provider, List.of()));
    }

    private boolean excludes(TagRef path) {
        // Ignition exposes UDT definitions under this reserved provider-root folder.
        return (!path.parts().isEmpty() && "_types_".equalsIgnoreCase(path.parts().get(0)))
            || excluded.stream().anyMatch(path::under);
    }

    /**
     * Whether data from this historian may be read. A blank provider (the tag's history
     * provider is not known) passes only when no historians are configured.
     */
    public boolean allowsHistorian(String historian) {
        if (historians.isEmpty()) {
            return true;
        }
        if (historian == null || historian.isBlank()) {
            return false;
        }
        String h = historian.trim().toLowerCase(Locale.ROOT);
        return historians.stream().anyMatch(a -> a.toLowerCase(Locale.ROOT).equals(h));
    }

    public List<String> historians() {
        return historians;
    }
}
