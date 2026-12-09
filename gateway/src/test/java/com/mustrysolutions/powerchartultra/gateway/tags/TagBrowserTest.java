package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.browsing.Results;
import com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.tags.browsing.NodeDescription;
import com.inductiveautomation.ignition.common.tags.config.types.TagObjectType;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/** A folder too big to show whole shows its first children by name, and says so. */
class TagBrowserTest {

    /** A provider whose folder holds {@code n} tags, named in reverse order, and two folders. */
    static TagManager tags(int n) {
        return tags(n, false);
    }

    private static TagManager tags(int n, boolean definitionFolder) {
        List<NodeDescription> kids = new ArrayList<>();
        for (int i = n - 1; i >= 0; i--) {
            kids.add(NodeDescription.newBuilder().name(String.format("Tag%05d", i)).objectType(TagObjectType.AtomicTag).build());
        }
        if (definitionFolder) {
            kids.add(NodeDescription.newBuilder().name("_types_").objectType(TagObjectType.Folder).hasChildren(true).build());
        }
        kids.add(NodeDescription.newBuilder().name("Zone").objectType(TagObjectType.UdtInstance).hasChildren(true).build());
        kids.add(NodeDescription.newBuilder().name("Area").objectType(TagObjectType.Folder).hasChildren(true).build());
        return (TagManager) Proxy.newProxyInstance(TagBrowserTest.class.getClassLoader(), new Class<?>[] {TagManager.class},
            (proxy, method, args) -> {
                if (method.getName().equals("browseAsync")) {
                    return CompletableFuture.completedFuture(Results.of(kids));
                }
                if (method.getName().equals("readAsync")) {
                    List<QualifiedValue> out = new ArrayList<>();
                    for (Object ignored : (List<?>) args[0]) {
                        out.add(new BasicQualifiedValue(null, QualityCode.Bad_NotFound));
                    }
                    return CompletableFuture.completedFuture(out);
                }
                throw new UnsupportedOperationException(method.getName());
            });
    }

    private static TagBrowser browser(TagManager tags) {
        return browser(tags, List.of("default"), new PathRules(List.of(), List.of()));
    }

    private static TagBrowser browser(TagManager tags, List<String> providers, PathRules rules) {
        return new TagBrowser(tags, () -> providers, rules, new TagInfoReader(tags),
            new TagAccess(tags), Clearance.NONE);
    }

    @Test
    void aBigFolderShowsItsFirstChildrenByNameFoldersFirstAndSaysItIsCut() throws Exception {
        TagBrowser.Listing l = browser(tags(2500)).children("[default]Plant");
        assertTrue(l.truncated());
        assertEquals(TagBrowser.MAX_CHILDREN, l.items().size());
        assertEquals("Area", l.items().get(0).name());
        assertEquals("Zone", l.items().get(1).name());
        assertEquals("Tag00000", l.items().get(2).name());
        assertEquals(String.format("Tag%05d", TagBrowser.MAX_CHILDREN - 3), l.items().get(TagBrowser.MAX_CHILDREN - 1).name());
    }

    @Test
    void aFolderThatFitsIsWhole() throws Exception {
        TagBrowser.Listing l = browser(tags(10)).children("[default]Plant");
        assertFalse(l.truncated());
        assertEquals(12, l.items().size());
    }

    @Test
    void providerAndChildExclusionsAreAppliedBeforeListing() throws Exception {
        TagBrowser browser = browser(tags(2, true), List.of("default", "Site"), new PathRules(List.of(), List.of(),
            List.of("[Site]", "[default]Area", "[default]Tag00000")));
        assertEquals(List.of("[default]"), browser.roots().stream().map(TagBrowser.Node::path).toList());
        var children = browser.children("[default]").items();
        assertEquals(List.of("Zone", "Tag00001"), children.stream().map(TagBrowser.Node::name).toList());
        assertTrue(children.get(0).folder(), "UDT instances remain expandable");
        assertThrows(Errors.Refused.class, () -> browser.children("[default]_types_"));
        assertThrows(Errors.Refused.class, () -> browser.children("[default]Area"));
    }

    /** A folder with a tag that stores history (Flow), one that does not (Setpoint) and one whose settings cannot be read (Odd). */
    private static TagManager historyAndLive() {
        List<NodeDescription> kids = List.of(
            NodeDescription.newBuilder().name("Flow").objectType(TagObjectType.AtomicTag).build(),
            NodeDescription.newBuilder().name("Setpoint").objectType(TagObjectType.AtomicTag).build(),
            NodeDescription.newBuilder().name("Odd").objectType(TagObjectType.AtomicTag).build());
        return (TagManager) Proxy.newProxyInstance(TagBrowserTest.class.getClassLoader(), new Class<?>[] {TagManager.class},
            (proxy, method, args) -> {
                if (method.getName().equals("browseAsync")) {
                    return CompletableFuture.completedFuture(Results.of(kids));
                }
                if (method.getName().equals("readAsync")) {
                    List<QualifiedValue> out = new ArrayList<>();
                    for (Object p : (List<?>) args[0]) {
                        String path = p.toString();
                        if (path.contains("Odd")) {
                            out.add(new BasicQualifiedValue(null, QualityCode.Bad_NotFound));
                        } else if (path.endsWith("historyEnabled")) {
                            out.add(new BasicQualifiedValue(path.contains("Flow")));
                        } else if (path.endsWith("historyProvider")) {
                            out.add(new BasicQualifiedValue("Core"));
                        } else {
                            out.add(new BasicQualifiedValue(null, QualityCode.Bad_NotFound));
                        }
                    }
                    return CompletableFuture.completedFuture(out);
                }
                throw new UnsupportedOperationException(method.getName());
            });
    }

