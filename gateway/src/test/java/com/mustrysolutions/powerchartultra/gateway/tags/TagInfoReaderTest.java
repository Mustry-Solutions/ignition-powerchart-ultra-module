package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.alarming.config.AlarmDefinition;
import com.inductiveautomation.ignition.common.alarming.config.BasicAlarmConfiguration;
import com.inductiveautomation.ignition.common.alarming.config.BasicAlarmDefinition;
import com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.InterpolationMode;
import com.inductiveautomation.ignition.common.sqltags.model.types.DataType;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

class TagInfoReaderTest {

    private static final TagRef LEVEL = new TagRef("default", List.of("Tank", "Level"));

    private final ExecutorService pool = Executors.newCachedThreadPool();
    /** Every read the reader made: the paths of each, lower case. */
    private final List<List<String>> reads = new CopyOnWriteArrayList<>();
    private final Map<String, Object> values = new HashMap<>();

    @AfterEach
    void stop() {
        pool.shutdownNow();
    }

    private static String key(TagPath p) {
        return p.toStringFull().toLowerCase(Locale.ROOT);
    }

    /** Answers each read from {@link #values} (missing: Bad_NotFound), or as {@code answer} says. */
    private TagManager tags(Function<List<TagPath>, CompletableFuture<List<QualifiedValue>>> answer) {
        return (TagManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagManager.class},
            (proxy, method, args) -> {
                if (method.getName().equals("readAsync")) {
                    @SuppressWarnings("unchecked")
                    List<TagPath> paths = (List<TagPath>) args[0];
                    reads.add(paths.stream().map(TagInfoReaderTest::key).toList());
                    return answer != null ? answer.apply(paths) : CompletableFuture.completedFuture(answerNow(paths));
                }
                throw new UnsupportedOperationException(method.getName());
            });
    }

    private List<QualifiedValue> answerNow(List<TagPath> paths) {
        List<QualifiedValue> out = new ArrayList<>();
        for (TagPath p : paths) {
            Object v = values.get(key(p));
            out.add(v instanceof QualifiedValue q ? q : v == null ? new BasicQualifiedValue(null, QualityCode.Bad_NotFound)
                : new BasicQualifiedValue(v));
        }
        return out;
    }

    private void tag(String path, String unit) {
        values.put((path + ".dataType").toLowerCase(Locale.ROOT), "Float8");
        values.put((path + ".engUnit").toLowerCase(Locale.ROOT), unit);
        values.put((path + ".historyProvider").toLowerCase(Locale.ROOT), "Core");
        values.put((path + ".engLow").toLowerCase(Locale.ROOT), 0.0);
        values.put((path + ".engHigh").toLowerCase(Locale.ROOT), 100.0);
    }

    /** A tag with {@code n} Above Setpoint alarms, "A0" to "A{n-1}", setpoints 50 + i. */
    private void alarms(String path, int n) {
        List<AlarmDefinition> defs = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            BasicAlarmDefinition d = new BasicAlarmDefinition();
            d.setName("A" + i);
            defs.add(d);
            String a = (path + "/Alarms/A" + i).toLowerCase(Locale.ROOT);
            values.put(a + ".mode", "AboveValue");
            values.put(a + ".enabled", true);
            values.put(a + ".setpointa", 50.0 + i);
        }
        values.put((path + ".alarms").toLowerCase(Locale.ROOT), new BasicAlarmConfiguration(defs));
    }

    private boolean readAlarms() {
        return reads.stream().flatMap(List::stream).anyMatch(p -> p.endsWith(".alarms") || p.contains("/alarms/"));
    }

    @Test
    void tagInfoForBrowsingAndPensNeverReadsAlarms() throws Exception {
        tag("[default]Tank/Level", "%");
        alarms("[default]Tank/Level", 20);
        TagInfoReader r = new TagInfoReader(tags(null));
        TagInfo i = r.read(LEVEL);
        assertEquals("%", i.unit());
        assertEquals(100.0, i.engHigh());
        assertEquals(null, i.limits());
        assertFalse(i.toJson().has("limits"), "limits not read are not sent as none");
        assertFalse(readAlarms());
    }

    @Test
    void aTagWhoseHistoryIsDiscreteSaysSo() throws Exception {
        // (Ignition's rule: Discrete always, Auto on a type that is not a float; Analog never.)
        Object[][] cases = {
            {"Float8", "Discrete", true}, {"Float8", "Auto", false}, {"Float8", "Analog_Compressed", false},
            {"Int4", "Auto", true}, {"Int4", "Analog_Compressed", false}, {"Int4", "Discrete", true},
            {"Float8", "Analog", false}, {"Float8", null, false}, {"Float8", "Unheard_Of", false},
            // (As a provider may answer them: the platform's own enums.)
            {DataType.Float8, InterpolationMode.Discrete, true}, {DataType.Float8, InterpolationMode.Auto, false},
            {DataType.Int4, InterpolationMode.Auto, true}, {DataType.Int4, InterpolationMode.Analog_Compressed, false},
            // An array is never a step line by Auto; a Boolean on Auto is Discrete (its lane draws it).
            {DataType.Int4Array, InterpolationMode.Auto, false}, {"Boolean", "Auto", true},
        };
        int n = 0;
        for (Object[] c : cases) {
            String path = "[default]Tank/T" + n;
            tag(path, "");
            values.put((path + ".dataType").toLowerCase(Locale.ROOT), c[0]);
            values.put((path + ".historyEnabled").toLowerCase(Locale.ROOT), true);
            if (c[1] != null) {
                values.put((path + ".historicalDeadbandStyle").toLowerCase(Locale.ROOT), c[1]);
            }
            TagInfo i = new TagInfoReader(tags(null)).read(new TagRef("default", List.of("Tank", "T" + n)));
            String what = c[0] + " with " + c[1];
            assertEquals(c[2], i.historyDiscrete(), what);
            assertEquals(c[2], i.toJson().has("historyDiscrete"), what + " (sent only when true)");
            n++;
        }
        // A tag storing no history: its deadband style says nothing.
        tag("[default]Tank/Off", "");
        values.put("[default]tank/off.historicaldeadbandstyle", "Discrete");
        values.put("[default]tank/off.historyenabled", false);
        assertFalse(new TagInfoReader(tags(null)).read(new TagRef("default", List.of("Tank", "Off"))).historyDiscrete());
    }

    @Test
    void limitsAreKeyedAlikeOnAGatewayWithATurkishLocale() throws Exception {
        java.util.Locale was = java.util.Locale.getDefault();
        java.util.Locale.setDefault(java.util.Locale.forLanguageTag("tr-TR"));
        try {
            TagRef fic = new TagRef("default", List.of("LINE1", "FIC101"));
            tag("[default]LINE1/FIC101", "%");
            alarms("[default]LINE1/FIC101", 2);
            TagInfoReader r = new TagInfoReader(tags(null));
            // (Lower-cased in Turkish, the I would be a dotless one, and no caller would find the tag.)
            assertTrue(r.readLimits(List.of(fic), false).containsKey("[default]line1/fic101"));
            assertEquals("%", r.read(fic).unit());
        } finally {
            java.util.Locale.setDefault(was);
        }
    }

    @Test
    void aHistorianItsProviderCannotSayIsUndecidedNotEmpty() throws Exception {
        // (A remote provider down: its history provider not known, which is no "none".)
        values.put("[default]tank/level.historyprovider", new BasicQualifiedValue(null, QualityCode.Bad_NotConnected));
        TagInfoReader r = new TagInfoReader(tags(null));
        com.mustrysolutions.powerchartultra.gateway.Errors.Undecided e = org.junit.jupiter.api.Assertions.assertThrows(
            com.mustrysolutions.powerchartultra.gateway.Errors.Undecided.class, () -> r.historyProvider(LEVEL, Long.MAX_VALUE));
        assertTrue(e.getMessage().contains("which historian"), e.getMessage());
        // (Of several tags: null for it, the others as read.)
        tag("[default]Tank/Flow", "m³/h");
        java.util.Map<String, String> several = r.historyProviders(
            List.of(LEVEL, new PathRules.TagRef("default", List.of("Tank", "Flow"))), Long.MAX_VALUE);
        assertTrue(several.containsKey("[default]tank/level") && several.get("[default]tank/level") == null, "" + several);
        assertEquals("Core", several.get("[default]tank/flow"));
        // (A tag that is not there: empty, as before.)
        values.remove("[default]tank/level.historyprovider");
        assertEquals("", r.historyProvider(LEVEL, Long.MAX_VALUE));
    }

    @Test
    void theHistorianCheckReadsOneProperty() throws Exception {
        tag("[default]Tank/Level", "%");
        TagInfoReader r = new TagInfoReader(tags(null));
        assertEquals("Core", r.historyProvider(LEVEL, Long.MAX_VALUE));
        assertEquals("Core", r.historyProvider(LEVEL, Long.MAX_VALUE));
        assertEquals(2, reads.size(), "from the tag every time");
        reads.forEach(paths -> assertEquals(List.of("[default]tank/level.historyprovider"), paths));
    }

    @Test
    void historySettingsThatCannotBeReadAreNotKnownNorTakenForNoHistory() {
        QualifiedValue core = new BasicQualifiedValue("Core");
        PathRules named = new PathRules(List.of(), List.of("Core"));
        PathRules none = new PathRules(List.of(), List.of());
        TagInfoReader.History off = TagInfoReader.history(new BasicQualifiedValue(false), new BasicQualifiedValue("Secret"));
        assertTrue(off.known() && !off.enabled() && off.allowedBy(named));
        TagInfoReader.History on = TagInfoReader.history(new BasicQualifiedValue("true"), core);
        assertTrue(on.known() && on.enabled() && on.allowedBy(named));
        for (QualifiedValue enabled : new QualifiedValue[] {null, new BasicQualifiedValue(null, QualityCode.Bad_NotFound),
                new BasicQualifiedValue(false, QualityCode.Bad_Stale), new BasicQualifiedValue("maybe")}) {
            TagInfoReader.History h = TagInfoReader.history(enabled, new BasicQualifiedValue("Secret"));
            assertFalse(h.known(), String.valueOf(enabled));
            assertFalse(h.allowedBy(named), String.valueOf(enabled));
            assertTrue(h.allowedBy(none), String.valueOf(enabled));
            assertFalse(h.same(h));
        }
        // (History on, and its historian at bad quality: not known either.)
        assertFalse(TagInfoReader.history(new BasicQualifiedValue(true), new BasicQualifiedValue("Core", QualityCode.Bad_Stale))
            .known());
    }

    @Test
    void theTagReadsOfAHistoryReadEndAtItsDeadline() throws Exception {
        // (A tag provider that never answers: each read gives up at the deadline, not after 30 s.)
        TagInfoReader r = new TagInfoReader(tags(paths -> new CompletableFuture<>()));
        long t = System.currentTimeMillis();
        org.junit.jupiter.api.Assertions.assertThrows(java.util.concurrent.TimeoutException.class,
            () -> r.historyProvider(LEVEL, System.currentTimeMillis() + 150));
        org.junit.jupiter.api.Assertions.assertThrows(java.util.concurrent.TimeoutException.class,
            () -> r.read(LEVEL, System.currentTimeMillis() + 150));
        assertEquals(0, r.gapAfter(LEVEL, System.currentTimeMillis() + 150));
        // (Past the deadline already: given up at once.)
        org.junit.jupiter.api.Assertions.assertThrows(java.util.concurrent.TimeoutException.class,
            () -> r.historyProvider(LEVEL, System.currentTimeMillis() - 1));
        assertTrue(System.currentTimeMillis() - t < 5_000, "took " + (System.currentTimeMillis() - t) + " ms");
        assertEquals(TagInfoReader.READ_WAIT_MS, TagInfoReader.waitFor(Long.MAX_VALUE));
        assertEquals(1, TagInfoReader.waitFor(System.currentTimeMillis() - 10));
    }

    @Test
    void limitsReadEveryAlarmInBatches() throws Exception {
        tag("[default]Tank/Level", "%");
        alarms("[default]Tank/Level", 120);
        TagInfoReader r = new TagInfoReader(tags(null));
        TagInfoReader.LimitInfo l = r.readLimits(List.of(LEVEL), false).get("[default]tank/level");
        // (Of 120 high limits 50 to 169, the lowest is Hi and the highest HiHi: past the first 20 as well.)
        assertEquals(50.0, l.limits().get("hi").value());
        assertEquals(169.0, l.limits().get("hihi").value());
        assertFalse(l.truncated());
        for (List<String> paths : reads) {
            assertTrue(paths.size() <= TagInfoReader.ALARM_BATCH * 4, "a batch of " + paths.size());
        }
        // (The tag's properties, then three batches of alarms.)
        assertEquals(4, reads.size());
    }

    @Test
    void aTagWithMoreAlarmsThanAreReadSaysSo() throws Exception {
        tag("[default]Tank/Level", "%");
        alarms("[default]Tank/Level", TagInfoReader.MAX_ALARMS + 1);
        TagInfoReader r = new TagInfoReader(tags(null));
        TagInfoReader.LimitInfo l = r.readLimits(List.of(LEVEL), false).get("[default]tank/level");
        assertTrue(l.truncated());
        assertTrue(r.read(LEVEL).withLimits(l).toJson().get("limitsTruncated").getAsBoolean());
    }

    @Test
    void anAlarmWhoseEnabledCannotBeReadSetsNoLevel() throws Exception {
        tag("[default]Tank/Level", "%");
        alarms("[default]Tank/Level", 2);
        values.put("[default]tank/level/alarms/a1.enabled", new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied));
        values.remove("[default]tank/level/alarms/a0.enabled");
        TagInfoReader r = new TagInfoReader(tags(null));
        assertTrue(r.readLimits(List.of(LEVEL), false).get("[default]tank/level").limits().isEmpty());
        assertFalse(TagInfoReader.enabled(null));
        assertTrue(TagInfoReader.enabled(new BasicQualifiedValue(true)));
        assertFalse(TagInfoReader.enabled(new BasicQualifiedValue("maybe")));
    }

    @Test
    void overlappingLimitReadsOfATagShareOneRead() throws Exception {
        tag("[default]Tank/Level", "%");
        alarms("[default]Tank/Level", 2);
        CompletableFuture<Void> gate = new CompletableFuture<>();
        TagInfoReader r = new TagInfoReader(tags(paths -> gate.thenApply(x -> answerNow(paths))));
        Future<Map<String, TagInfoReader.LimitInfo>> a = pool.submit(() -> r.readLimits(List.of(LEVEL), true));
        Future<Map<String, TagInfoReader.LimitInfo>> b = pool.submit(() -> r.readLimits(List.of(LEVEL), true));
        while (reads.isEmpty()) {
            Thread.sleep(5);
        }
        Thread.sleep(50);
        gate.complete(null);
        assertEquals(50.0, a.get(5, TimeUnit.SECONDS).get("[default]tank/level").limits().get("hi").value());
        assertEquals(51.0, b.get(5, TimeUnit.SECONDS).get("[default]tank/level").limits().get("hihi").value());
        assertEquals(1, reads.stream().filter(p -> p.contains("[default]tank/level.alarms")).count());
    }

    @Test
    void aSlowerOlderReadNeverReplacesANewerOne() throws Exception {
        tag("[default]Tank/Level", "%");
        CompletableFuture<Void> slow = new CompletableFuture<>();
        List<Integer> calls = new CopyOnWriteArrayList<>();
        TagInfoReader r = new TagInfoReader(tags(paths -> {
            calls.add(calls.size());
            if (calls.size() == 1) {
                // (The first read sees the old unit, and answers last.)
                List<QualifiedValue> old = answerNow(paths);
                return slow.thenApply(x -> old);
            }
            return CompletableFuture.completedFuture(answerNow(paths));
        }));
        Future<TagInfo> first = pool.submit(() -> r.read(LEVEL));
        while (calls.isEmpty()) {
            Thread.sleep(5);
        }
        values.put("[default]tank/level.engunit", "°C");
        assertEquals("°C", r.read(LEVEL).unit());
        slow.complete(null);
        assertEquals("%", first.get(5, TimeUnit.SECONDS).unit());
        assertEquals("°C", r.read(LEVEL).unit(), "the newer read is kept");
        assertEquals(2, calls.size());
    }

    @Test
    void aReadUnderWayWhenClearedIsNotKept() throws Exception {
        tag("[default]Tank/Level", "%");
        CompletableFuture<Void> slow = new CompletableFuture<>();
        List<Integer> calls = new CopyOnWriteArrayList<>();
        TagInfoReader r = new TagInfoReader(tags(paths -> {
            calls.add(calls.size());
            List<QualifiedValue> now = answerNow(paths);
            return calls.size() == 1 ? slow.thenApply(x -> now) : CompletableFuture.completedFuture(now);
        }));
        Future<TagInfo> first = pool.submit(() -> r.read(LEVEL));
        while (calls.isEmpty()) {
            Thread.sleep(5);
        }
        r.clear();
        slow.complete(null);
        first.get(5, TimeUnit.SECONDS);
        r.read(LEVEL);
        assertEquals(2, calls.size(), "read again: the one from before the clear was not kept");
    }

    @Test
    void aCacheDropsExpiredEntriesAndStaysUnderItsSize() {
        java.util.Map<String, TagInfoReader.Entry<String>> cache = new java.util.concurrent.ConcurrentHashMap<>();
        long now = 1_000_000_000L;
        cache.put("old", new TagInfoReader.Entry<>("x", now - 61_000, 1));
        for (int i = 0; i < TagInfoReader.MAX_ENTRIES + 10; i++) {
            cache.put("t" + i, new TagInfoReader.Entry<>("x", now - TagInfoReader.MAX_ENTRIES + i, i + 2));
        }
        TagInfoReader.prune(cache, now);
        assertFalse(cache.containsKey("old"), "expired");
        assertTrue(cache.size() <= TagInfoReader.MAX_ENTRIES, "" + cache.size());
        // The oldest went first, the newest stayed.
        assertFalse(cache.containsKey("t0"));
        assertTrue(cache.containsKey("t" + (TagInfoReader.MAX_ENTRIES + 9)));
    }

    @Test
    void whatASearchReadOnceIsDroppedOnceItExpires() throws Exception {
        tag("[default]Tank/Level", "%");
        TagInfoReader r = new TagInfoReader(tags(null));
        r.read(LEVEL);
        assertEquals(1, r.sizes()[0]);
        r.pruneExpired(System.currentTimeMillis());
        assertEquals(1, r.sizes()[0], "still fresh");
        r.pruneExpired(System.currentTimeMillis() + 61_000);
        assertEquals(0, r.sizes()[0]);
    }

    @Test
    void theHistoriansOfManyTagsAreReadInOneRead() throws Exception {
        tag("[default]Tank/Level", "%");
        TagInfoReader r = new TagInfoReader(tags(null));
        int before = reads.size();
        var out = r.historyProviders(List.of(LEVEL, new PathRules.TagRef("default", List.of("Tank", "Flow"))),
            System.currentTimeMillis() + 10_000);
        assertEquals(1, reads.size() - before, "one read");
        assertEquals(2, out.size());
    }
}
