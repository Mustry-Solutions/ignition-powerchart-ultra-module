package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.auth.security.level.SecurityLevelConfig;
import com.inductiveautomation.ignition.common.browsing.Results;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.tags.browsing.NodeDescription;
import com.inductiveautomation.ignition.common.tags.config.types.TagObjectType;
import com.inductiveautomation.ignition.common.tags.model.SecurityContext;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/**
 * A tag's own read permissions decide what a session sees of it: the platform answers a read under
 * security levels that may not read the tag with Bad_AccessDenied, its value and every property alike,
 * and lists it in a browse all the same (both as 8.3.6 does). The module's own reads of tag settings
 * are made as the gateway.
 */
class TagAccessTest {

    static final Clearance OPERATOR = Clearance.of(SecurityLevelConfig.fromPaths(
        new String[] {"Public"}, new String[] {"Authenticated", "Roles", "Operator"}));
    static final Clearance ENGINEER = Clearance.of(SecurityLevelConfig.fromPaths(
        new String[] {"Public"}, new String[] {"Authenticated", "Roles", "Engineer"}));

    /** Names of tags (lower case, in any folder) only the Operator role may read. */
    private final Set<String> secured = ConcurrentHashMap.newKeySet();
    /** Property values by lower-case full path; missing: Bad_NotFound. */
    private final Map<String, Object> values = new ConcurrentHashMap<>();
    /** The security levels of the last read, and every property read (lower case). */
    private final AtomicReference<SecurityContext> lastContext = new AtomicReference<>();
    private final List<String> reads = new java.util.concurrent.CopyOnWriteArrayList<>();
    /** Providers that are down, as a remote provider is when its gateway is not connected: every path answers Bad_NotConnected. */
    private final Set<String> down = ConcurrentHashMap.newKeySet();
    /** When set, the platform answers each read with this many values fewer than asked. */
    private volatile int short1 = 0;
    /** When set, a read is never answered. */
    private volatile boolean silent;

