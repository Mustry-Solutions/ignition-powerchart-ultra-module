package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.charts.SavedChartRequests;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.HistorianType;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization;
import com.mustrysolutions.powerchartultra.gateway.overlays.OverlayRequests;
import com.mustrysolutions.powerchartultra.gateway.perspective.ConfigSelection.Selection;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;
import com.mustrysolutions.powerchartultra.gateway.tags.TagRequests;

/**
 * The one authorization step of a chart's requests: what a request may do at this moment. A
 * request carries the selection it arrived under; {@link #now} resolves, every time it is asked,
 * whether the component still selects it (its generation), the configuration of that name as it
 * is now (its rules, permissions and chart table; one whose settings did not validate is refused
 * with why), the session's user now and the security levels
 * the session holds now, which decide by each tag's own read permissions which tags it may read
 * ({@link TagAccess}). Nothing of it is
 * kept: every reply that carries protected data and every write asks again right before it goes
 * out or writes, and the operation then checks its own object against what it got (the chart the
 * user may read or change, each tag and the historian its data came from, the range actually
 * read): {@link HistoryRequests}, {@link OverlayRequests}, {@link SavedChartRequests},
 * {@link TagRequests}. So an admin role, a browse root or an allowed historian changed while a
 * request waited applies to that request's answer.
 */
final class Authorization {

    /** What a request may do now: the selection it arrived under (still the component's), the configuration in force, the user. */
    record Grant(Selection selection, Configurations.Active active, ChartUser user) {}

    /** What the chart's tags say, for the checks of history reads; each read waits until {@code deadline} at most. */
    interface Tags {
        /** Of these tags, those {@code clearance} may not read, without waiting (see {@link TagAccess#unreadableAsync}). */
        CompletableFuture<Set<String>> unreadable(List<TagRef> tags, Clearance clearance);

        String historian(TagRef tag, long deadline) throws Exception;

        Map<String, String> historians(List<TagRef> tags, long deadline) throws Exception;

        boolean discrete(TagRef tag, long deadline);

        /** Whether the tag's own data type is text. */
        default boolean text(TagRef tag, long deadline) {
            return false;
        }

        long gapAfter(TagRef tag, long deadline);

        /** What is known of the historian's aggregates (see {@code HistorianType}). */
        default HistorianType historianType(String historian) {
            return HistorianType.UNKNOWN;
        }
    }

    private final ConfigSelection selection;
    private final Function<String, Optional<Configurations.Active>> configurations;
    private final Function<String, String> notRunning;
    private final Supplier<ChartUser> user;
    private final Supplier<Clearance> clearance;
    private final Consumer<Configurations.Active> noticed;

    /**
     * @param configurations the configuration of a name as it is now
     * @param user           the session's user now
     * @param clearance      the session's security levels now
     * @param noticed        told of every configuration used (to forget what was read under another)
     */
    Authorization(ConfigSelection selection, Function<String, Optional<Configurations.Active>> configurations,
            Supplier<ChartUser> user, Supplier<Clearance> clearance, Consumer<Configurations.Active> noticed) {
        this(selection, configurations, name -> "No PowerChart Ultra configuration named '" + name + "'. Create it on "
            + "the gateway under Services > PowerChart Ultra, or set the component's configuration prop.", user,
            clearance, noticed);
    }

    /** @param notRunning why no configuration of a name runs (none has it, or its name is shared but for case) */
    Authorization(ConfigSelection selection, Function<String, Optional<Configurations.Active>> configurations,
            Function<String, String> notRunning, Supplier<ChartUser> user, Supplier<Clearance> clearance,
            Consumer<Configurations.Active> noticed) {
        this.selection = selection;
        this.configurations = configurations;
        this.notRunning = notRunning;
        this.user = user;
        this.clearance = clearance;
        this.noticed = noticed;
    }

    /** What the chart may offer a user under a configuration, for the {@code init} answer. */
    record Rights(boolean canSave, boolean canShare, boolean canStar, boolean isAdmin, boolean canNote) {}

    /**
     * What {@code user} may do under the configuration {@code a} as it is now: saving, sharing and
     * stars only with a chart store, notes only under settings that validated (every note request
     * is refused under others, see {@link #now}).
     */
    static Rights rights(Configurations.Active a, ChartUser user) {
        var p = a.permissions();
        return new Rights(a.charts() != null && p.canSave(user), a.charts() != null && p.canShare(user),
            a.charts() != null && user.authenticated(), p.isAdmin(user), !a.invalid() && p.canNote(user));
    }

