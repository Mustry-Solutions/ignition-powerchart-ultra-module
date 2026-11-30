package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import org.junit.jupiter.api.Test;

/** Browse, search and tag info answer under the rules in force once the tags have been read. */
class TagRequestsTest {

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
        JsonArray all = requests.browse(changing(roots("[default]Plant"), roots("[default]Plant")), "[default]Plant")
            .getAsJsonArray("items");
        assertEquals(12, all.size());
        JsonArray now = requests.browse(changing(roots("[default]Plant"), roots("[default]Plant/Zone")), "[default]Plant")
            .getAsJsonArray("items");
        assertEquals(1, now.size(), now.toString());
        assertEquals("[default]Plant/Zone", now.get(0).getAsJsonObject().get("path").getAsString());
        assertThrows(SecurityException.class, () -> requests.browse(changing(roots("[default]Plant"),
            roots("[default]Other")), "[default]Plant"));
    }

    @Test
    void aSearchWhileTheRootsChangeFindsOnlyWhatTheyAllowNow() throws Exception {
        // (Every folder of this provider holds the same ten tags.)
        assertTrue(requests.search(changing(roots("[default]Plant"), roots("[default]Plant")), "tag",
            requests.searchArrived()).getAsJsonArray("items").size() >= 10);
        assertEquals(0, requests.search(changing(roots("[default]Plant"), roots("[default]Other")), "tag",
            requests.searchArrived()).getAsJsonArray("items").size());
    }

    @Test
    void tagInfoReadWhileTheRootsChangeRefusesWhatTheyNoLongerAllow() throws Exception {
        JsonObject items = requests.tagInfo(changing(roots("[default]Plant"), roots("[default]Other")), 20,
            List.of("[default]Plant/Tag00001"), List.of(), false).getAsJsonObject("items");
        assertEquals("forbidden", items.getAsJsonObject("[default]Plant/Tag00001").get("error").getAsString());
        JsonObject kept = requests.tagInfo(changing(roots("[default]Plant"), roots("[default]Plant")), 20,
            List.of("[default]Plant/Tag00001"), List.of(), false).getAsJsonObject("items");
        // (Allowed still: this provider has no such tag.)
        assertEquals("notFound", kept.getAsJsonObject("[default]Plant/Tag00001").get("error").getAsString());
    }
}
