package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;

import com.inductiveautomation.ignition.common.alarming.config.AlarmConfiguration;
import com.inductiveautomation.ignition.common.alarming.config.AlarmDefinition;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.SecurityContext;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * Reads the properties of tags the chart needs through the session's tag manager, as the gateway
 * (the system's security context): a tag's read permissions would otherwise answer every property
 * with {@code Bad_AccessDenied} to a read without one. Who may see what was read is decided by
 * {@link TagAccess}, before anything read here goes out. Three reads, each only as wide as its use:
 *
 * <ul>
 *   <li>{@link #readAll}: what browsing and pens show (name, unit, format, data type, history,
 *       engineering range, deadband style), one batch for the tags, kept for a minute;</li>
 *   <li>{@link #historyProvider} and {@link #histories}: what an authorization check needs, always
 *       from the tag;</li>
 *   <li>{@link #readLimits}: the limits of tags whose pens show them, only when asked: the tags'
 *       alarms, then the mode, enabled and setpoints of every alarm
 *       ({@code <tag>/Alarms/<alarm>.setpointA}, the value in force, also when the setpoint is
 *       bound) in batches of {@link #ALARM_BATCH} alarms, at most {@link #MAX_ALARMS} per tag.
 *       Reads of one tag that overlap share one read.</li>
 * </ul>
 *
 * <p>A result is kept only when it is newer than what is kept (a slow read that started first
 * never replaces a later one) and was started after the last {@link #clear}. One reader per
 * chart on screen.
 */
public final class TagInfoReader {

    private static final String[] PROPS = {"engUnit", "formatString", "dataType", "historyEnabled",
        "historyProvider", "tooltip", "documentation", "name", "engLow", "engHigh", "historicalDeadbandStyle"};
    /** The history settings that say how often a tag stores at most (see {@link StoreRate}). */
    private static final String[] STORE_PROPS = {"sampleMode", "historySampleRate", "historySampleRateUnits",
        "historicalDeadband", "historyMaxAge", "historyMaxAgeUnits", "historyTimeDeadband", "historyTimeDeadbandUnits"};
    private static final String[] LIMIT_PROPS = {"engLow", "engHigh", "alarms"};
    private static final String[] ALARM_PROPS = {"mode", "enabled", "setpointA", "setpointB"};
    /** Alarms read in one batch (four properties each). */
    static final int ALARM_BATCH = 50;
    /** Most alarms of one tag read for its limits; a tag with more says its limits are incomplete. */
    static final int MAX_ALARMS = 500;
    private static final long TTL_MS = 60_000;
    /** Most entries each cache keeps (a search reads up to 20,000 tags); past it, the expired and then the oldest go. */
    static final int MAX_ENTRIES = 25_000;

    /** A tag's limits as read: the levels its alarms give, its engineering range, whether alarms were left out. */
    public record LimitInfo(Map<String, TagLimits.Limit> limits, Double engLow, Double engHigh, boolean truncated) {}

    record Entry<T>(T value, long at, long version) {}

    private final TagManager tags;
    private final Map<String, Entry<TagInfo>> infoCache = new ConcurrentHashMap<>();
    private final Map<String, Entry<LimitInfo>> limitCache = new ConcurrentHashMap<>();
    private final Map<String, Entry<Long>> gapCache = new ConcurrentHashMap<>();
    private final Map<String, CompletableFuture<LimitInfo>> limitReads = new ConcurrentHashMap<>();
    /** Orders reads: each takes the next number when it starts. */
    private final AtomicLong clock = new AtomicLong();
    /** Reads started at or before this number were started before the last clear and are not kept. */
    private volatile long clearedAt;

    public TagInfoReader(TagManager tags) {
        this.tags = tags;
    }

    /** A read of these paths as the gateway (see the class comment). */
    private CompletableFuture<List<QualifiedValue>> readAsGateway(List<TagPath> paths) {
        return tags.readAsync(paths, SecurityContext.systemContext());
    }

    /** Forgets everything read, after a configuration change; reads under way are then not kept. */
    public void clear() {
        clearedAt = clock.get();
        infoCache.clear();
        limitCache.clear();
        gapCache.clear();
    }

    /**
     * The longest time between two of the tag's stored values that is no gap, from its history
     * settings ({@link StoreRate#gapAfter}); 0 when they give no bound or cannot be read by
     * {@code deadline}. Kept a minute.
     */
    public long gapAfter(TagRef tag, long deadline) {
        String k = key(tag);
        long now = System.currentTimeMillis();
        Entry<Long> c = fresh(gapCache, k, now);
        if (c != null) {
            return c.value;
        }
        long version = clock.incrementAndGet();
        long gap = 0;
        try {
            List<TagPath> paths = new ArrayList<>();
            for (String p : STORE_PROPS) {
                paths.add(TagPathParser.parse(tag.full() + "." + p));
            }
            List<QualifiedValue> v = readAsGateway(paths).get(waitFor(deadline), TimeUnit.MILLISECONDS);
            if (v.size() == STORE_PROPS.length) {
                gap = StoreRate.gapAfter(StoreRate.bound(val(v.get(0)), val(v.get(1)), val(v.get(2)), val(v.get(3)),
                    val(v.get(4)), val(v.get(5)), val(v.get(6)), val(v.get(7))));
            }
        } catch (Exception e) {
            return 0;
        }
        keep(gapCache, k, gap, now, version);
        return gap;
    }

    /** A property's value, null when it could not be read. */
    private static Object val(QualifiedValue q) {
        return q == null || !q.getQuality().isGood() ? null : q.getValue();
    }

    public TagInfo read(TagRef tag) throws Exception {
        return readAll(List.of(tag)).get(key(tag));
    }

    /** As {@link #read}, waited for at most until {@code deadline}. */
    public TagInfo read(TagRef tag, long deadline) throws Exception {
        return readAll(List.of(tag), deadline).get(key(tag));
    }

    /** A {@link TimeoutException} once {@code deadline} has passed. */
    static void pastDeadline(long deadline) throws TimeoutException {
        if (deadline != Long.MAX_VALUE && System.currentTimeMillis() >= deadline) {
            throw new TimeoutException("The tag provider did not answer in time.");
        }
    }

    /** Longest wait for one tag read. */
    static final long READ_WAIT_MS = 30_000;

    /** How long a tag read may wait to end by {@code deadline}: at most {@link #READ_WAIT_MS}, at least 1 ms. */
    static long waitFor(long deadline) {
        long left = deadline == Long.MAX_VALUE ? READ_WAIT_MS : deadline - System.currentTimeMillis();
        return Math.max(1, Math.min(READ_WAIT_MS, left));
    }

    /**
     * The tag's history provider, read from the tag itself now (never the cache): for checks of
     * the allowed historians before and after a history read. Empty when it cannot be read (the
     * tag is not there, say); an {@link Errors.Undecided} when its provider could not answer (a
     * remote provider down, as {@link TagAccess#refusalOf} tells it); a {@link TimeoutException}
     * when it is not read by {@code deadline}.
     */
    public String historyProvider(TagRef tag, long deadline) throws Exception {
        List<QualifiedValue> v = readAsGateway(List.of(TagPathParser.parse(tag.full() + ".historyProvider")))
            .get(waitFor(deadline), TimeUnit.MILLISECONDS);
        QualifiedValue qv = v.isEmpty() ? null : v.get(0);
        if (unanswered(qv)) {
            throw new Errors.Undecided(TagAccess.historianUndecided(tag.full()));
        }
        return str(qv);
    }

    /** Info per tag, keyed by the lower-case full path, without limits (see {@link #readLimits}). */
    public Map<String, TagInfo> readAll(List<TagRef> refs) throws Exception {
        return readAll(refs, Long.MAX_VALUE);
    }

    /** As {@link #readAll(List)}, waited for at most until {@code deadline}. */
    public Map<String, TagInfo> readAll(List<TagRef> refs, long deadline) throws Exception {
        Map<String, TagInfo> out = new LinkedHashMap<>();
        List<TagRef> missing = new ArrayList<>();
        long now = System.currentTimeMillis();
        for (TagRef r : refs) {
            Entry<TagInfo> c = fresh(infoCache, key(r), now);
            if (c != null) {
                out.put(key(r), c.value);
            } else {
                missing.add(r);
            }
        }
        if (missing.isEmpty()) {
            return out;
        }
        long version = clock.incrementAndGet();
        List<TagPath> paths = new ArrayList<>();
        for (TagRef r : missing) {
            for (String p : PROPS) {
                paths.add(TagPathParser.parse(r.full() + "." + p));
            }
        }
        List<QualifiedValue> values = readAsGateway(paths).get(waitFor(deadline), TimeUnit.MILLISECONDS);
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
            History history = history(values.get(b + 3), values.get(b + 4));
            // (The deadband style says how its history is stored: of a tag storing none it says nothing.)
            boolean historyDiscrete = exists && history.enabled()
                && TagInfo.historyDiscrete(val(values.get(b + 10)), dataType.getValue());
            TagInfo info = new TagInfo(r.full(), name, tooltip.isEmpty() ? name : tooltip,
                doc, str(values.get(b)), str(values.get(b + 1)), exists ? dataType.getValue().toString() : "",
                history, exists, num(values.get(b + 8)), num(values.get(b + 9)), null, false, historyDiscrete);
            keep(infoCache, key(r), info, now, version);
            out.put(key(r), info);
        }
        return out;
    }

    /** As {@link #readLimits(List, boolean, long)}, each read waited for 30 s at most. */
    public Map<String, LimitInfo> readLimits(List<TagRef> refs, boolean fresh) throws Exception {
        return readLimits(refs, fresh, Long.MAX_VALUE);
    }

    /**
     * The limits of these tags, by lower-case path: from the cache (a minute) unless {@code fresh}.
     * A tag that is being read already is not read again: this waits for that read. Every read and
     * wait ends by {@code deadline} (a {@link TimeoutException} past it), and a
     * read cut short by it keeps nothing in the cache.
     */
    public Map<String, LimitInfo> readLimits(List<TagRef> refs, boolean fresh, long deadline) throws Exception {
        Map<String, LimitInfo> out = new LinkedHashMap<>();
        Map<String, CompletableFuture<LimitInfo>> waiting = new LinkedHashMap<>();
        List<TagRef> mine = new ArrayList<>();
        Map<String, CompletableFuture<LimitInfo>> mineFutures = new LinkedHashMap<>();
        long now = System.currentTimeMillis();
        for (TagRef r : refs) {
            String k = key(r);
            if (out.containsKey(k) || waiting.containsKey(k) || mineFutures.containsKey(k)) {
                continue;
            }
            Entry<LimitInfo> c = fresh ? null : fresh(limitCache, k, now);
            if (c != null) {
                out.put(k, c.value);
                continue;
            }
            CompletableFuture<LimitInfo> f = new CompletableFuture<>();
            CompletableFuture<LimitInfo> running = limitReads.putIfAbsent(k, f);
            if (running != null) {
                waiting.put(k, running);
            } else {
                mine.add(r);
                mineFutures.put(k, f);
            }
        }
        if (!mine.isEmpty()) {
            long version = clock.incrementAndGet();
            try {
                Map<String, LimitInfo> read = readLimitsNow(mine, deadline);
                for (TagRef r : mine) {
                    String k = key(r);
                    LimitInfo li = read.getOrDefault(k, new LimitInfo(Map.of(), null, null, false));
                    keep(limitCache, k, li, System.currentTimeMillis(), version);
                    out.put(k, li);
                    mineFutures.get(k).complete(li);
                }
            } catch (Exception e) {
                mineFutures.values().forEach(f -> f.completeExceptionally(e));
                throw e;
            } finally {
                mineFutures.forEach(limitReads::remove);
            }
        }
        for (Map.Entry<String, CompletableFuture<LimitInfo>> w : waiting.entrySet()) {
            try {
                out.put(w.getKey(), w.getValue().get(waitFor(deadline), TimeUnit.MILLISECONDS));
            } catch (ExecutionException e) {
                // (The read this waited for failed: that tag's limits are not known this time.)
            }
        }
        return out;
    }

    /** Keeps a read's result unless something newer is kept, or the read started before the last clear. */
    private <T> void keep(Map<String, Entry<T>> cache, String k, T value, long at, long version) {
        cache.compute(k, (x, old) -> version <= clearedAt || (old != null && old.version > version)
            ? old : new Entry<>(value, at, version));
        if (cache.size() > MAX_ENTRIES) {
            prune(cache, System.currentTimeMillis());
        }
    }

    /** Drops every expired entry now (after a search, which reads many tags once). */
    public void pruneExpired() {
        pruneExpired(System.currentTimeMillis());
    }

    void pruneExpired(long now) {
        infoCache.entrySet().removeIf(e -> now - e.getValue().at >= TTL_MS);
        limitCache.entrySet().removeIf(e -> now - e.getValue().at >= TTL_MS);
        gapCache.entrySet().removeIf(e -> now - e.getValue().at >= TTL_MS);
    }

    /**
     * The history providers of these tags, read from the tags now (never the cache), in one read,
     * waited for at most until {@code deadline}; by lower-case full path, empty when one cannot be read
     * (the tag is not there, say), null when its provider could not answer (as {@link #historyProvider}).
     */
    public Map<String, String> historyProviders(List<TagRef> refs, long deadline) throws Exception {
        Map<String, String> out = new LinkedHashMap<>();
        if (refs.isEmpty()) {
            return out;
        }
        List<TagPath> paths = new ArrayList<>();
        for (TagRef r : refs) {
            paths.add(TagPathParser.parse(r.full() + ".historyProvider"));
        }
        List<QualifiedValue> v = readAsGateway(paths).get(waitFor(deadline), TimeUnit.MILLISECONDS);
        for (int i = 0; i < refs.size(); i++) {
            QualifiedValue qv = i < v.size() ? v.get(i) : null;
            out.put(key(refs.get(i)), unanswered(qv) ? null : str(qv));
        }
        return out;
    }

    /**
     * A tag's history settings as read from the tag now: whether it stores history, and on which
     * historian. {@code known} false when they could not be read (no {@code historyEnabled}, or one
     * at bad quality; or history on and no {@code historyProvider}): then which historian holds its
     * history is not known, which is not the same as storing none.
     */
    public record History(boolean enabled, String provider, boolean known) {
        public History(boolean enabled, String provider) {
            this(enabled, provider, true);
        }

        /** Settings that could not be read. */
        public static final History UNKNOWN = new History(false, "", false);

        /**
         * Whether the rules show a tag of these settings: one that stores no history, or stores it
         * on an allowed historian. With allowed historians named, settings that could not be read
         * are refused: the tag may store on any historian.
         */
        public boolean allowedBy(PathRules rules) {
            if (rules.historians().isEmpty()) {
                return true;
            }
            return known && (!enabled || rules.allowsHistorian(provider));
        }

        /**
         * Whether the tag browser and search list a tag of these settings: one the rules show
         * ({@link #allowedBy}), unless it stores no history where the rules hide such tags. Settings
         * that could not be read are not taken for no history.
         */
        public boolean listedBy(PathRules rules) {
            return allowedBy(rules) && !(rules.hidesTagsWithoutHistory() && known && !enabled);
        }

        /** Why {@link #allowedBy} refuses it. */
        public String refusal() {
            return known ? "This tag's historian is not allowed here."
                : "This tag's history settings cannot be read just now, so whether its historian is allowed here is not known.";
        }

        /** Whether two reads of the settings name the same historian (or both no history); unknown is never the same. */
        public boolean same(History other) {
            return other != null && known && other.known && enabled == other.enabled
                && provider.equalsIgnoreCase(other.provider);
        }
    }

    /**
     * The history settings from the tag's {@code historyEnabled} and {@code historyProvider} as read:
     * not known when {@code historyEnabled} has no good true or false, or is true without a good
     * {@code historyProvider}.
     */
    static History history(QualifiedValue enabled, QualifiedValue provider) {
        Boolean on = flag(enabled);
        if (on == null) {
            return History.UNKNOWN;
        }
        boolean named = provider != null && provider.getQuality().isGood() && provider.getValue() != null;
        if (on && !named) {
            return History.UNKNOWN;
        }
        return new History(on, str(provider));
    }

    /** A Boolean property as read: null when it has no good true or false. */
    private static Boolean flag(QualifiedValue qv) {
        if (qv == null || !qv.getQuality().isGood() || qv.getValue() == null) {
            return null;
        }
        Object v = qv.getValue();
        if (v instanceof Boolean b) {
            return b;
        }
        String t = v.toString().trim();
        return t.equalsIgnoreCase("true") ? Boolean.TRUE : t.equalsIgnoreCase("false") ? Boolean.FALSE : null;
    }

    /**
     * The history settings of these tags ({@code historyEnabled}, {@code historyProvider}), read
     * from the tags now (never the cache), in one read, waited for at most until {@code deadline};
     * by lower-case full path. Settings that cannot be read are {@link History#known not known}.
     */
    public Map<String, History> histories(List<TagRef> refs, long deadline) throws Exception {
        Map<String, History> out = new LinkedHashMap<>();
        if (refs.isEmpty()) {
            return out;
        }
        List<TagPath> paths = new ArrayList<>();
        for (TagRef r : refs) {
            paths.add(TagPathParser.parse(r.full() + ".historyEnabled"));
            paths.add(TagPathParser.parse(r.full() + ".historyProvider"));
        }
        List<QualifiedValue> v = readAsGateway(paths).get(waitFor(deadline), TimeUnit.MILLISECONDS);
        for (int i = 0; i < refs.size(); i++) {
            int b = 2 * i;
            out.put(key(refs.get(i)), history(b < v.size() ? v.get(b) : null, b + 1 < v.size() ? v.get(b + 1) : null));
        }
        return out;
    }

    /** Drops the expired entries, then the oldest until the cache is back under its size. */
    static <T> void prune(Map<String, Entry<T>> cache, long now) {
        cache.entrySet().removeIf(e -> now - e.getValue().at >= TTL_MS);
        int over = cache.size() - MAX_ENTRIES * 9 / 10;
        if (over > 0) {
            cache.entrySet().stream().sorted(Comparator.comparingLong(e -> e.getValue().at)).limit(over)
                .map(Map.Entry::getKey).toList().forEach(cache::remove);
        }
    }

    /** The entry if it is still fresh; an expired one is dropped. */
    private static <T> Entry<T> fresh(Map<String, Entry<T>> cache, String k, long now) {
        Entry<T> c = cache.get(k);
        if (c != null && now - c.at >= TTL_MS) {
            cache.remove(k, c);
            return null;
        }
        return c;
    }

    /** Entries kept, for tests. */
    int[] sizes() {
        return new int[] {infoCache.size(), limitCache.size(), gapCache.size()};
    }

    private Map<String, LimitInfo> readLimitsNow(List<TagRef> refs, long deadline) throws Exception {
        List<TagPath> paths = new ArrayList<>();
        for (TagRef r : refs) {
            for (String p : LIMIT_PROPS) {
                paths.add(TagPathParser.parse(r.full() + "." + p));
            }
        }
        List<QualifiedValue> values = readAsGateway(paths).get(waitFor(deadline), TimeUnit.MILLISECONDS);
        // Every alarm of every tag (to MAX_ALARMS each), read in batches.
        List<String> owners = new ArrayList<>();
        List<String> names = new ArrayList<>();
        List<TagPath> alarmPaths = new ArrayList<>();
        Map<String, Boolean> truncated = new LinkedHashMap<>();
        for (int i = 0; i < refs.size(); i++) {
            QualifiedValue qv = values.get(i * LIMIT_PROPS.length + 2);
            if (qv == null || !qv.getQuality().isGood() || !(qv.getValue() instanceof AlarmConfiguration conf)) {
                continue;
            }
            int n = 0;
            for (AlarmDefinition def : conf.getDefinitions()) {
                if (n >= MAX_ALARMS) {
                    truncated.put(key(refs.get(i)), true);
                    break;
                }
                List<TagPath> props = new ArrayList<>();
                try {
                    for (String p : ALARM_PROPS) {
                        props.add(TagPathParser.parse(refs.get(i).full() + "/Alarms/" + def.getName() + "." + p));
                    }
                } catch (Exception e) {
                    continue; // (A name the path syntax cannot carry.)
                }
                n++;
                alarmPaths.addAll(props);
                owners.add(key(refs.get(i)));
                names.add(def.getName());
            }
        }
        List<QualifiedValue> read = new ArrayList<>();
        int step = ALARM_BATCH * ALARM_PROPS.length;
        for (int from = 0; from < alarmPaths.size(); from += step) {
            List<TagPath> batch = alarmPaths.subList(from, Math.min(alarmPaths.size(), from + step));
            pastDeadline(deadline);
            try {
                read.addAll(readAsGateway(new ArrayList<>(batch)).get(waitFor(deadline), TimeUnit.MILLISECONDS));
            } catch (Exception e) {
                // (Cut short by the request's deadline: no limits, rather than some kept as none.)
                pastDeadline(deadline);
                // (A batch that cannot be read counts as alarms that cannot be read: none of them set a level.)
                for (int k = 0; k < batch.size(); k++) {
                    read.add(null);
                }
            }
        }
        Map<String, List<TagLimits.Alarm>> alarms = new LinkedHashMap<>();
        for (int k = 0; k < names.size(); k++) {
            int b = k * ALARM_PROPS.length;
            QualifiedValue mode = read.get(b);
            alarms.computeIfAbsent(owners.get(k), x -> new ArrayList<>()).add(new TagLimits.Alarm(names.get(k),
                mode != null && mode.getQuality().isGood() ? TagLimits.modeName(mode.getValue()) : null,
                enabled(read.get(b + 1)), num(read.get(b + 2)), num(read.get(b + 3))));
        }
        Map<String, LimitInfo> out = new LinkedHashMap<>();
        for (int i = 0; i < refs.size(); i++) {
            String k = key(refs.get(i));
            int b = i * LIMIT_PROPS.length;
            List<TagLimits.Alarm> list = alarms.get(k);
            out.put(k, new LimitInfo(list == null ? Map.of() : TagLimits.fromAlarms(list), num(values.get(b)),
                num(values.get(b + 1)), truncated.getOrDefault(k, false)));
        }
        return out;
    }

    /** An alarm counts as enabled only when its enabled property reads as true (not when it cannot be read). */
    static boolean enabled(QualifiedValue qv) {
        if (qv == null || !qv.getQuality().isGood() || qv.getValue() == null) {
            return false;
        }
        Object v = qv.getValue();
        if (v instanceof Boolean b) {
            return b;
        }
        if (v instanceof Number n) {
            return n.doubleValue() != 0;
        }
        return "true".equalsIgnoreCase(v.toString().trim());
    }

    private static String key(TagRef r) {
        return TagAccess.key(r);
    }

    private static Double num(QualifiedValue qv) {
        if (qv == null || !qv.getQuality().isGood() || !(qv.getValue() instanceof Number n)) {
            return null;
        }
        double d = n.doubleValue();
        return Double.isFinite(d) ? d : null;
    }

    /** Whether a property read was not answered by its provider: no answer, or {@link TagAccess#unanswered}. */
    private static boolean unanswered(QualifiedValue qv) {
        return qv == null || qv.getQuality() == null || TagAccess.unanswered(qv.getQuality());
    }

    private static String str(QualifiedValue qv) {
        if (qv == null || !qv.getQuality().isGood() || qv.getValue() == null) {
            return "";
        }
        return qv.getValue().toString().trim();
    }
}
