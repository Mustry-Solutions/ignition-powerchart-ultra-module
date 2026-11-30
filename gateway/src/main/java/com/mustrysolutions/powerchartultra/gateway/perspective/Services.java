package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;

import com.inductiveautomation.ignition.gateway.model.GatewayContext;

import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.QueryThreads;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;

/**
 * What every chart on every session shares: the gateway, the configurations and the
 * module's threads. {@code requests} starts the component's requests and answers those that
 * never block (init, live, and the start of history, bars, export pages, notes and alarms);
 * {@code queries} the historian reads they fan out to (separate, so a request waiting on its
 * reads never starves them), {@code scheduler} the live batches and the history requests'
 * deadlines, {@code reads} each session's share of the query threads, and {@code work} each
 * session's share of the threads for work that can block on something else (saved charts on the
 * chart database, share roles on the user source, browse, search, tag info and export starts on
 * the tag providers). {@code queryThreads} keeps
 * a historian that stops answering from taking every query thread.
 */
public record Services(GatewayContext context, Configurations configurations, ExecutorService requests,
        ExecutorService queries, ScheduledExecutorService scheduler, ReadQueue.Sessions reads,
        ReadQueue.Sessions work, QueryThreads queryThreads) {}
