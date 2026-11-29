package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;

import com.inductiveautomation.ignition.gateway.model.GatewayContext;

import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;

/**
 * What every chart on every session shares: the gateway, the configurations and the
 * module's threads. {@code requests} runs the component's requests, {@code queries} the
 * historian reads they fan out to (separate, so a request waiting on its reads never
 * starves them), {@code scheduler} the live batches and the history requests' deadlines,
 * {@code reads} each session's share of the query threads.
 */
public record Services(GatewayContext context, Configurations configurations, ExecutorService requests,
        ExecutorService queries, ScheduledExecutorService scheduler, ReadQueue.Sessions reads) {}