    /** A folder [default]Plant of Flow, Dose and a folder Lab, answered as the platform does. */
    private TagManager platform() {
        List<NodeDescription> kids = List.of(
            NodeDescription.newBuilder().name("Flow").objectType(TagObjectType.AtomicTag).build(),
            NodeDescription.newBuilder().name("Dose").objectType(TagObjectType.AtomicTag).build(),
            NodeDescription.newBuilder().name("Lab").objectType(TagObjectType.Folder).hasChildren(true).build());
        return (TagManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagManager.class},
            (proxy, method, args) -> {
                if (method.getName().equals("browseAsync")) {
                    // (Listed whatever the security levels: the platform's browse does not leave a tag out.)
                    return CompletableFuture.completedFuture(Results.of(kids));
                }
                if (method.getName().equals("readAsync")) {
                    if (silent) {
                        return new CompletableFuture<>();
                    }
                    SecurityContext ctx = args.length > 1 ? (SecurityContext) args[1] : SecurityContext.emptyContext();
                    lastContext.set(ctx);
                    boolean operator = ctx.isSystem()
                        || SecurityLevelConfig.find(ctx.getSecurityLevels(), "Authenticated", "Roles", "Operator").isPresent();
                    List<QualifiedValue> out = new ArrayList<>();
                    for (Object o : (List<?>) args[0]) {
                        String k = ((TagPath) o).toStringFull().toLowerCase(Locale.ROOT);
                        reads.add(k);
                        String provider = k.substring(1, k.indexOf(']'));
                        if (down.contains(provider)) {
                            // (As 8.3.6's remote provider answers, its own text naming the other gateway.)
                            out.add(new BasicQualifiedValue(null, QualityCode.Bad_NotConnected.derive(
                                "Remote tag provider 'site-b/" + provider + "' is unavailable.")));
                            continue;
                        }
                        String tag = k.contains(".") ? k.substring(0, k.lastIndexOf('.')) : k;
                        if (secured.contains(tag.substring(tag.lastIndexOf('/') + 1)) && !operator) {
                            out.add(new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied));
                            continue;
                        }
                        Object v = values.get(k);
                        out.add(v instanceof QualityCode q ? new BasicQualifiedValue(null, q)
                            : v == null ? new BasicQualifiedValue(null, QualityCode.Bad_NotFound) : new BasicQualifiedValue(v));
                    }
                    return CompletableFuture.completedFuture(out.subList(0, Math.max(0, out.size() - short1)));
                }
                throw new UnsupportedOperationException(method.getName());
            });
    }

    private void tag(String path, Object value) {
        String p = path.toLowerCase(Locale.ROOT);
        values.put(p, value);
        values.put(p + ".name", path.substring(path.lastIndexOf('/') + 1));
        values.put(p + ".datatype", "Float8");
        values.put(p + ".historyenabled", true);
        values.put(p + ".historyprovider", "Core");
        values.put(p + ".engunit", "mg/l");
    }

    private static TagRef ref(String path) {
        return PathRules.parse(path).orElseThrow();
    }

    /** Rules of one root, under the given security levels. */
    private static TagRequests.Rules under(Clearance c) {
        return new TagRequests.Rules() {
            @Override
            public PathRules now() {
                return new PathRules(List.of("[default]Plant"), List.of());
            }

            @Override
            public Clearance clearance() {
                return c;
            }
        };
    }

    @Test
    void aTagIsUnreadableWhenThePlatformRefusesItsReadUnderTheSessionsLevels() throws Exception {
        secured.add("dose");
        tag("[default]Plant/Dose", 4.2);
        tag("[default]Plant/Flow", 110.0);
        TagAccess access = new TagAccess(platform());
        List<TagRef> refs = List.of(ref("[default]Plant/Dose"), ref("[default]Plant/Flow"), ref("[default]Plant/Gone"));
        assertEquals(Set.of("[default]plant/dose"), access.unreadable(refs, ENGINEER, Long.MAX_VALUE).keySet());
        assertEquals(ENGINEER.levels(), lastContext.get().getSecurityLevels());
        // (A tag that does not exist is not refused: its history may outlive it.)
        assertEquals(Set.of(), access.unreadable(refs, OPERATOR, Long.MAX_VALUE).keySet());
        assertEquals(Set.of("[default]plant/dose"), access.unreadable(refs, Clearance.NONE, Long.MAX_VALUE).keySet());
        assertTrue(TagAccess.denied(new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied)));
        // (The same refusals as a name read's: a subscribed value refused either way stops its pen.)
        assertTrue(TagAccess.denied(new BasicQualifiedValue(null, QualityCode.Bad_Unauthorized)));
        assertEquals(TagAccess.refusal("[default]Plant/Dose"), TagAccess.refusalOf(ref("[default]Plant/Dose"),
            new BasicQualifiedValue(null, QualityCode.Bad_Unauthorized)));
        assertFalse(TagAccess.denied(new BasicQualifiedValue(1.0, QualityCode.Bad_Disabled)));
        assertFalse(TagAccess.denied(new BasicQualifiedValue(null, QualityCode.Bad_NotFound)));
    }

    @Test
    void theModulesOwnReadsOfTagSettingsAreMadeAsTheGateway() throws Exception {
        secured.add("dose");
        tag("[default]Plant/Dose", 4.2);
        TagInfo info = new TagInfoReader(platform()).read(ref("[default]Plant/Dose"));
        assertTrue(lastContext.get().isSystem());
        assertTrue(info.exists());
    }

    @Test
    void browseAndSearchLeaveOutWhatTheSessionMayNotRead() throws Exception {
        secured.add("dose");
        tag("[default]Plant/Dose", 4.2);
        tag("[default]Plant/Flow", 110.0);
        TagManager tags = platform();
        TagRequests requests = new TagRequests(tags, () -> List.of("default"), new TagInfoReader(tags));
        JsonArray bob = requests.browse(under(ENGINEER), "[default]Plant", null, Long.MAX_VALUE).getAsJsonArray("items");
        assertFalse(bob.toString().contains("Dose"), bob.toString());
        assertTrue(bob.toString().contains("Flow"), bob.toString());
        JsonArray alice = requests.browse(under(OPERATOR), "[default]Plant", null, Long.MAX_VALUE).getAsJsonArray("items");
        assertTrue(alice.toString().contains("Dose"), alice.toString());
        assertEquals(0, requests.search(under(ENGINEER), "dose", null, requests.searchArrived(), Long.MAX_VALUE).getAsJsonArray("items")
            .size());
        // (Every folder of this provider holds the same tags.)
        assertFalse(requests.search(under(OPERATOR), "dose", null, requests.searchArrived(), Long.MAX_VALUE).getAsJsonArray("items")
            .isEmpty());
    }

    @Test
    void tagInfoOfATagTheSessionMayNotReadIsRefusedWithNothingReadFromIt() throws Exception {
        secured.add("dose");
        tag("[default]Plant/Dose", 4.2);
        TagManager tags = platform();
        TagRequests requests = new TagRequests(tags, () -> List.of("default"), new TagInfoReader(tags));
        JsonObject bob = requests.tagInfo(under(ENGINEER), 20, List.of("[default]Plant/Dose"),
            List.of("[default]Plant/Dose"), false, Long.MAX_VALUE).getAsJsonObject("items").getAsJsonObject("[default]Plant/Dose");
        assertEquals("forbidden", bob.get("error").getAsString(), bob.toString());
        assertTrue(bob.get("message").getAsString().contains("security levels"), bob.toString());
        assertFalse(bob.toString().contains("mg/l"), bob.toString());
        // (Only its read permissions were asked, by its name: no setting and no limit of it read.)
        assertTrue(reads.stream().noneMatch(r -> r.startsWith("[default]plant/dose.") && !r.equals("[default]plant/dose.name")),
            reads.toString());
        JsonObject alice = requests.tagInfo(under(OPERATOR), 20, List.of("[default]Plant/Dose"), List.of(), false, Long.MAX_VALUE)
            .getAsJsonObject("items").getAsJsonObject("[default]Plant/Dose");
        assertFalse(alice.has("error"), alice.toString());
        assertEquals("mg/l", alice.get("unit").getAsString(), alice.toString());
    }

    @Test
    void anAnswerReadWhileTheSessionsLevelsChangeIsRefused() {
        tag("[default]Plant/Flow", 110.0);
        TagManager tags = platform();
        TagRequests requests = new TagRequests(tags, () -> List.of("default"), new TagInfoReader(tags));
        AtomicReference<Clearance> levels = new AtomicReference<>(OPERATOR);
        TagRequests.Rules changing = new TagRequests.Rules() {
            @Override
            public PathRules now() {
                return new PathRules(List.of("[default]Plant"), List.of());
            }

            @Override
            public Clearance clearance() {
                // (Taken at the start; signed out by the time the answer is put together.)
                return levels.getAndSet(ENGINEER);
            }
        };
        assertThrows(SecurityException.class, () -> requests.browse(changing, "[default]Plant", null, Long.MAX_VALUE));
    }

    // ----- a read is granted only when the provider verifiably answered under the session's levels -----

    @Test
    void theProviderIsAskedForTheTagsNameNotItsValueSoABadValueIsNoRefusal() throws Exception {
        // (A device that is down: the value is bad, the provider answers the tag's configuration fine.)
        tag("[default]Plant/Flow", QualityCode.Bad_NotConnected);
        TagAccess access = new TagAccess(platform());
        assertEquals(Map.of(), access.unreadable(List.of(ref("[default]Plant/Flow")), OPERATOR, Long.MAX_VALUE));
        assertEquals(List.of("[default]plant/flow.name"), reads);
    }

    @Test
    void eachOutcomeOfTheNameRead() {
        TagRef t = ref("[default]Plant/Flow");
        // (Allowed: the provider answered.)
        assertEquals(null, TagAccess.refusalOf(t, new BasicQualifiedValue("Flow")));
        // (Refused by the tag's read permissions.)
        assertEquals(TagAccess.refusal("[default]Plant/Flow"),
            TagAccess.refusalOf(t, new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied)));
        assertEquals(TagAccess.refusal("[default]Plant/Flow"),
            TagAccess.refusalOf(t, new BasicQualifiedValue(null, QualityCode.Bad_Unauthorized)));
        // (No such tag or provider: nothing to refuse by, its history may outlive it.)
        assertEquals(null, TagAccess.refusalOf(t, new BasicQualifiedValue(null, QualityCode.Bad_NotFound)));
        // (Anything else: the provider could not say, so refused with why.)
        for (QualityCode q : List.of(QualityCode.Bad_NotConnected, QualityCode.Bad_GatewayCommOff, QualityCode.Bad_Stale,
                QualityCode.Bad_Disabled, QualityCode.Error_TimeoutExpired, QualityCode.Uncertain)) {
            String why = TagAccess.refusalOf(t, new BasicQualifiedValue(null, q));
            assertTrue(why != null && why.contains("could not say") && why.contains(q.getName()), q + ": " + why);
            // (Told apart from a refusal, so a moment's outage need not stop what goes on without it.)
            assertTrue(TagAccess.isUndecided(why), why);
            assertTrue(TagAccess.unanswered(q), q.toString());
        }
        assertTrue(TagAccess.refusalOf(t, null).contains("no answer"));
        assertTrue(TagAccess.isUndecided(TagAccess.refusalOf(t, null)));
        assertFalse(TagAccess.isUndecided(TagAccess.refusal("[default]Plant/Flow")));
        for (QualityCode q : List.of(QualityCode.Good, QualityCode.Bad_NotFound, QualityCode.Bad_AccessDenied, QualityCode.Bad_Unauthorized)) {
            assertFalse(TagAccess.unanswered(q), q.toString());
        }
    }

    @Test
    void aTagOfARemoteProviderThatIsDownIsRefusedWithWhyNeverReadAsAllowed() throws Exception {
        down.add("remote");
        tag("[default]Plant/Flow", 110.0);
        TagAccess access = new TagAccess(platform());
        Map<String, String> refused = access.unreadable(List.of(ref("[remote]Plant/Dose"), ref("[default]Plant/Flow")),
            OPERATOR, Long.MAX_VALUE);
        assertEquals(Set.of("[remote]plant/dose"), refused.keySet());
        String why = refused.get("[remote]plant/dose");
        assertTrue(why.contains("Bad_NotConnected") && why.contains("[remote]Plant/Dose"), why);
        // (The provider's own text, which names another gateway, stays out.)
        assertFalse(why.contains("site-b"), why);
    }

    @Test
    void aRemoteProviderThatIsDownRefusesItsTagsReadAlsoWithNoAllowedHistorians() {
        down.add("remote");
        TagAccess access = new TagAccess(platform());
        com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules rules =
            new com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules(
                new PathRules(List.of(), List.of()), 86_400_000L, 1, 20, 1_000_000).under(OPERATOR);
        var a = new com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Access() {
            @Override
            public CompletableFuture<Map<String, String>> unreadable(List<TagRef> tags, Clearance c) {
                return access.unreadableAsync(tags, c);
            }

            @Override
            public com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules rules() {
                return rules;
            }

            @Override
            public String historian(TagRef tag, long deadline) {
                return "Core";
            }

            @Override
            public boolean discrete(TagRef tag, long deadline) {
                return false;
            }

            @Override
            public long gapAfter(TagRef tag, long deadline) {
                return 0;
            }
        };
        SecurityException e = assertThrows(SecurityException.class, () -> com.mustrysolutions.powerchartultra.gateway
            .history.ReadAuthorization.allowedTag(a, rules, "[remote]Plant/Dose", System.currentTimeMillis() + 5_000));
        assertTrue(e.getMessage().contains("could not say"), e.getMessage());
    }

    @Test
    void tagInfoOfATagWhoseProviderIsDownSaysWhy() throws Exception {
        down.add("remote");
        TagManager tags = platform();
        TagRequests requests = new TagRequests(tags, () -> List.of("default", "remote"), new TagInfoReader(tags));
        TagRequests.Rules rules = new TagRequests.Rules() {
            @Override
            public PathRules now() {
                return new PathRules(List.of(), List.of());
            }

            @Override
            public Clearance clearance() {
                return OPERATOR;
            }
        };
        JsonObject item = requests.tagInfo(rules, 20, List.of("[remote]Plant/Dose"), List.of(), false, Long.MAX_VALUE)
            .getAsJsonObject("items").getAsJsonObject("[remote]Plant/Dose");
        assertEquals("forbidden", item.get("error").getAsString(), item.toString());
        assertTrue(item.get("message").getAsString().contains("Bad_NotConnected"), item.toString());
    }

    @Test
    void aTagTheProviderGaveNoAnswerForIsRefused() throws Exception {
        tag("[default]Plant/Flow", 110.0);
        tag("[default]Plant/Dose", 4.2);
        short1 = 1;
        Map<String, String> refused = new TagAccess(platform()).unreadable(
            List.of(ref("[default]Plant/Flow"), ref("[default]Plant/Dose")), OPERATOR, Long.MAX_VALUE);
        assertEquals(Set.of("[default]plant/dose"), refused.keySet());
        assertTrue(refused.get("[default]plant/dose").contains("no answer"));
    }

    @Test
    void aProviderThatDoesNotAnswerInTimeRefusesTheRead() {
        silent = true;
        TagAccess access = new TagAccess(platform());
        assertThrows(java.util.concurrent.TimeoutException.class, () -> access.unreadable(List.of(ref("[default]Plant/Flow")),
            OPERATOR, System.currentTimeMillis() + 200));
    }
}
