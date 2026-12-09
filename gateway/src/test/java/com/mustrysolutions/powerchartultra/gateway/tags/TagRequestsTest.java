package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import com.inductiveautomation.ignition.common.browsing.Results;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.tags.browsing.NodeDescription;
import com.inductiveautomation.ignition.common.tags.config.types.TagObjectType;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import org.junit.jupiter.api.Test;

/**
 * Browse, search and tag info answer under the rules in force once the tags have been read, and by
 * the tags' historians as the tags say now, never as cached.
 */
class TagRequestsTest {

    private static final long FAR = Long.MAX_VALUE;

    private final TagManager tags = TagBrowserTest.tags(10);
    private final TagRequests requests = new TagRequests(tags, () -> List.of("default"), new TagInfoReader(tags));

    /** Rules that change once the request has started: {@code first} at its start, {@code then} afterwards. */
    private static TagRequests.Rules changing(PathRules first, PathRules then) {
        AtomicInteger calls = new AtomicInteger();
        return () -> calls.getAndIncrement() == 0 ? first : then;
    }

    private static PathRules roots(String... roots) {
        return new PathRules(List.of(roots), List.of());
    }

    @Test
    void aFolderBrowsedWhileTheRootsNarrowShowsOnlyWhatTheyAllowNow() throws Exception {
        JsonArray all = requests.browse(changing(roots("[default]Plant"), roots("[default]Plant")), "[default]Plant", null, FAR)
            .getAsJsonArray("items");
        assertEquals(12, all.size());
        JsonArray now = requests.browse(changing(roots("[default]Plant"), roots("[default]Plant/Zone")), "[default]Plant", null, FAR)
            .getAsJsonArray("items");
        assertEquals(1, now.size(), now.toString());
        assertEquals("[default]Plant/Zone", now.get(0).getAsJsonObject().get("path").getAsString());
        assertThrows(SecurityException.class, () -> requests.browse(changing(roots("[default]Plant"),
            roots("[default]Other")), "[default]Plant", null, FAR));
    }

    @Test
    void aSearchWhileTheRootsChangeFindsOnlyWhatTheyAllowNow() throws Exception {
        // (Every folder of this provider holds the same ten tags.)
        assertTrue(requests.search(changing(roots("[default]Plant"), roots("[default]Plant")), "tag", null,
            requests.searchArrived(), FAR).getAsJsonArray("items").size() >= 10);
        assertEquals(0, requests.search(changing(roots("[default]Plant"), roots("[default]Other")), "tag", null,
            requests.searchArrived(), FAR).getAsJsonArray("items").size());
    }

    @Test
    void tagInfoReadWhileTheRootsChangeRefusesWhatTheyNoLongerAllow() throws Exception {
        JsonObject items = requests.tagInfo(changing(roots("[default]Plant"), roots("[default]Other")), 20,
            List.of("[default]Plant/Tag00001"), List.of(), false, FAR).getAsJsonObject("items");
        assertEquals("forbidden", items.getAsJsonObject("[default]Plant/Tag00001").get("error").getAsString());
        JsonObject kept = requests.tagInfo(changing(roots("[default]Plant"), roots("[default]Plant")), 20,
            List.of("[default]Plant/Tag00001"), List.of(), false, FAR).getAsJsonObject("items");
        // (Allowed still: this provider has no such tag.)
        assertEquals("notFound", kept.getAsJsonObject("[default]Plant/Tag00001").get("error").getAsString());
    }

    @Test
    void everyTagInfoItemIsKeyedByThePathAsAskedSpacesAndAll() throws Exception {
        List<String> asked = List.of("[default]Plant/Tag00001 ", "[default] Plant/Tag00001", "[default]Other/Tag00001 ");
        JsonObject items = requests.tagInfo(changing(roots("[default]Plant"), roots("[default]Plant")), 20, asked,
            List.of(), false, FAR).getAsJsonObject("items");
        assertEquals(new java.util.TreeSet<>(asked), items.keySet());
        assertEquals("notFound", items.getAsJsonObject("[default]Plant/Tag00001 ").get("error").getAsString());
        assertEquals("notFound", items.getAsJsonObject("[default] Plant/Tag00001").get("error").getAsString());
        assertEquals("forbidden", items.getAsJsonObject("[default]Other/Tag00001 ").get("error").getAsString());
        // (Refused once read, as asked too.)
        JsonObject later = requests.tagInfo(changing(roots("[default]Plant"), roots("[default]Other")), 20,
            List.of(" [default]Plant/Tag00001"), List.of(), false, FAR).getAsJsonObject("items");
        assertEquals(java.util.Set.of(" [default]Plant/Tag00001"), later.keySet());
        assertEquals("forbidden", later.getAsJsonObject(" [default]Plant/Tag00001").get("error").getAsString());
    }