    /** The session's security levels now (none when they cannot be told). */
    Clearance clearance() {
        Clearance c = clearance.get();
        return c == null ? Clearance.NONE : c;
    }

    /**
     * What a request under {@code sel} may do now: {@link ConfigSelection.Changed} once the
     * component selects another configuration, and a refusal saying why when the configuration
     * is not there (not text, not found, disabled).
     */
    Grant now(Selection sel) throws ChartException {
        selection.check(sel);
        String name = sel.name();
        if (ConfigSelection.notText(name)) {
            throw new ChartException(Code.NOT_CONFIGURED, ConfigSelection.NOT_TEXT);
        }
        Configurations.Active act = configurations.apply(name).orElseThrow(() -> new ChartException(Code.NOT_CONFIGURED,
            notRunning.apply(name)));
        if (act.invalid()) {
            // (Its settings did not validate: nothing it would allow is known, so nothing is.)
            throw new ChartException(Code.NOT_CONFIGURED, act.problem());
        }
        noticed.accept(act);
        return new Grant(sel, act, user.get());
    }

    /** As {@link #now}, for checks that take no refusal of their own: one goes as a {@link SecurityException}. */
    private Grant reading(Selection sel) {
        try {
            return now(sel);
        } catch (ConfigSelection.Changed e) {
            throw new SecurityException("The chart's configuration changed while this was read.");
        } catch (ChartException e) {
            throw new SecurityException("This chart's configuration no longer exists.");
        }
    }

    /** What reads of history, bars, exports, notes and alarms under {@code sel} may do, asked afresh each time. */
    OverlayRequests.Access reads(Selection sel, Tags tags) {
        return new OverlayRequests.Access() {
            @Override
            public ReadAuthorization.Rules rules() {
                return reading(sel).active().readRules().under(clearance());
            }

            @Override
            public CompletableFuture<Set<String>> unreadable(List<TagRef> list, Clearance c) {
                return tags.unreadable(list, c);
            }

            @Override
            public OverlayRequests.Writer writer() {
                Grant g = reading(sel);
                return new OverlayRequests.Writer(g.active().permissions(), g.user());
            }

            @Override
            public String alarmJournal() {
                return reading(sel).active().config().alarmJournal();
            }

            @Override
            public String historian(TagRef tag, long deadline) throws Exception {
                return tags.historian(tag, deadline);
            }

            @Override
            public Map<String, String> historians(List<TagRef> list, long deadline) throws Exception {
                return tags.historians(list, deadline);
            }

            @Override
            public boolean discrete(TagRef tag, long deadline) {
                return tags.discrete(tag, deadline);
            }

            @Override
            public boolean text(TagRef tag, long deadline) {
                return tags.text(tag, deadline);
            }

            @Override
            public long gapAfter(TagRef tag, long deadline) {
                return tags.gapAfter(tag, deadline);
            }

            @Override
            public HistorianType historianType(String historian) {
                return tags.historianType(historian);
            }
        };
    }

    /** What saved-chart requests under {@code sel} may do, asked afresh each time. */
    SavedChartRequests.Authority charts(Selection sel) {
        return () -> {
            Grant g = now(sel);
            Configurations.Active a = g.active();
            if (a.charts() == null) {
                throw new ChartException(Code.NOT_CONFIGURED, a.problem() != null ? a.chartProblem()
                    : "Configuration '" + a.name() + "' has no database connection, so charts cannot be saved.");
            }
            return new SavedChartRequests.Grant(a.charts(), Configurations.storageKey(a.config()), g.user(),
                a.config().penLimit(), a.pathRules());
        };
    }

    /** The tag rules for browse, search and tag info under {@code sel}, and the session's security levels, asked afresh each time. */
    TagRequests.Rules tags(Selection sel) {
        return new TagRequests.Rules() {
            @Override
            public com.mustrysolutions.powerchartultra.gateway.tags.PathRules now() throws Exception {
                return Authorization.this.now(sel).active().pathRules();
            }

            @Override
            public Clearance clearance() {
                return Authorization.this.clearance();
            }
        };
    }
}
