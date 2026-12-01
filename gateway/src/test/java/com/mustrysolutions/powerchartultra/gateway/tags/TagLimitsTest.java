package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.alarming.config.AlarmMode;

class TagLimitsTest {

    static TagLimits.Alarm above(String name, double sp) {
        return new TagLimits.Alarm(name, "AboveValue", true, sp, null);
    }

    static TagLimits.Alarm below(String name, double sp) {
        return new TagLimits.Alarm(name, "BelowValue", true, sp, null);
    }

    static String levels(Map<String, TagLimits.Limit> m) {
        StringBuilder b = new StringBuilder();
        m.forEach((k, v) -> b.append(k).append('=').append(v.value()).append('(').append(v.alarm()).append(") "));
        return b.toString().trim();
    }

    @Test
    void fourAlarmsGiveFourLevelsByTheirSetpoints() {
        Map<String, TagLimits.Limit> m = TagLimits.fromAlarms(List.of(above("High", 80), below("Low", 42), above("Alarm 2", 87),
            below("Alarm 4", 36)));
        assertEquals("hihi=87.0(Alarm 2) hi=80.0(High) lo=42.0(Low) lolo=36.0(Alarm 4)", levels(m));
    }

    @Test
    void oneHighAlarmIsHiUnlessItIsNamedAsHiHi() {
        assertEquals("hi=82.0(High level)", levels(TagLimits.fromAlarms(List.of(above("High level", 82)))));
        assertEquals("hihi=95.0(HiHi)", levels(TagLimits.fromAlarms(List.of(above("HiHi", 95)))));
        assertEquals("hihi=95.0(Tank high high)", levels(TagLimits.fromAlarms(List.of(above("Tank high high", 95)))));
        assertEquals("hihi=95.0(LT101 HH)", levels(TagLimits.fromAlarms(List.of(above("LT101 HH", 95)))));
        assertEquals("lolo=5.0(Low-Low)", levels(TagLimits.fromAlarms(List.of(below("Low-Low", 5)))));
        // ("Flow low" is no LoLo: the second "low" is not a word on its own after a first.)
        assertEquals("lo=5.0(Flow low)", levels(TagLimits.fromAlarms(List.of(below("Flow low", 5)))));
    }

    @Test
    void anOutsideSetpointsAlarmGivesALowAndAHigh() {
        Map<String, TagLimits.Limit> m = TagLimits.fromAlarms(List.of(new TagLimits.Alarm("Band", "OutsideValues", true, 66.0, 58.0)));
        assertEquals("hi=66.0(Band) lo=58.0(Band)", levels(m));
    }

    @Test
    void disabledAlarmsOtherModesAndMissingSetpointsSetNoLevel() {
        Map<String, TagLimits.Limit> m = TagLimits.fromAlarms(List.of(
            new TagLimits.Alarm("Off", "AboveValue", false, 90.0, null),
            new TagLimits.Alarm("Between", "BetweenValues", true, 10.0, 20.0),
            new TagLimits.Alarm("Bit", "Bit", true, 1.0, null),
            new TagLimits.Alarm("Nothing", "AboveValue", true, null, null),
            new TagLimits.Alarm("NaN", "BelowValue", true, Double.NaN, null),
            new TagLimits.Alarm("No mode", null, true, 3.0, null)));
        assertTrue(m.isEmpty());
    }

    @Test
    void ofThreeHighLimitsTheLowestIsHiAndTheHighestHiHi() {
        Map<String, TagLimits.Limit> m = TagLimits.fromAlarms(List.of(above("a", 70), above("b", 90), above("c", 80)));
        assertEquals("hihi=90.0(b) hi=70.0(a)", levels(m));
    }

    @Test
    void modesReadAsTheEnumOrItsText() {
        assertEquals("AboveValue", TagLimits.modeName(AlarmMode.AboveValue));
        assertEquals("BelowValue", TagLimits.modeName("Below Setpoint"));
        assertEquals("OutsideValues", TagLimits.modeName("Outside Setpoints"));
        assertEquals(null, TagLimits.modeName(null));
    }

    @Test
    void theJsonHasEachLevelWithItsAlarm() {
        assertEquals("{\"hi\":{\"value\":82.0,\"alarm\":\"High level\"}}",
            TagLimits.toJson(TagLimits.fromAlarms(List.of(above("High level", 82)))).toString());
    }
}