    // ----- the tags' historians as the tags say now -----

    /** Property values by lower-case full path ({@code [default]Plant/Flow.historyProvider}); missing: Bad_NotFound. */
    private final Map<String, Object> values = new ConcurrentHashMap<>();
    /** Every property read, lower case, in order. */
    private final List<String> reads = new CopyOnWriteArrayList<>();
    /** Runs when a tag's alarms are read (its limits), before the answer. */
    private volatile Runnable onAlarms = () -> { };
    /** Runs when a tag's history settings are read (browse and search read them for what they found). */
    private volatile Runnable onHistory = () -> { };
    /** Tags the session may not read by their read permissions now, lower-case full path. */
    private final java.util.Set<String> denied = ConcurrentHashMap.newKeySet();

    /** Reads of a property this matches (lower-case full path) are never answered. */
    private volatile java.util.function.Predicate<String> hangs = k -> false;

    private void tag(String path, String historian) {
        String p = path.toLowerCase(Locale.ROOT);
        values.put(p + ".datatype", "Float8");
        values.put(p + ".historyenabled", true);
        values.put(p + ".historyprovider", historian);
    }

    private void historian(String path, String historian) {
        values.put(path.toLowerCase(Locale.ROOT) + ".historyprovider", historian);
    }

    /** A folder of these tags, answered from {@link #values}. */
    private TagManager live(List<NodeDescription> kids) {
        return (TagManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagManager.class},
            (proxy, method, args) -> {
                if (method.getName().equals("browseAsync")) {
                    return CompletableFuture.completedFuture(Results.of(kids));
                }
                if (method.getName().equals("readAsync")) {
                    for (Object o : (List<?>) args[0]) {
                        if (hangs.test(((TagPath) o).toStringFull().toLowerCase(Locale.ROOT))) {
                            return new CompletableFuture<>();
                        }
                    }
                    List<QualifiedValue> out = new ArrayList<>();
                    for (Object o : (List<?>) args[0]) {
                        String k = ((TagPath) o).toStringFull().toLowerCase(Locale.ROOT);
                        reads.add(k);
                        if (k.endsWith(".alarms")) {
                            onAlarms.run();
                        }
                        if (k.endsWith(".historyprovider")) {
                            onHistory.run();
                        }
                        // (A tag's name is read only for its read permissions, see TagAccess.)
                        if (k.endsWith(".name") && denied.contains(k.substring(0, k.length() - ".name".length()))) {
                            out.add(new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied));
                            continue;
                        }
                        Object v = values.get(k);
                        out.add(v == null ? new BasicQualifiedValue(null, QualityCode.Bad_NotFound) : new BasicQualifiedValue(v));
                    }
                    return CompletableFuture.completedFuture(out);
                }
                throw new UnsupportedOperationException(method.getName());
            });
    }

    private static NodeDescription leaf(String name) {
        return NodeDescription.newBuilder().name(name).objectType(TagObjectType.AtomicTag).build();
    }

    private static TagRequests.Rules historians(String... allowed) {
        PathRules r = new PathRules(List.of(), List.of(allowed));
        return () -> r;
    }

    private TagRequests liveRequests() {
        TagManager t = live(List.of(leaf("Flow")));
        return new TagRequests(t, () -> List.of("default"), new TagInfoReader(t));
    }

    @Test
    void tagInfoReadsNoLimitsOfATagWhoseHistorianIsNoLongerAllowedThoughTheCacheSaysOtherwise() throws Exception {
        tag("[default]Plant/Flow", "Core");
        TagRequests r = liveRequests();
        JsonObject first = r.tagInfo(historians("Core"), 20, List.of("[default]Plant/Flow"), List.of(), false, FAR)
            .getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertEquals("Core", first.get("historyProvider").getAsString());
        // (The tag moves to a historian this chart may not read; its info is in the cache for a minute.)
        historian("[default]Plant/Flow", "Other");
        reads.clear();
        JsonObject now = r.tagInfo(historians("Core"), 20, List.of("[default]Plant/Flow"), List.of("[default]Plant/Flow"),
            true, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertEquals("forbidden", now.get("error").getAsString(), now.toString());
        assertTrue(reads.stream().noneMatch(k -> k.endsWith(".alarms")), "its alarms were not read: " + reads);
    }

    @Test
    void aTagWhoseHistorianChangesWhileItsLimitsAreReadIsRefusedOrSentWithoutThem() throws Exception {
        tag("[default]Plant/Flow", "Core");
        TagRequests r = liveRequests();
        onAlarms = () -> historian("[default]Plant/Flow", "Other");
        JsonObject gone = r.tagInfo(historians("Core"), 20, List.of("[default]Plant/Flow"), List.of("[default]Plant/Flow"),
            true, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertEquals("forbidden", gone.get("error").getAsString(), gone.toString());
        // (To another historian the chart may read: the info, with that historian, but not limits read under the first.)
        historian("[default]Plant/Flow", "Core");
        onAlarms = () -> historian("[default]Plant/Flow", "Core2");
        r = liveRequests();
        JsonObject moved = r.tagInfo(historians("Core", "Core2"), 20, List.of("[default]Plant/Flow"),
            List.of("[default]Plant/Flow"), true, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertEquals("Core2", moved.get("historyProvider").getAsString(), moved.toString());
        assertTrue(!moved.has("limits"), moved.toString());
        // (Unchanged: its limits go with it.)
        onAlarms = () -> { };
        historian("[default]Plant/Flow", "Core");
        JsonObject kept = r.tagInfo(historians("Core", "Core2"), 20, List.of("[default]Plant/Flow"),
            List.of("[default]Plant/Flow"), false, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertTrue(kept.has("limits"), kept.toString());
    }

    @Test
    void aTagWhoseHistorySettingIsUnknownGetsNoLimitsWhileHistoriansAreNamedAndIsToldWhy() throws Exception {
        // (Its historyEnabled cannot be read; its historian is one this chart may not read.)
        tag("[default]Plant/Flow", "Secret");
        values.remove("[default]plant/flow.historyenabled");
        TagRequests r = liveRequests();
        JsonObject refused = r.tagInfo(historians("Core"), 20, List.of("[default]Plant/Flow"),
            List.of("[default]Plant/Flow"), true, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertEquals("forbidden", refused.get("error").getAsString(), refused.toString());
        assertTrue(refused.get("message").getAsString().contains("cannot be read"), refused.toString());
        assertTrue(reads.stream().noneMatch(k -> k.endsWith(".alarms")), "its alarms were not read: " + reads);
        assertEquals(0, r.browse(historians("Core"), "[default]Plant", null, FAR).getAsJsonArray("items").size());
        // (No historians named: nothing to establish, its info and limits go out.)
        JsonObject open = liveRequests().tagInfo(historians(), 20, List.of("[default]Plant/Flow"),
            List.of("[default]Plant/Flow"), true, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertTrue(open.has("limits"), open.toString());
        // (A tag that says it stores no history is shown with its limits, whatever historian it names.)
        values.put("[default]plant/flow.historyenabled", false);
        JsonObject none = liveRequests().tagInfo(historians("Core"), 20, List.of("[default]Plant/Flow"),
            List.of("[default]Plant/Flow"), true, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertTrue(none.has("limits"), none.toString());
    }

    @Test
    void aTagStoringHistoryWhoseHistorianCannotBeReadIsRefusedWhileHistoriansAreNamed() throws Exception {
        tag("[default]Plant/Flow", "Core");
        values.remove("[default]plant/flow.historyprovider");
        JsonObject refused = liveRequests().tagInfo(historians("Core"), 20, List.of("[default]Plant/Flow"),
            List.of("[default]Plant/Flow"), true, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertEquals("forbidden", refused.get("error").getAsString(), refused.toString());
        assertTrue(refused.get("message").getAsString().contains("cannot be read"), refused.toString());
    }

    @Test
    void browseAndSearchLeaveOutATagMovedToAHistorianNotAllowedThoughTheCacheSaysOtherwise() throws Exception {
        // (Every folder holds the tag Flow: the search finds it at the top of the provider.)
        tag("[default]Plant/Flow", "Core");
        tag("[default]Flow", "Core");
        TagRequests r = liveRequests();
        assertEquals(1, r.browse(historians("Core"), "[default]Plant", null, FAR).getAsJsonArray("items").size());
        assertTrue(r.search(historians("Core"), "flow", null, r.searchArrived(), FAR).getAsJsonArray("items").size() > 0);
        historian("[default]Plant/Flow", "Other");
        historian("[default]Flow", "Other");
        assertEquals(0, r.browse(historians("Core"), "[default]Plant", null, FAR).getAsJsonArray("items").size());
        assertEquals(0, r.search(historians("Core"), "flow", null, r.searchArrived(), FAR).getAsJsonArray("items").size());
    }

    /** The names of what a browse or search answered. */
    private static List<String> names(JsonObject answer) {
        List<String> out = new ArrayList<>();
        answer.getAsJsonArray("items").forEach(e -> out.add(e.getAsJsonObject().get("name").getAsString()));
        return out;
    }

    @Test
    void aChartsOwnChoiceOverridesWhetherBrowseAndSearchLeaveOutTagsWithoutHistoryEitherWay() throws Exception {
        // (Flow stores history and Setpoint none, in every folder: the search finds them at the top too.)
        for (String folder : List.of("[default]Plant/", "[default]")) {
            tag(folder + "Flow", "Core");
            values.put((folder + "Setpoint").toLowerCase(Locale.ROOT) + ".datatype", "Float8");
            values.put((folder + "Setpoint").toLowerCase(Locale.ROOT) + ".historyenabled", false);
        }
        TagManager t = live(List.of(leaf("Flow"), leaf("Setpoint")));
        TagRequests r = new TagRequests(t, () -> List.of("default"), new TagInfoReader(t));
        PathRules hides = new PathRules(List.of(), List.of(), List.of(), true);
        PathRules shows = new PathRules(List.of(), List.of(), List.of(), false);
        TagRequests.Rules hiding = () -> hides;
        TagRequests.Rules showing = () -> shows;
        // Not set: the configuration's.
        assertEquals(List.of("Flow"), names(r.browse(hiding, "[default]Plant", null, FAR)));
        assertEquals(List.of("Flow", "Setpoint"), names(r.browse(showing, "[default]Plant", null, FAR)));
        // Set: the chart's, either way.
        assertEquals(List.of("Flow", "Setpoint"), names(r.browse(hiding, "[default]Plant", false, FAR)));
        assertEquals(List.of("Flow"), names(r.browse(showing, "[default]Plant", true, FAR)));
        assertEquals(0, names(r.search(hiding, "setpoint", null, r.searchArrived(), FAR)).size());
        assertTrue(names(r.search(hiding, "setpoint", false, r.searchArrived(), FAR)).contains("Setpoint"));
        assertEquals(0, names(r.search(showing, "setpoint", true, r.searchArrived(), FAR)).size());
        // Only what is listed: the roots in force when the answer goes out still decide.
        assertThrows(SecurityException.class, () -> r.browse(changing(roots("[default]Plant"), roots("[default]Other")),
            "[default]Plant", false, FAR));
        // And the session's security levels: read under one, answered only while it still holds them.
        AtomicInteger asked = new AtomicInteger();
        TagRequests.Rules levelsChange = new TagRequests.Rules() {
            @Override
            public PathRules now() {
                return hides;
            }

            @Override
            public TagAccess.Clearance clearance() {
                return asked.getAndIncrement() == 0 ? TagAccessTest.OPERATOR : TagAccessTest.ENGINEER;
            }
        };
        Exception e = assertThrows(SecurityException.class, () -> r.browse(levelsChange, "[default]Plant", false, FAR));
        assertTrue(e.getMessage().contains("security levels changed"), e.getMessage());
        asked.set(0);
        e = assertThrows(SecurityException.class, () -> r.search(levelsChange, "setpoint", false, r.searchArrived(), FAR));
        assertTrue(e.getMessage().contains("security levels changed"), e.getMessage());
    }

    @Test
    void aSearchOfAFolderCutAtItsLimitSaysItIsNotCompleteThoughNothingIsLeftToWalk() throws Exception {
        // (One flat folder with more tags than a search walks; the only match lies past the cut.)
        List<NodeDescription> kids = new ArrayList<>();
        for (int i = 0; i < TagBrowser.SEARCH_MAX_NODES + 10; i++) {
            kids.add(leaf(String.format("Tag%05d", i)));
        }
        kids.add(leaf("Zz_Match"));
        TagManager t = live(kids);
        TagRequests r = new TagRequests(t, () -> List.of("default"), new TagInfoReader(t));
        JsonObject out = r.search(historians(), "match", null, r.searchArrived(), FAR);
        assertEquals(0, out.getAsJsonArray("items").size());
        assertTrue(!out.get("complete").getAsBoolean(), out.get("complete").toString());
    }

    @Test
    void aTagWhoseReadPermissionsAreTightenedWhileItsFolderIsBrowsedOrSearchedIsLeftOut() throws Exception {
        // (Every folder holds the tag Flow: the search finds it at the top of the provider.)
        tag("[default]Plant/Flow", "Core");
        tag("[default]Flow", "Core");
        TagRequests r = liveRequests();
        assertEquals(1, r.browse(historians(), "[default]Plant", null, FAR).getAsJsonArray("items").size());
        assertTrue(r.search(historians(), "flow", null, r.searchArrived(), FAR).getAsJsonArray("items").size() > 0);
        // Its read permissions are tightened while its history settings are read: after the browser
        // checked it, before its path and settings go out.
        onHistory = () -> {
            denied.add("[default]plant/flow");
            denied.add("[default]flow");
        };
        assertEquals(0, r.browse(historians(), "[default]Plant", null, FAR).getAsJsonArray("items").size());
        denied.clear();
        assertEquals(0, r.search(historians(), "flow", null, r.searchArrived(), FAR).getAsJsonArray("items").size());
        // (Not tightened: shown again.)
        onHistory = () -> { };
        denied.clear();
        assertEquals(1, r.browse(historians(), "[default]Plant", null, FAR).getAsJsonArray("items").size());
    }

    // ----- tag info ends by the request's deadline -----

    @Test
    void tagInfoWhoseTagProviderDoesNotAnswerEndsByTheRequestsDeadline() throws Exception {
        tag("[default]Plant/Flow", "Core");
        // (Its permissions, its info, its history settings, its limits: each one not answered in turn.)
        for (String hung : List.of("[default]plant/flow.name", "[default]plant/flow.datatype",
                "[default]plant/flow.historyprovider", "[default]plant/flow.alarms")) {
            hangs = k -> k.equals(hung);
            TagRequests r = liveRequests();
            long started = System.currentTimeMillis();
            assertThrows(java.util.concurrent.TimeoutException.class, () -> r.tagInfo(historians("Core"), 20,
                List.of("[default]Plant/Flow"), List.of("[default]Plant/Flow"), true, started + 300), hung);
            long took = System.currentTimeMillis() - started;
            assertTrue(took < 5_000, hung + " waited " + took + " ms");
        }
        // (A limits read cut short keeps nothing: the next one reads them.)
        hangs = k -> k.endsWith(".alarms");
        TagRequests r = liveRequests();
        assertThrows(java.util.concurrent.TimeoutException.class, () -> r.tagInfo(historians("Core"), 20,
            List.of("[default]Plant/Flow"), List.of("[default]Plant/Flow"), false, System.currentTimeMillis() + 300));
        hangs = k -> false;
        reads.clear();
        JsonObject item = r.tagInfo(historians("Core"), 20, List.of("[default]Plant/Flow"), List.of("[default]Plant/Flow"),
            false, FAR).getAsJsonObject("items").getAsJsonObject("[default]Plant/Flow");
        assertTrue(item.has("limits"), item.toString());
        assertTrue(reads.stream().anyMatch(k -> k.endsWith(".alarms")), "read again: " + reads);
    }

    @Test
    void tagInfoReadPastItsDeadlineSendsNoAnswer() throws Exception {
        tag("[default]Plant/Flow", "Core");
        TagRequests r = liveRequests();
        PathRules rules = new PathRules(List.of(), List.of("Core"));
        AtomicInteger calls = new AtomicInteger();
        long deadline = System.currentTimeMillis() + 200;
        // (Every read answered at once; the rules asked right before the answer come after the deadline.)
        TagRequests.Rules late = () -> {
            if (calls.getAndIncrement() > 0) {
                Thread.sleep(Math.max(0, deadline - System.currentTimeMillis()) + 50);
            }
            return rules;
        };
        assertThrows(java.util.concurrent.TimeoutException.class, () -> r.tagInfo(late, 20, List.of("[default]Plant/Flow"),
            List.of(), false, deadline));
    }
}
