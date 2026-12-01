package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartService;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.overlays.OverlayRequests;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/**
 * The one authorization step: every call resolves the component's selection, the configuration
 * as it is then and the session's user then. Nothing a request was allowed earlier is kept.
 */
class AuthorizationTest {

    private static final ChartUser CAROL = ChartUser.of("default", "carol", List.of("Administrator"));

    private final ConfigSelection selection = new ConfigSelection();
    private final AtomicReference<Configurations.Active> active = new AtomicReference<>();
    private final AtomicReference<ChartUser> user = new AtomicReference<>(CAROL);
    private final Authorization auth = new Authorization(selection,
        name -> Optional.ofNullable(active.get()).filter(a -> a.name().equalsIgnoreCase(name)), Configurations::notFound,
        user::get,
        () -> Clearance.NONE, a -> { });

    private static Configurations.Active config(String admin, List<String> roots, List<String> historians, String journal,
            String db) {
        ChartConfiguration c = new ChartConfiguration(db, "pcu_", admin, List.of(), List.of(), historians, roots, 20, 7,
            journal, null, List.of());
        return new Configurations.Active("default", c, db.isEmpty() ? null
            : new ChartService(null, c.permissions()), null);
    }

    private final Authorization.Tags tags = new Authorization.Tags() {
        @Override
        public java.util.concurrent.CompletableFuture<java.util.Map<String, String>> unreadable(java.util.List<TagRef> tags, Clearance clearance) {
            return java.util.concurrent.CompletableFuture.completedFuture(java.util.Map.of());
        }

        @Override
        public String historian(TagRef tag, long deadline) {
            return "Core";
        }

        @Override
        public Map<String, String> historians(List<TagRef> list, long deadline) {
            return Map.of();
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

    private ChartRequest start() {
        selection.select("default");
        active.set(config("Administrator", List.of(), List.of(), "Journal", "db"));
        return new ChartRequest(selection.current(), user.get(), Long.MAX_VALUE);
    }

    @Test
    void aReadsRulesAreThoseInForceAtEachCall() {
        ChartRequest sel = start();
        OverlayRequests.Access a = auth.reads(sel, tags);
        assertTrue(a.rules().paths().allowedTag("[default]Line2/Flow").isPresent());
        // (A browse root and an allowed historian set while the read waited.)
        active.set(config("Administrator", List.of("[default]Line1"), List.of("Core"), "Journal", "db"));
        assertTrue(a.rules().paths().allowedTag("[default]Line2/Flow").isEmpty());
        assertEquals(List.of("Core"), a.rules().paths().historians());
        assertEquals("Journal", a.alarmJournal());
        active.set(config("Administrator", List.of(), List.of(), "Other", "db"));
        assertEquals("Other", a.alarmJournal());
    }

    @Test
    void aWritersPermissionsAndUserAreThoseInForceAtEachCall() throws Exception {
        ChartRequest sel = start();
        OverlayRequests.Access a = auth.reads(sel, tags);
        assertTrue(a.writer().permissions().isAdmin(a.writer().user()));
        active.set(config("Supervisor", List.of(), List.of(), "Journal", "db"));
        assertFalse(a.writer().permissions().isAdmin(a.writer().user()));
        // (Her roles changed meanwhile: still carol, so what she may do now decides.)
        user.set(ChartUser.of("default", "carol", List.of("Supervisor")));
        assertEquals(java.util.Set.of("Supervisor"), a.writer().user().roles());
    }

    @Test
    void aRequestIsRefusedAsStaleOnceTheSessionsUserIsNoLongerWhoSentIt() throws Exception {
        ChartRequest sel = start();
        OverlayRequests.Access a = auth.reads(sel, tags);
        var charts = auth.charts(sel);
        assertEquals("carol", charts.now().user().userName());
        // (Carol signs out and bob signs in on the same station while the request waits.)
        user.set(ChartUser.of("default", "bob", List.of("Administrator")));
        for (org.junit.jupiter.api.function.Executable e : List.<org.junit.jupiter.api.function.Executable>of(
                () -> auth.now(sel), charts::now, a::writer, () -> auth.tags(sel).now(), () -> auth.sameUser(sel))) {
            ChartException x = assertThrows(ChartException.class, e);
            assertEquals(ChartException.Code.STALE, x.code());
        }
        // (A read of the request's is refused too, saying why.)
        assertTrue(assertThrows(SecurityException.class, a::rules).getMessage().contains("signed in or out"));
        // (Signed out, or the same name of another identity provider: not who sent it either.)
        user.set(ChartUser.ANONYMOUS);
        assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class, charts::now).code());
        user.set(ChartUser.of("other-idp", "carol", List.of("Administrator")));
        assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class, charts::now).code());
        // (Carol back: her request goes on.)
        user.set(CAROL);
        assertEquals("carol", charts.now().user().userName());
        // (A request bob sends now is his.)
        user.set(ChartUser.of("default", "bob", List.of("Administrator")));
        assertEquals("bob", auth.charts(new ChartRequest(sel.selection(), user.get(), Long.MAX_VALUE)).now().user()
            .userName());
    }

    @Test
    void savedChartsAreGrantedWhatTheConfigurationAllowsAtEachCall() throws Exception {
        ChartRequest sel = start();
        var charts = auth.charts(sel);
        var before = charts.now();
        assertTrue(before.charts().permissions().isAdmin(before.user()));
        active.set(config("Supervisor", List.of(), List.of(), "Journal", "db"));
        var after = charts.now();
        assertFalse(after.charts().permissions().isAdmin(after.user()));
        assertEquals(before.storage(), after.storage());
        active.set(config("Supervisor", List.of(), List.of(), "Journal", "otherdb"));
        assertNotEquals(before.storage(), charts.now().storage());
        // (No database any more: nothing to read or write.)
        active.set(config("Supervisor", List.of(), List.of(), "Journal", ""));
        var e = assertThrows(ChartException.class, charts::now);
        assertEquals(ChartException.Code.NOT_CONFIGURED, e.code());
    }

    @Test
    void theTagRulesAreThoseInForceAtEachCall() throws Exception {
        ChartRequest sel = start();
        var rules = auth.tags(sel);
        assertFalse(rules.now().restrictsRoots());
        active.set(config("Administrator", List.of("[default]Line1"), List.of(), "Journal", "db"));
        assertTrue(rules.now().restrictsRoots());
    }

    @Test
    void nothingIsGrantedOnceTheComponentSelectsAnotherConfigurationOrItIsGone() {
        ChartRequest sel = start();
        OverlayRequests.Access a = auth.reads(sel, tags);
        active.set(null);
        assertThrows(SecurityException.class, a::rules);
        assertThrows(ChartException.class, () -> auth.charts(sel).now());
        active.set(config("Administrator", List.of(), List.of(), "Journal", "db"));
        selection.select("other");
        assertThrows(SecurityException.class, a::rules);
        assertThrows(ConfigSelection.Changed.class, a::writer);
        assertThrows(ConfigSelection.Changed.class, () -> auth.charts(sel).now());
        assertThrows(ConfigSelection.Changed.class, () -> auth.tags(sel).now());
    }

    @Test
    void aConfigurationWhoseSettingsDidNotValidateIsRefusedWithWhyOnEveryUse() {
        ChartRequest sel = start();
        // (A browse root edited by hand into something that is no tag path.)
        ChartConfiguration c = new ChartConfiguration("db", "pcu_", "Administrator", List.of(), List.of(), List.of(),
            List.of("no tag path"), 20, 7, "Journal", null, List.of());
        String why = assertThrows(IllegalArgumentException.class, c::validate).getMessage();
        active.set(Configurations.Active.invalid("default", c, why));
        ChartException e = assertThrows(ChartException.class, () -> auth.now(sel));
        assertEquals(ChartException.Code.NOT_CONFIGURED, e.code());
        assertEquals(why, e.getMessage());
        assertEquals(why, active.get().chartProblem());
        // (Never a failure the gateway log has the details of: reads, saved charts and tags are refused alike.)
        assertThrows(SecurityException.class, () -> auth.reads(sel, tags).rules());
        assertEquals(why, assertThrows(ChartException.class, () -> auth.charts(sel).now()).getMessage());
        assertEquals(why, assertThrows(ChartException.class, () -> auth.tags(sel).now()).getMessage());
    }

    @Test
    void aChartUserIsToldOnlyThatTheGatewayPageSaysWhyOfAnotherConfigurationOrChartTable() {
        ChartRequest sel = start();
        ChartConfiguration c = config("Administrator", List.of(), List.of(), "Journal", "db").config();
        // (A chart table another configuration keeps, as the store says it.)
        active.set(new Configurations.Active("default", c, null, "This chart table (pcu_charts) belongs to "
            + "configuration 'Site', which may reach the same database."));
        String told = assertThrows(ChartException.class, () -> auth.charts(sel).now()).getMessage();
        assertFalse(told.contains("Site"), told);
        assertFalse(told.contains("pcu_charts"), told);
        assertTrue(told.contains("the gateway page"), told);
        assertEquals(told, active.get().chartProblem());
        // (A database's own text, likewise.)
        active.set(new Configurations.Active("default", c, new ChartService(null, c.permissions()),
            "Database connection 'db': Connection refused: dbhost.internal:5432"));
        assertFalse(active.get().chartProblem().contains("dbhost"), active.get().chartProblem());
    }

    @Test
    void aConfigurationWhoseSettingsDidNotValidateOffersNoNotes() {
        ChartConfiguration c = new ChartConfiguration("", "pcu_", "Administrator", List.of(), List.of(), List.of(),
            List.of(), 20, 7, "", null, List.of());
        ChartUser alice = ChartUser.of("default", "alice", List.of("Operator"));
        assertTrue(Authorization.rights(new Configurations.Active("default", c, null, null), alice).canNote());
        Authorization.Rights invalid = Authorization.rights(Configurations.Active.invalid("default", c,
            "A browse root is no tag path: x"), alice);
        assertFalse(invalid.canNote());
        assertFalse(invalid.canSave());
        assertFalse(invalid.canStar());
    }
}
