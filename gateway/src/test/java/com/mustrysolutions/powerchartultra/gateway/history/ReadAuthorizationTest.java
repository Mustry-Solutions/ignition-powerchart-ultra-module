package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.auth.security.level.SecurityLevelConfig;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Pass;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.Refusals;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/** The one rule of every read: a permission pass holds for the levels it was read under, and the last check compares them. */
class ReadAuthorizationTest {

    @Test
    void everyReadIsWithinTheTimesAnyChartShowsAlsoWithoutAMaximumRange() {
        // (Maximum Range blank: no limit of the configuration's own.)
        Rules open = new com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration("", "pcu_", "", List.of(),
            List.of(), List.of(), List.of(), 5, null, "", 5000, null).readRules();
        long year = 365 * 86_400_000L;
        // (The browser's EARLIEST, LATEST and MAX_SPAN: Date.UTC(1970, 1, 1), Date.UTC(9999, 11, 31), 100 years.)
        assertEquals(2_678_400_000L, ReadAuthorization.EARLIEST);
        assertEquals(253_402_214_400_000L, ReadAuthorization.LATEST);
        assertEquals(100 * year, ReadAuthorization.MAX_SPAN);
        ReadAuthorization.checkRange(open, ReadAuthorization.EARLIEST, ReadAuthorization.EARLIEST + 100 * year);
        ReadAuthorization.checkRange(open, ReadAuthorization.LATEST - 100 * year, ReadAuthorization.LATEST);
        String why = "The time range is outside the times a chart shows: from 1 February 1970 to 31 December 9999 "
            + "(UTC), at most 100 years.";
        assertEquals(why, assertThrows(Errors.Invalid.class, () -> ReadAuthorization.checkRange(open,
            ReadAuthorization.EARLIEST - 1, ReadAuthorization.EARLIEST + year)).getMessage(), "before February 1970");
        assertEquals(why, assertThrows(Errors.Invalid.class, () -> ReadAuthorization.checkRange(open,
            ReadAuthorization.LATEST - year, ReadAuthorization.LATEST + 1)).getMessage(), "past 9999");
        assertEquals(why, assertThrows(Errors.Invalid.class, () -> ReadAuthorization.checkRange(open,
            ReadAuthorization.EARLIEST, ReadAuthorization.EARLIEST + 100 * year + 1)).getMessage(), "over 100 years");
        // (The configuration's own maximum still applies within them.)
        Rules week = new Rules(new PathRules(List.of(), List.of()), 7 * 86_400_000L, 7, 20, 1_000_000);
        assertThrows(Errors.Invalid.class, () -> ReadAuthorization.checkRange(week, ReadAuthorization.EARLIEST,
            ReadAuthorization.EARLIEST + year));
    }

    private static final Clearance OPERATOR = Clearance.of(SecurityLevelConfig.fromPaths(
        new String[] {"Authenticated", "Roles", "Operator"}));
    private static final Clearance ENGINEER = Clearance.of(SecurityLevelConfig.fromPaths(
        new String[] {"Authenticated", "Roles", "Engineer"}));
    private static final TagRef DOSE = new TagRef("default", List.of("Plant", "Dose"));
    private static final TagRef LEVEL = new TagRef("default", List.of("Tank", "Level"));

    private static Rules rules(Clearance c) {
        return new Rules(new PathRules(List.of(), List.of()), 86_400_000L, 1, 20, 1_000_000).under(c);
    }

    /** Permission reads that wait until the test answers them, each under the levels it was made under. */
    private record Read(Clearance under, CompletableFuture<Map<String, String>> answer) {}

