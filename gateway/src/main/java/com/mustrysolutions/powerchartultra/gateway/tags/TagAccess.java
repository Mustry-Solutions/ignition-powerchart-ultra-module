package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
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
 * <p>A read is granted only when the tag's provider verifiably answered under those levels. The
 * read asks the tag's name ({@link #PROBE}), which the provider answers from the tag's
 * configuration, never its value: a value can be bad for reasons of its own (a device down gives
 * {@code Bad_NotConnected} on a local tag whose provider answered fine). So, of the name read
 * (8.3.6, measured): Good grants; {@code Bad_AccessDenied} refuses; {@code Bad_NotFound} (no
 * such tag, or no such provider) is no refusal, since the tag has no permissions to refuse by
 * and its stored history may outlive it; anything else (a remote provider down answers
 * {@code Bad_NotConnected} for every path, a missing answer, another quality) means the provider
 * could not establish the permission, and refuses with why ({@link #undecided}).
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

    /**
     * The property a permission read asks of each tag: its name, which every tag (and folder) has
     * and its provider answers from the tag's configuration, so its quality says only what the
     * provider made of the read's security levels.
     */
    static final String PROBE = "name";

    private final TagManager tags;

    public TagAccess(TagManager tags) {
        this.tags = tags;
    }

    /**
     * Of these tags, the ones {@code clearance} may not read, by lower-case full path ({@link #key}),
     * each with what the browser is told why: read from the tags now (one read), waited for until
     * {@code deadline} at most (a {@link java.util.concurrent.TimeoutException} past it). A tag
     * that does not exist is not refused: it has no permissions to refuse by, and its stored
     * history may outlive it. A tag whose provider could not establish the permission is.
     */
    public Map<String, String> unreadable(List<TagRef> refs, Clearance clearance, long deadline) throws Exception {
        long left = deadline == Long.MAX_VALUE ? WAIT_MS : deadline - System.currentTimeMillis();
        return unreadableAsync(refs, clearance).get(Math.max(1, Math.min(WAIT_MS, left)), TimeUnit.MILLISECONDS);
    }

    /**
     * As {@link #unreadable}, without waiting: the same one read, answered when the tags answer.
     * Nothing here bounds the wait; the caller does ({@link CompletableFuture#orTimeout}).
     */
    public CompletableFuture<Map<String, String>> unreadableAsync(List<TagRef> refs, Clearance clearance) {
        if (refs.isEmpty()) {
            return CompletableFuture.completedFuture(new HashMap<>());
        }
        List<TagPath> paths = new ArrayList<>();
        try {
            for (TagRef r : refs) {
                paths.add(TagPathParser.parse(r.full() + "." + PROBE));
            }
            return tags.readAsync(paths, clearance.context()).thenApply(values -> {
                Map<String, String> out = new HashMap<>();
                for (int i = 0; i < refs.size(); i++) {
                    // (An answer missing for a tag counts as refused: never read past what was checked.)
                    String why = refusalOf(refs.get(i), values == null || i >= values.size() ? null : values.get(i));
                    if (why != null) {
                        out.put(key(refs.get(i)), why);
                    }
                }
                return out;
            });
        } catch (Exception e) {
            return CompletableFuture.failedFuture(e);
        }
    }

    /**
     * What the session is told of a tag whose name read ({@link #PROBE}) answered {@code qv} under
     * its levels; null when it may read the tag: the provider answered (Good), or the tag is not
     * there ({@code Bad_NotFound}).
     */
    static String refusalOf(TagRef tag, QualifiedValue qv) {
        QualityCode q = qv == null ? null : qv.getQuality();
        if (q == null) {
            return undecided(tag.full(), "no answer");
        }
        if (q.isGood() || q.is(QualityCode.Bad_NotFound)) {
            return null;
        }
        if (refused(q)) {
            return refusal(tag.full());
        }
        return undecided(tag.full(), q.getName());
    }

    /**
     * Whether a value is the platform's refusal of a read: {@code Bad_AccessDenied} or
     * {@code Bad_Unauthorized}, of the tag or of its provider, the same refusals as
     * {@link #refusalOf}. (Of a subscribed value: there a bad value is a value, and a refusal is this.)
     */
    public static boolean denied(QualifiedValue qv) {
        QualityCode q = qv == null ? null : qv.getQuality();
        return q == null || refused(q);
    }

    /**
     * Whether a property read's quality says its provider could not answer it (a remote provider
     * down: {@code Bad_NotConnected}, and the like): not Good, not {@code Bad_NotFound}, not a
     * refusal. A property the provider answers from the tag's configuration is Good whatever the
     * tag's value is (see AGENTS.md).
     */
    public static boolean unanswered(QualityCode q) {
        return !q.isGood() && !q.is(QualityCode.Bad_NotFound) && !refused(q);
    }

    /** The platform's refusal of a read under the session's levels. */
    private static boolean refused(QualityCode q) {
        return q.is(QualityCode.Bad_AccessDenied) || q.is(QualityCode.Bad_Unauthorized);
    }

    /** What the browser is told of a tag it may not read: the path it sent, never anything read from the tag. */
    public static String refusal(String path) {
        return "Your security levels do not allow reading this tag: " + path;
    }

    /**
     * What the browser is told of a tag whose provider could not establish whether the session's
     * levels may read it (a remote provider down, say): the path it sent and the quality's name
     * only, never the provider's own text, which can name another gateway.
     */
    public static String undecided(String path, String quality) {
        return UNDECIDED + quality + "), so it is not read. Try again once the provider is available: " + path;
    }

    /**
     * What the browser is told of a tag whose provider could not say which historian keeps its history
     * (a remote provider down, say), so its read cannot be checked against the allowed historians.
     */
    public static String historianUndecided(String path) {
        return "The tag provider could not say which historian keeps this tag's history, so it is not read. "
            + "Try again once the provider is available: " + path;
    }

    private static final String UNDECIDED = "The tag provider could not say whether your security levels allow reading this tag (";

    /** Whether a refusal of {@link #unreadable} is {@link #undecided}: its provider could not say. */
    public static boolean isUndecided(String why) {
        return why.startsWith(UNDECIDED);
    }

    /**
     * A tag's key in what the tag reads answer ({@link #unreadable}, {@link TagInfoReader}'s maps):
     * its full path in lower case.
     */
    public static String key(TagRef t) {
        return t.full().toLowerCase(Locale.ROOT);
    }
}
