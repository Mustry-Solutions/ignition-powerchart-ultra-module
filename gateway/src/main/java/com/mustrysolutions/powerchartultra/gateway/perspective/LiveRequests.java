package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.LiveFeed;
import com.mustrysolutions.powerchartultra.gateway.perspective.ConfigSelection.Selection;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/**
 * A {@code live} request from arrival to subscription: the pens' tags inside the configuration's
 * roots (the allowed historians only govern history), then readable under the session's security
 * levels by their own read permissions: one read, waited for by no thread, until the request's
 * deadline. Once it answers, the selection, the configuration (its roots and pen limit) and the
 * session's levels are asked again ({@link Authorization}) right before the subscription is made;
 * levels that changed meanwhile are read under again. So a tag provider slow to answer holds no
 * request thread. Each value is checked again as it comes and before each batch, see
 * {@link LiveFeed}.
 */
final class LiveRequests {

    /** The session's read permissions of tags (see {@link TagAccess#unreadableAsync}). */
    interface Permissions {
        CompletableFuture<Set<String>> unreadable(List<TagRef> tags, Clearance clearance);
    }

    /** The chart's live feed (see {@link LiveFeed#set(Map, long, long, String)}). */
    interface Feed {
        boolean set(Map<String, TagRef> pens, long intervalMs, long gen, String loadId);
    }

    private final Authorization authorization;
    private final Permissions permissions;
    private final Executor executor;
    private final Feed feed;

    /** @param executor where the subscription is made once the permission read answered (it never blocks) */
    LiveRequests(Authorization authorization, Permissions permissions, Executor executor, Feed feed) {
        this.authorization = authorization;
        this.permissions = permissions;
        this.executor = executor;
        this.feed = feed;
    }

    /**
     * Subscribes these pens (key to tag path) for one generation of one load, answered as
     * {@code {gen, applied, subscribed, refused}} by {@code deadline}.
     */
    CompletableFuture<JsonObject> subscribe(Selection sel, Map<String, String> pens, long gen, long intervalMs,
            String loadId, long deadline) throws Exception {
        Configurations.Active act = authorization.now(sel).active();
        limit(pens, act);
        return checked(sel, pens, act, gen, intervalMs, loadId, deadline);
    }

    private CompletableFuture<JsonObject> checked(Selection sel, Map<String, String> pens, Configurations.Active act,
            long gen, long intervalMs, String loadId, long deadline) {
        Map<String, TagRef> inside = inside(pens, act, null);
        Clearance levels = authorization.clearance();
        long left = deadline - System.currentTimeMillis();
        if (left <= 0) {
            return CompletableFuture.failedFuture(new HistoryService.TimedOut(TOO_LATE));
        }
        CompletableFuture<Set<String>> read;
        try {
            read = permissions.unreadable(new ArrayList<>(inside.values()), levels);
        } catch (RuntimeException e) {
            read = CompletableFuture.failedFuture(e);
        }
        return read.orTimeout(left, TimeUnit.MILLISECONDS)
            .exceptionallyCompose(e -> CompletableFuture.failedFuture(unwrap(e) instanceof TimeoutException
                ? new HistoryService.TimedOut(TOO_LATE) : unwrap(e)))
            .thenComposeAsync(unreadable -> {
                try {
                    // (Asked again now: the read took its time.)
                    Configurations.Active now = authorization.now(sel).active();
                    if (!levels.equals(authorization.clearance())) {
                        return checked(sel, pens, now, gen, intervalMs, loadId, deadline);
                    }
                    limit(pens, now);
                    JsonArray refused = new JsonArray();
                    Map<String, TagRef> allowed = inside(pens, now, refused);
                    allowed.entrySet().removeIf(e -> {
                        // (A tag the read did not cover, as the roots changed meanwhile, counts as unread.)
                        TagRef read0 = inside.get(e.getKey());
                        if (read0 == null || !read0.full().equalsIgnoreCase(e.getValue().full())
                                || unreadable.contains(TagAccess.key(e.getValue()))) {
                            refused.add(e.getKey());
                            return true;
                        }
                        return false;
                    });
                    boolean applied = feed.set(allowed, intervalMs, gen, loadId);
                    JsonObject out = new JsonObject();
                    out.addProperty("gen", gen);
                    out.addProperty("applied", applied);
                    out.addProperty("subscribed", allowed.size());
                    out.add("refused", refused);
                    return CompletableFuture.completedFuture(out);
                } catch (Exception e) {
                    return CompletableFuture.failedFuture(e);
                }
            }, executor);
    }

    private static final String TOO_LATE = "The tags' read permissions could not be read in time. Try again in a moment.";

    private static void limit(Map<String, String> pens, Configurations.Active act) {
        if (pens.size() > act.config().penLimit()) {
            throw new Errors.Invalid("A chart here has at most " + act.config().penLimit() + " pens.");
        }
    }

    /** The pens' tags inside the configuration's roots; the keys of the rest go to {@code refused}. */
    private static Map<String, TagRef> inside(Map<String, String> pens, Configurations.Active act, JsonArray refused) {
        Map<String, TagRef> out = new LinkedHashMap<>();
        for (Map.Entry<String, String> pen : pens.entrySet()) {
            Optional<TagRef> tag = act.pathRules().allowedTag(pen.getValue());
            if (tag.isPresent()) {
                out.put(pen.getKey(), tag.get());
            } else if (refused != null) {
                refused.add(pen.getKey());
            }
        }
        return out;
    }

    private static Throwable unwrap(Throwable t) {
        return t instanceof CompletionException && t.getCause() != null ? t.getCause() : t;
    }
}
