package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;

import com.inductiveautomation.ignition.gateway.model.GatewayContext;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartViews;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.QueryThreads;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;

/**
 * What every chart on every session shares: the gateway, the configurations and the
 * module's threads. {@code requests} starts the component's requests and answers those that
 * never block (init, live, and the start of history, bars, export pages, notes and alarms);
 * {@code scheduler} the live batches and the history requests' deadlines, {@code reads} each
 * session's share of the query threads (the historian reads, on threads of their own, so a
 * request waiting on its reads never starves them), and {@code work} each
 * session's share of the threads for work that can block on something else (saved charts on the
 * chart database, share roles on the user source, browse, search, tag info and export starts on
 * the tag providers), each answered at its deadline at the latest. {@code lookups} runs the user
 * source's role lookups, waited for a bounded time, so one that hangs never keeps a work thread.
 * {@code queryThreads} keeps a historian that stops answering from taking every query thread.
 * {@code views} counts the opens of saved charts after their answer went, on a thread of its own.
 */
public record Services(GatewayContext context, Configurations configurations, ExecutorService requests,
        ScheduledExecutorService scheduler, ReadQueue.Sessions reads,
        ReadQueue.Sessions work, ExecutorService lookups, QueryThreads queryThreads, ChartViews views) {}
