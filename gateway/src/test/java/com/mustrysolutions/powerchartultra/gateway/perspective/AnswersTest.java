package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.Errors;

/** A read's answer goes out under the selection it was read under; a write's as it was made. */
class AnswersTest {

    private final ConfigSelection selection = new ConfigSelection();
    private final Answers answers = new Answers(selection, LoggerEx.newBuilder().build("test.Answers"));
    private final List<String> said = new ArrayList<>();

    private final WorkRequests.Reply out = new WorkRequests.Reply() {
        @Override
        public boolean ok(JsonObject data) {
            said.add("ok: " + data);
            return true;
        }

        @Override
        public void error(String code, String message) {
            said.add(code + ": " + message);
        }

        @Override
        public void written(Committed answer) {
            said.add("written: " + answer.answer());
        }
    };

    private static JsonObject stored(String id) {
        JsonObject o = new JsonObject();
        o.addProperty("id", id);
        return o;
    }

    @Test
    void afterASwitchOfConfigurationAReadIsStaleAndANoteStoredIsAnsweredStored() {
        selection.select("broad");
        ConfigSelection.Selection arrived = selection.current();
        CompletableFuture<JsonObject> notes = new CompletableFuture<>();
        CompletableFuture<Committed> saved = new CompletableFuture<>();
        answers.read(out, "notes", arrived, notes);
        answers.written(out, "notes.save", saved);
        selection.select("restricted");
        notes.complete(stored("n1"));
        JsonObject moved = stored("n2");
        moved.addProperty("incomplete", "The note was stored at its new time, but the move is not complete.");
        saved.complete(new Committed(moved));
        assertEquals(2, said.size(), said.toString());
        assertTrue(said.get(0).startsWith("stale: "), said.toString());
        // (Asked again, the chart would store it a second time: the move's incomplete answer kept.)
        assertEquals("written: " + moved, said.get(1));
    }

    @Test
    void aReadUnderTheSelectionStillCurrentGoesOut() {
        selection.select("broad");
        assertTrue(answers.read(out, selection.current(), stored("x")));
        assertEquals(List.of("ok: {\"id\":\"x\"}"), said);
    }

    @Test
    void theReadPublisherSaysWhetherTheAnswerWentOut() {
        // (A saved chart opened is counted only when its answer went out: not stale, not after its deadline.)
        selection.select("broad");
        ConfigSelection.Selection arrived = selection.current();
        selection.select("restricted");
        assertFalse(answers.read(out, arrived, stored("x")));
        WorkRequests.Once once = new WorkRequests.Once(out);
        once.error("timeout", "The gateway did not get to this request in time.");
        assertFalse(answers.read(once, selection.current(), stored("y")));
        WorkRequests.Once fresh = new WorkRequests.Once(out);
        assertTrue(answers.read(fresh, selection.current(), stored("z")));
        assertEquals(3, said.size(), said.toString());
    }

    @Test
    void aRefusalOfTheModuleIsToldAsItIsAndThePlatformsByAReferenceOnly() {
        answers.failed(out, "history", new Errors.Refused("This tag is outside the tags this chart may use: [x]A"));
        answers.failed(out, "history", new SecurityException("User 'svc_db' on host db7.plant.local was denied"));
        assertEquals("forbidden: This tag is outside the tags this chart may use: [x]A", said.get(0));
        assertTrue(said.get(1).startsWith("forbidden: "), said.toString());
        assertFalse(said.get(1).contains("db7"), said.toString());
        assertTrue(said.get(1).contains("reference"), said.toString());
    }

    @Test
    void aWriteWhoseFinalGrantFailsIsStillAnsweredByItsAcknowledgement() {
        WorkRequests.Once once = new WorkRequests.Once(out);
        once.committed(new Committed(stored("c1")));
        answers.failed(once, "charts.update", new ConfigSelection.Changed());
        assertEquals(List.of("written: {\"id\":\"c1\"}"), said);
    }

    @Test
    void aRefusalsDetailGoesOutBesideItsMessageThroughTheOnceReply() {
        List<String> told = new ArrayList<>();
        WorkRequests.Once once = new WorkRequests.Once(new WorkRequests.Reply() {
            @Override
            public boolean ok(JsonObject data) {
                return true;
            }

            @Override
            public void error(String code, String message) {
                told.add(code + ": " + message);
            }

            @Override
            public void error(String code, String message, JsonObject detail) {
                told.add(code + ": " + message + " " + detail);
            }

            @Override
            public void written(Committed answer) {
            }
        });
        JsonObject detail = new JsonObject();
        detail.addProperty("opensLostSince", 1234L);
        answers.failed(once, "charts.delete", new com.mustrysolutions.powerchartultra.gateway.charts.ChartException(
            com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code.UNCONFIRMED, "Confirm again.", detail));
        assertEquals(List.of("unconfirmed: Confirm again. {\"opensLostSince\":1234}"), told);
    }
}