    @Test
    void tagsWithoutHistoryAreListedUnlessTheConfigurationHidesThem() throws Exception {
        TagManager tags = historyAndLive();
        // (Off, as before: a tag without history is listed, for its live values.)
        var all = browser(tags, List.of("default"), new PathRules(List.of(), List.of(), List.of(), false));
        assertEquals(List.of("Flow", "Odd", "Setpoint"), all.children("[default]Plant").items().stream().map(TagBrowser.Node::name).toList());
        // Hidden: browse and search leave it out; settings that could not be read are not taken for none.
        PathRules hiding = new PathRules(List.of(), List.of(), List.of(), true);
        var some = browser(tags, List.of("default"), hiding);
        var listed = some.children("[default]Plant").items();
        assertEquals(List.of("Flow", "Odd"), listed.stream().map(TagBrowser.Node::name).toList());
        assertTrue(listed.stream().allMatch(n -> TagBrowser.shown(hiding, n)));
        var found = some.find("t", () -> false, System.currentTimeMillis() + 10_000).hits();
        assertEquals(List.of("Flow", "Odd"), found.stream().map(TagBrowser.Node::name).toList());
        // (The check right before the answer goes out leaves it out too, after a change of the configuration.)
        var setpoint = all.children("[default]Plant").items().stream().filter(n -> n.name().equals("Setpoint")).findFirst().orElseThrow();
        assertTrue(TagBrowser.shown(new PathRules(List.of(), List.of()), setpoint));
        assertFalse(TagBrowser.shown(hiding, setpoint));
        // Only what is listed: the tag itself stays within the rules, for a pen already on a chart.
        assertTrue(hiding.allowsTag(PathRules.parse("[default]Plant/Setpoint").orElseThrow()));
    }

    @Test
    void aSearchStopsAtItsDeadlineWithWhatItFound() throws Exception {
        // (A provider whose browse never answers.)
        TagManager slow = (TagManager) Proxy.newProxyInstance(TagBrowserTest.class.getClassLoader(),
            new Class<?>[] {TagManager.class}, (proxy, method, args) -> {
                if (method.getName().equals("browseAsync")) {
                    return new CompletableFuture<>();
                }
                throw new UnsupportedOperationException(method.getName());
            });
        long before = System.currentTimeMillis();
        var out = browser(slow).find("flow", () -> false, System.currentTimeMillis() + 300).toJson();
        assertTrue(System.currentTimeMillis() - before < 5_000, "answered at the deadline, not after a browse wait");
        assertFalse(out.get("complete").getAsBoolean());
        assertTrue(out.get("timedOut").getAsBoolean());
    }

    @Test
    void aSearchWithAFolderThatCouldNotBeBrowsedIsNotComplete() throws Exception {
        // (The provider's root holds Flow and the folder Zone; Zone cannot be browsed.)
        List<NodeDescription> root = List.of(
            NodeDescription.newBuilder().name("Flow").objectType(TagObjectType.AtomicTag).build(),
            NodeDescription.newBuilder().name("Zone").objectType(TagObjectType.Folder).hasChildren(true).build());
        TagManager broken = (TagManager) Proxy.newProxyInstance(TagBrowserTest.class.getClassLoader(),
            new Class<?>[] {TagManager.class}, (proxy, method, args) -> {
                if (method.getName().equals("browseAsync")) {
                    return args[0].toString().contains("Zone")
                        ? CompletableFuture.failedFuture(new IllegalStateException("provider faulted"))
                        : CompletableFuture.completedFuture(Results.of(root));
                }
                if (method.getName().equals("readAsync")) {
                    List<QualifiedValue> out = new ArrayList<>();
                    for (Object ignored : (List<?>) args[0]) {
                        out.add(new BasicQualifiedValue(null, QualityCode.Bad_NotFound));
                    }
                    return CompletableFuture.completedFuture(out);
                }
                throw new UnsupportedOperationException(method.getName());
            });
        var out = browser(broken).find("flow", () -> false, System.currentTimeMillis() + 10_000).toJson();
        assertEquals(1, out.getAsJsonArray("items").size(), out.toString());
        assertFalse(out.get("complete").getAsBoolean(), "Zone was not searched");
        assertFalse(out.has("timedOut"), "not for lack of time");
    }

    @Test
    void aSearchReplacedByANewerOneStops() {
        java.util.concurrent.atomic.AtomicInteger asked = new java.util.concurrent.atomic.AtomicInteger();
        org.junit.jupiter.api.Assertions.assertThrows(TagBrowser.Replaced.class,
            () -> browser(tags(10)).find("tag", () -> asked.incrementAndGet() > 3, System.currentTimeMillis() + 10_000).toJson());
    }
}
