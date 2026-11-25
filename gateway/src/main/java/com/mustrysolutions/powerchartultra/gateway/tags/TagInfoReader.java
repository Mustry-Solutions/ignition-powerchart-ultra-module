package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;

import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * Reads the properties of tags the chart needs (unit, format, data type, history) in one
 * batch through the session's tag manager, so tag security applies. Results are kept for
 * a minute per reader (one reader per chart on screen).
 */
public final class TagInfoReader {

    private static final String[] PROPS = {"engUnit", "formatString", "dataType", "historyEnabled",
        "historyProvider", "tooltip", "documentation", "name"};
    private static final long TTL_MS = 60_000;

    private record Cached(TagInfo info, long at) {}

    private final TagManager tags;
    private final Map<String, Cached> cache = new ConcurrentHashMap<>();

    public TagInfoReader(TagManager tags) {
        this.tags = tags;
    }

    /** Forgets everything read, after a configuration change. */
    public void clear() {
        cache.clear();
    }

    /** Reads the tag's info from the tag itself, not the cache: for authorization checks. */
    public TagInfo readFresh(TagRef tag) throws Exception {
        return readAll(List.of(tag), true).get(tag.full().toLowerCase());
    }

    public TagInfo read(TagRef tag) throws Exception {
        return readAll(List.of(tag)).get(tag.full().toLowerCase());
    }

    /** Info per tag, keyed by the lower-case full path. */
    public Map<String, TagInfo> readAll(List<TagRef> refs) throws Exception {
        return readAll(refs, false);
    }

    /** With {@code fresh}, every tag is read from the tag itself and the cache is not asked. */
    public Map<String, TagInfo> readAll(List<TagRef> refs, boolean fresh) throws Exception {
        Map<String, TagInfo> out = new LinkedHashMap<>();
        List<TagRef> missing = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (TagRef r : refs) {
            Cached c = fresh ? null : cache.get(r.full().toLowerCase());
            if (c != null && now - c.at < TTL_MS) {
                out.put(r.full().toLowerCase(), c.info);
            } else {
                missing.add(r);
            }
        }
        if (missing.isEmpty()) {
            return out;
        }
        List<TagPath> paths = new ArrayList<>();
        for (TagRef r : missing) {
            for (String p : PROPS) {
                paths.add(TagPathParser.parse(r.full() + "." + p));
            }
        }
        List<QualifiedValue> values = tags.readAsync(paths).get(30, TimeUnit.SECONDS);
        for (int i = 0; i < missing.size(); i++) {
            TagRef r = missing.get(i);
            int b = i * PROPS.length;
            QualifiedValue dataType = values.get(b + 2);
            boolean exists = dataType != null && dataType.getQuality().isGood() && dataType.getValue() != null;
            String tooltip = str(values.get(b + 5));
            String doc = str(values.get(b + 6));
            String name = str(values.get(b + 7));
            if (name.isEmpty()) {
                name = r.name();
            }
            TagInfo info = new TagInfo(r.full(), name, tooltip.isEmpty() ? name : tooltip,
                doc, str(values.get(b)), str(values.get(b + 1)), exists ? dataType.getValue().toString() : "",
                bool(values.get(b + 3)), str(values.get(b + 4)), exists);
            cache.put(r.full().toLowerCase(), new Cached(info, now));
            out.put(r.full().toLowerCase(), info);
        }
        return out;
    }

    private static String str(QualifiedValue qv) {
        if (qv == null || !qv.getQuality().isGood() || qv.getValue() == null) {
            return "";
        }
        return qv.getValue().toString().trim();
    }

    private static boolean bool(QualifiedValue qv) {
        if (qv == null || !qv.getQuality().isGood() || qv.getValue() == null) {
            return false;
        }
        Object v = qv.getValue();
        return v instanceof Boolean b ? b : Boolean.parseBoolean(v.toString());
    }
}
