package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

import com.google.common.collect.ImmutableSet;
import com.inductiveautomation.ignition.common.auth.security.level.SecurityLevelConfig;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.tags.model.SecurityContext;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * Whether a session may read tags, by the tags' own read permissions in Ignition: the platform's
 * own check, asked through a tag read under the session's security levels. A tag the levels may
 * not read answers {@code Bad_AccessDenied}, its value and every property alike (8.3.6).
 *
 * <p>The module's other tag reads (a tag's settings, its historian) and every historian read are
 * made as the gateway, so this is the one place a tag's read permissions decide: history, bars,
 * export pages, notes, alarms, browse, search, tag info and live values all ask it, before they
 * read and again before what they read goes out.
 */
public final class TagAccess {

    /** The security levels a session holds at one moment, as Perspective gives them (roles, zones, Authenticated, Public). */
    public record Clearance(ImmutableSet<SecurityLevelConfig> levels) {
        /** No security levels at all: what the platform's own reads without a context use. */
        public static final Clearance NONE = new Clearance(ImmutableSet.of());

        public static Clearance of(Collection<SecurityLevelConfig> levels) {
            return levels == null ? NONE : new Clearance(ImmutableSet.copyOf(levels));
        }

        /** The context a tag read, browse or subscription under these levels takes. */
        public SecurityContext context() {
            return SecurityContext.fromSecurityLevels(levels);
        }
    }

    /** Longest wait for one permission read. */
    static final long WAIT_MS = 30_000;

    private final TagManager tags;

    public TagAccess(TagManager tags) {
        this.tags = tags;
    }

    /**
     * Of these tags, the ones {@code clearance} may not read, by lower-case full path: read from
     * the tags now (one read), waited for until {@code deadline} at most (a
     * {@link java.util.concurrent.TimeoutException} past it). A tag that does not exist is not
     * refused: it has no permissions to refuse by, and its stored history may outlive it.
     */
    public Set<String> unreadable(List<TagRef> refs, Clearance clearance, long deadline) throws Exception {
        long left = deadline == Long.MAX_VALUE ? WAIT_MS : deadline - System.currentTimeMillis();
        return unreadableAsync(refs, clearance).get(Math.max(1, Math.min(WAIT_MS, left)), TimeUnit.MILLISECONDS);
    }

    /**
     * As {@link #unreadable}, without waiting: the same one read, answered when the tags answer.
     * Nothing here bounds the wait; the caller does ({@link CompletableFuture#orTimeout}).
     */
    public CompletableFuture<Set<String>> unreadableAsync(List<TagRef> refs, Clearance clearance) {
        if (refs.isEmpty()) {
            return CompletableFuture.completedFuture(new HashSet<>());
        }
        List<TagPath> paths = new ArrayList<>();
        try {
            for (TagRef r : refs) {
                paths.add(TagPathParser.parse(r.full()));
            }
            return tags.readAsync(paths, clearance.context()).thenApply(values -> {
                Set<String> out = new HashSet<>();
                for (int i = 0; i < refs.size(); i++) {
                    // (An answer missing for a tag counts as refused: never read past what was checked.)
                    if (values == null || i >= values.size() || denied(values.get(i))) {
                        out.add(key(refs.get(i)));
                    }
                }
                return out;
            });
        } catch (Exception e) {
            return CompletableFuture.failedFuture(e);
        }
    }

    /** Whether a value is the platform's refusal of a read: {@code Bad_AccessDenied}, of the tag or of its provider. */
    public static boolean denied(QualifiedValue qv) {
        return qv == null || qv.getQuality() == null || qv.getQuality().is(QualityCode.Bad_AccessDenied);
    }

    /** What the browser is told of a tag it may not read: the path it sent, never anything read from the tag. */
    public static String refusal(String path) {
        return "Your security levels do not allow reading this tag: " + path;
    }

    /**
     * A tag's key in what the tag reads answer ({@link #unreadable}, {@link TagInfoReader}'s maps):
     * its full path in lower case.
     */
    public static String key(TagRef t) {
        return t.full().toLowerCase(Locale.ROOT);
    }
}