    @Test
    void aPassIsReadAgainUnderLevelsThatChangedWhileItWasPendingAndHoldsForThose() throws Exception {
        List<Read> reads = new CopyOnWriteArrayList<>();
        AtomicReference<Clearance> levels = new AtomicReference<>(OPERATOR);
        CompletableFuture<Pass> pass = ReadAuthorization.recheck((tags, c) -> {
            Read r = new Read(c, new CompletableFuture<>());
            reads.add(r);
            return r.answer();
        }, levels::get, List.of(DOSE, LEVEL), System.currentTimeMillis() + 5_000);
        assertEquals(1, reads.size());
        assertEquals(OPERATOR, reads.get(0).under());
        // (The operator loses the role while the read is pending: its answer holds for OPERATOR only.)
        levels.set(ENGINEER);
        reads.get(0).answer().complete(Map.of());
        assertFalse(pass.isDone());
        assertEquals(2, reads.size());
        assertEquals(ENGINEER, reads.get(1).under());
        reads.get(1).answer().complete(Refusals.of(Set.of("[default]plant/dose")));
        Pass p = pass.get(1, TimeUnit.SECONDS);
        assertEquals(ENGINEER, p.clearance());
        assertTrue(p.refuses(DOSE));
        assertFalse(p.refuses(LEVEL));
        Allowed level = p.cleared(new Allowed(LEVEL, null, OPERATOR));
        assertEquals(ENGINEER, level.clearance());
        ReadAuthorization.stillAllowed(rules(ENGINEER), level);
        assertThrows(SecurityException.class, () -> p.cleared(new Allowed(DOSE, null, OPERATOR)));
    }

    @Test
    void levelsThatKeepChangingEndThePassAfterAFewReadsAndTheLastCheckRefuses() throws Exception {
        AtomicInteger asked = new AtomicInteger();
        AtomicInteger reads = new AtomicInteger();
        // (Every time the levels are asked, they are others.)
        Pass p = ReadAuthorization.recheck((tags, c) -> {
            reads.incrementAndGet();
            return CompletableFuture.completedFuture(Map.of());
        }, () -> asked.getAndIncrement() % 2 == 0 ? OPERATOR : ENGINEER, List.of(DOSE),
            System.currentTimeMillis() + 5_000).get(1, TimeUnit.SECONDS);
        assertEquals(ReadAuthorization.ATTEMPTS, reads.get());
        Allowed dose = p.cleared(new Allowed(DOSE, null, p.clearance()));
        Clearance other = p.clearance().equals(OPERATOR) ? ENGINEER : OPERATOR;
        SecurityException e = assertThrows(SecurityException.class, () -> ReadAuthorization.stillAllowed(rules(other), dose));
        assertTrue(e.getMessage().contains("security levels changed"), e.getMessage());
    }

    @Test
    void aPassNotAnsweredByItsBoundFailsAsTimedOut() {
        long before = System.currentTimeMillis();
        CompletableFuture<Pass> pass = ReadAuthorization.recheck((tags, c) -> new CompletableFuture<>(), () -> OPERATOR,
            List.of(DOSE), System.currentTimeMillis() + 200);
        ExecutionException e = assertThrows(ExecutionException.class, () -> pass.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
        assertTrue(System.currentTimeMillis() - before < 4_000);
        // (Already past it: fails at once, nothing read.)
        AtomicInteger reads = new AtomicInteger();
        assertTrue(ReadAuthorization.recheck((tags, c) -> {
            reads.incrementAndGet();
            return CompletableFuture.completedFuture(Map.of());
        }, () -> OPERATOR, List.of(DOSE), System.currentTimeMillis() - 1).isCompletedExceptionally());
        assertEquals(0, reads.get());
    }

    @Test
    void levelsThatCannotBeToldFailThePass() {
        CompletableFuture<Pass> pass = ReadAuthorization.recheck((tags, c) -> CompletableFuture.completedFuture(Map.of()),
            () -> {
                throw new SecurityException("This chart's configuration no longer exists.");
            }, List.of(DOSE), System.currentTimeMillis() + 1_000);
        ExecutionException e = assertThrows(ExecutionException.class, () -> pass.get(1, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
    }

    @Test
    void aReadAllowedAgainAfterItIsPairedWithTheLevelsOfTheLaterPass() {
        Allowed before = new Allowed(DOSE, "Core", OPERATOR);
        Allowed after = ReadAuthorization.pinned(before, new Allowed(DOSE, "core", ENGINEER));
        assertEquals("Core", after.historian());
        assertEquals(ENGINEER, after.clearance());
        ReadAuthorization.stillAllowed(rules(ENGINEER), after);
        assertThrows(SecurityException.class, () -> ReadAuthorization.stillAllowed(rules(OPERATOR), after));
    }
}
