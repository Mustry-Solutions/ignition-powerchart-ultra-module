package com.mustrysolutions.powerchartultra.gateway.overlays;

import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;

import java.util.List;
import java.util.Map;

import com.inductiveautomation.ignition.common.QualifiedPath;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

class AlarmOverlayTest {

    static final TagRef FLOW = new TagRef("default", List.of("Line1", "Flow"));
    static final TagRef LEVEL = new TagRef("default", List.of("Line1", "Level"));

    @Test
    void anAlarmBelongsToThePenOfItsWholeTagPathButForCase() {
        // (The pens' map is made once per query; a pen twice on the chart is the first one.)
        TagRef again = new TagRef("default", List.of("line1", "flow"));
        Map<String, TagRef> pens = AlarmOverlay.pens(List.of(FLOW, LEVEL, again));
        assertSame(FLOW, AlarmOverlay.match(QualifiedPath.parseSafe("prov:default:/tag:Line1/Flow:/alm:Hi"), pens));
        assertSame(FLOW, AlarmOverlay.match(QualifiedPath.parseSafe("prov:Default:/tag:LINE1/FLOW:/alm:Hi"), pens));
        assertSame(LEVEL, AlarmOverlay.match(QualifiedPath.parseSafe("prov:default:/tag:Line1/Level:/alm:Lo"), pens));
        // (Another provider, a tag below a pen's or only its folder: no pen's.)
        assertNull(AlarmOverlay.match(QualifiedPath.parseSafe("prov:other:/tag:Line1/Flow:/alm:Hi"), pens));
        assertNull(AlarmOverlay.match(QualifiedPath.parseSafe("prov:default:/tag:Line1/Flow/Sub:/alm:Hi"), pens));
        assertNull(AlarmOverlay.match(QualifiedPath.parseSafe("prov:default:/tag:Line1:/alm:Hi"), pens));
        assertNull(AlarmOverlay.match(null, pens));
    }
}
