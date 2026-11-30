package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.List;
import java.util.Map;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.function.Function;

import com.codahale.metrics.health.HealthCheck;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.gateway.config.ResourceStatusDelegate;
import com.inductiveautomation.ignition.gateway.metrics.IdentifiedHealthCheckResult;

/**
 * Each configuration's state as a "status" health check, which the platform's resource API
 * returns with every configuration ({@code healthchecks.status.result}) and the gateway page
 * shows as its status badge: faulted with the reason, no database, or the saved chart count.
 */
public final class ConfigurationStatus {

    /** Name of the health check, as the platform's own pages name theirs. */
    public static final String CHECK = "status";

    /** Detail: the number of saved charts (only for a configuration that saves charts). */
    public static final String CHARTS = "charts";

    /** Detail: whether the configuration has a database connection. */
    public static final String SAVES_CHARTS = "savesCharts";

    private static volatile Function<String, HealthCheck.Result> source = name -> null;

    public static final ResourceStatusDelegate DELEGATE = new ResourceStatusDelegate() {
        @Override
        public List<String> getInstanceHealthCheckAliases() {
            return List.of(CHECK);
        }

        @Override
        public SortedMap<String, IdentifiedHealthCheckResult> getInstanceHealthChecks(ResourcePath path) {
            HealthCheck.Result r = path == null ? null : source.apply(path.getName());
            SortedMap<String, IdentifiedHealthCheckResult> out = new TreeMap<>();
            if (r != null) {
                out.put(CHECK, new IdentifiedHealthCheckResult(CHECK, r));
            }
            return out;
        }
    };

    private ConfigurationStatus() {
    }

    static void source(Function<String, HealthCheck.Result> s) {
        source = s == null ? name -> null : s;
    }

    static HealthCheck.Result healthy(String message, Map<String, Object> details) {
        HealthCheck.ResultBuilder b = HealthCheck.Result.builder().healthy().withMessage(message);
        details.forEach(b::withDetail);
        return b.build();
    }

    static HealthCheck.Result faulted(String message, Map<String, Object> details) {
        HealthCheck.ResultBuilder b = HealthCheck.Result.builder().unhealthy().withMessage(message);
        details.forEach(b::withDetail);
        return b.build();
    }
}
