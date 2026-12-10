package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeoutException;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.perspective.ConfigSelection.Selection;
import com.mustrysolutions.powerchartultra.gateway.tags.TagBrowser;

/**
 * How a chart's answers go out, by what they are. A read's answer is protected data: the read
 * publisher ({@link #read}) sends it only while the component still selects the configuration the
 * request arrived under, else it is refused as stale. A write's answer is a {@link Committed}
 * ({@link #written}): sent as it is, whatever the selection, the user's access or the time is by
 * then. A failure is told as the browser reads it ({@link #failed}): the module's own refusals with
 * their own message, any other exception (the platform's, a database's) by a reference to the
 * gateway log.
 */
final class Answers {

    private final ConfigSelection selection;
    private final LoggerEx log;

    Answers(ConfigSelection selection, LoggerEx log) {
        this.selection = selection;
        this.log = log;
    }

    /**
     * The read publisher: {@code data} goes out only while the component still selects {@code sel}.
     * Whether it went out (false: refused as stale, or the request was answered already).
     */
    boolean read(WorkRequests.Reply out, Selection sel, JsonObject data) {
        if (selection.isCurrent(sel)) {
            return out.ok(data);
        }
        failed(out, "", new ConfigSelection.Changed());
        return false;
    }

    /** A read answered once read: through the read publisher, or its failure. */
    void read(WorkRequests.Reply out, String op, Selection sel, CompletableFuture<JsonObject> later) {
        later.whenComplete((data, error) -> {
            if (error != null) {
                failed(out, op, error);
            } else {
                read(out, sel, data);
            }
        });
    }

    /** A write answered once made: its answer as it is, or its failure (it was not made). */
    void written(WorkRequests.Reply out, String op, CompletableFuture<Committed> later) {
        later.whenComplete((c, error) -> {
            if (error != null) {
                failed(out, op, error);
            } else {
                out.written(c);
            }
        });
    }

    /**
     * A failure as the browser is told of it. (On a reply that recorded a write as made, the write's
     * acknowledgement goes out instead: {@link WorkRequests.Once}.)
     */
    void failed(WorkRequests.Reply out, String op, Throwable t) {
        Throwable e = t instanceof CompletionException && t.getCause() != null ? t.getCause() : t;
        if (e instanceof ChartException c) {
            out.error(c.key(), c.getMessage(), c.detail());
        } else if (e instanceof Errors.Refused) {
            out.error("forbidden", e.getMessage());
        } else if (e instanceof SecurityException) {
            // (The platform's: its text stays in the gateway log.)
            out.error("forbidden", Errors.logged(log, "The request " + op + " was refused", e));
        } else if (e instanceof Errors.Invalid) {
            out.error("invalid", e.getMessage());
        } else if (e instanceof RejectedExecutionException) {
            out.error("busy", WorkRequests.BUSY);
        } else if (e instanceof HistoryService.Busy) {
            out.error("busy", e.getMessage());
        } else if (e instanceof HistoryService.TimedOut) {
            out.error("timeout", e.getMessage());
        } else if (e instanceof TimeoutException) {
            // (A tag read that did not end by the request's deadline: browse, search or tag info.)
            out.error("timeout", "The tag provider did not answer in time.");
        } else if (e instanceof HistoryService.Superseded || e instanceof TagBrowser.Replaced
                || e instanceof ConfigSelection.Changed) {
            out.error("stale", e.getMessage());
        } else if (e instanceof Errors.Told) {
            out.error("error", e.getMessage());
        } else {
            // (Its own text, which can name hosts and tables, stays in the gateway log.)
            out.error("error", Errors.logged(log, "The request " + op + " failed", e));
        }
    }
}
