package com.mustrysolutions.powerchartultra.gateway.annotations;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.UUID;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.Annotation;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.AnnotationType;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.TypeFilter;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * Notes on the chart are the 8.3 historian's annotations on the pens' tags: the same records
 * {@code system.historian.storeAnnotations} writes and {@code system.historian.queryAnnotations}
 * reads, kept by the historian that stores the tag (Core, SQL, TimescaleDB, ...). A note made in
 * a chart shows in every other chart and script, and the other way round.
 */
public final class HistorianNotes {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Notes");

    /** Most notes returned for one read; older ones in the range are dropped first. */
    public static final int MAX_NOTES = 1000;

    /** Longest note text kept. */
    public static final int MAX_TEXT = 1000;

    /** What the historian does; a test replaces it. */
    public interface Store {
        List<Annotation> query(QualifiedPath path, Date start, Date end);

        List<QualifiedValue> store(List<Annotation> annotations);
    }

    public static Store of(TagHistoryManager history) {
        return new Store() {
            @Override
            public List<Annotation> query(QualifiedPath path, Date start, Date end) {
                return history.queryAnnotations(List.of(path), start, end, TypeFilter.ALL);
            }

            @Override
            public List<QualifiedValue> store(List<Annotation> annotations) {
                return history.storeAnnotations(annotations);
            }
        };
    }

    private final Store store;

    public HistorianNotes(Store store) {
        this.store = store;
    }

    /**
     * The notes on the tags that touch [start, end]: a point note inside it, a range note that
     * overlaps it. Each tag is read on its own, so a note is always tied to the pen it belongs to.
     * A tag whose historian keeps no notes is reported in {@code failed}, the others still show.
     */
    public JsonObject query(List<TagRef> tags, long start, long end) {
        List<JsonObject> items = new ArrayList<>();
        JsonArray failed = new JsonArray();
        for (TagRef tag : tags) {
            List<Annotation> found;
            try {
                found = store.query(HistoryService.qualified(tag), new Date(start), new Date(end));
            } catch (RuntimeException e) {
                JsonObject f = new JsonObject();
                f.addProperty("path", tag.full());
                // (Its own text stays in the log: a historian's message can name hosts and tables.)
                log.debugf("Notes of %s could not be read: %s", tag.full(), e.toString());
                f.addProperty("message", "This tag's historian could not give its notes.");
                failed.add(f);
                continue;
            }
            if (found == null) {
                continue;
            }
            for (Annotation a : found) {
                if (a == null || a.isDeleted() || a.getRangeStart() == null) {
                    continue;
                }
                long t = a.getRangeStart().getTime();
                Date endDate = a.getRangeEnd();
                long e = endDate == null ? t : endDate.getTime();
                if (t > end || e < start) {
                    continue;
                }
                JsonObject o = new JsonObject();
                o.addProperty("id", a.hasStorageId() ? a.getStorageId().toString() : "");
                o.addProperty("path", tag.full());
                o.addProperty("type", a.getType() == null ? "" : a.getType());
                o.addProperty("time", t);
                if (endDate != null && e > t) {
                    o.addProperty("endTime", e);
                }
                o.addProperty("text", a.getData() == null ? "" : a.getData());
                items.add(o);
            }
        }
        items.sort(Comparator.comparingLong((JsonObject o) -> o.get("time").getAsLong()));
        boolean truncated = items.size() > MAX_NOTES;
        if (truncated) {
            items = items.subList(items.size() - MAX_NOTES, items.size());
        }
        JsonArray out = new JsonArray();
        items.forEach(out::add);
        JsonObject result = new JsonObject();
        result.add("items", out);
        result.add("failed", failed);
        result.addProperty("truncated", truncated);
        return result;
    }

    /**
     * Stores a note on a tag: a point note at {@code time}, or a range note to {@code endTime}.
     * With an {@code id} the existing note is replaced. Returns the note's id.
     */
    public String save(TagRef tag, String id, long time, Long endTime, String text) {
        String clean = text == null ? "" : text.strip();
        if (clean.isEmpty()) {
            throw new IllegalArgumentException("A note needs text.");
        }
        if (clean.length() > MAX_TEXT) {
            throw new IllegalArgumentException("A note is at most " + MAX_TEXT + " characters.");
        }
        if (endTime != null && endTime <= time) {
            throw new IllegalArgumentException("A note's end comes after its start.");
        }
        UUID storageId = id == null || id.isBlank() ? UUID.randomUUID() : parseId(id);
        Annotation.Builder b = Annotation.newBuilder()
            .path(HistoryService.qualified(tag))
            .type(endTime == null ? AnnotationType.NOTE : AnnotationType.RANGE)
            .start(new Date(time))
            .data(clean)
            .storageId(storageId);
        if (endTime != null) {
            b.end(new Date(endTime));
        }
        check(store.store(List.of(b.build())));
        return storageId.toString();
    }

    /** Removes a note from a tag. */
    public void delete(TagRef tag, String id, long time) {
        Annotation a = Annotation.newBuilder()
            .path(HistoryService.qualified(tag))
            .type(AnnotationType.NOTE)
            .start(new Date(time))
            .storageId(parseId(id))
            .delete()
            .build();
        check(store.store(List.of(a)));
    }

    private static UUID parseId(String id) {
        try {
            return UUID.fromString(id.trim());
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Not a note id: " + id);
        }
    }

    /** A bad quality from the historian is a failure the user sees, not a silent loss. */
    private static void check(List<QualifiedValue> results) {
        if (results == null) {
            return;
        }
        for (QualifiedValue q : results) {
            if (q != null && q.getQuality() != null && !q.getQuality().isGood()) {
                throw new Errors.Told("The historian did not store the note: " + q.getQuality());
            }
        }
    }
}
