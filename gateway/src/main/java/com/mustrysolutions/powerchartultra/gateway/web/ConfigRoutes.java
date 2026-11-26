package com.mustrysolutions.powerchartultra.gateway.web;

import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.gateway.dataroutes.HttpMethod;
import com.inductiveautomation.ignition.gateway.dataroutes.PermissionType;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.dataroutes.RouteGroup;

import com.mustrysolutions.powerchartultra.gateway.config.Configurations;

/**
 * What the gateway page (Services > PowerChart Ultra) needs beyond the platform's resource API,
 * mounted at {@code /data/powerchart-ultra/}: the form, and Test Connection. Listing, creating,
 * editing, renaming, copying, enabling and deleting go through the platform's own
 * {@code /data/api/v1/resources} routes, like every native resource page. Reading needs the
 * gateway's read permission, a test its write permission (it may create the tables).
 */
public final class ConfigRoutes {

    private final Configurations configurations;
    private final Supplier<ConfigurationForm.Choices> choices;

    public ConfigRoutes(Configurations configurations, Supplier<ConfigurationForm.Choices> choices) {
        this.configurations = configurations;
        this.choices = choices;
    }

    public void mount(RouteGroup routes) {
        routes.newRoute("/configuration-form")
            .method(HttpMethod.GET)
            .type(RouteGroup.TYPE_JSON)
            .requirePermission(PermissionType.READ)
            .nocache()
            .handler((req, res) -> ConfigurationForm.build(choices.get()).toString())
            .mount();
        routes.newRoute("/configurations/test")
            .method(HttpMethod.POST)
            .type(RouteGroup.TYPE_JSON)
            .requirePermission(PermissionType.WRITE)
            .nocache()
            .handler((req, res) -> {
                String name = name(req);
                if (name == null) {
                    res.setStatus(400);
                    return error("Expected {\"name\": ...}.");
                }
                Configurations.TestResult r = configurations.test(name);
                JsonObject out = new JsonObject();
                out.addProperty("ok", r.ok());
                out.addProperty("message", r.message());
                out.addProperty("charts", r.charts());
                return out.toString();
            })
            .mount();
    }

    private static String name(RequestContext req) {
        try {
            JsonElement e = JsonParser.parseString(req.readBody());
            if (e.isJsonObject() && e.getAsJsonObject().has("name") && e.getAsJsonObject().get("name").isJsonPrimitive()) {
                return e.getAsJsonObject().get("name").getAsString();
            }
        } catch (Exception ignored) {
            // Answered as a bad request.
        }
        return null;
    }

    private static String error(String message) {
        JsonObject o = new JsonObject();
        o.addProperty("error", message);
        return o.toString();
    }
}
