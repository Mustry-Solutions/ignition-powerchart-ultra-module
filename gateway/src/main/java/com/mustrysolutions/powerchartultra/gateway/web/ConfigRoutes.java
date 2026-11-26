package com.mustrysolutions.powerchartultra.gateway.web;

import java.util.List;
import java.util.Optional;
import java.util.function.Supplier;
import java.util.regex.Pattern;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;
import com.inductiveautomation.ignition.gateway.dataroutes.HttpMethod;
import com.inductiveautomation.ignition.gateway.dataroutes.PermissionType;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.dataroutes.RouteGroup;

import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;

/**
 * JSON API of the gateway page (Services > PowerChart Ultra), mounted at
 * {@code /data/powerchart-ultra/}. Reading needs the gateway's read permission,
 * changes its write permission, as the platform's own config pages.
 */
public final class ConfigRoutes {

    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}");

    /** Names the page offers in its pickers. */
    public interface Pickers {
        List<String> connections();

        List<String> journals();

        List<String> historians();

        List<String> tagProviders();
    }

    private final Configurations configurations;
    private final Supplier<Pickers> pickers;

    public ConfigRoutes(Configurations configurations, Supplier<Pickers> pickers) {
        this.configurations = configurations;
        this.pickers = pickers;
    }

    public void mount(RouteGroup routes) {
        routes.newRoute("/configurations")
            .method(HttpMethod.GET)
            .type(RouteGroup.TYPE_JSON)
            .requirePermission(PermissionType.READ)
            .nocache()
            .handler((req, res) -> handle(res, () -> list()))
            .mount();
        post(routes, "/configurations/save", this::save);
        post(routes, "/configurations/delete", this::delete);
        post(routes, "/configurations/test", this::test);
    }

    @FunctionalInterface
    private interface Body {
        JsonElement handle(JsonObject body) throws Exception;
    }

    @FunctionalInterface
    private interface Work {
        JsonElement run() throws Exception;
    }

    private void post(RouteGroup routes, String path, Body body) {
        routes.newRoute(path)
            .method(HttpMethod.POST)
            .type(RouteGroup.TYPE_JSON)
            .requirePermission(PermissionType.WRITE)
            .nocache()
            .handler((req, res) -> handle(res, () -> body.handle(parse(req))))
            .mount();
    }

    private static String handle(jakarta.servlet.http.HttpServletResponse res, Work work) {
        try {
            return work.run().toString();
        } catch (IllegalArgumentException e) {
            res.setStatus(400);
            return error(e.getMessage());
        } catch (Exception e) {
            res.setStatus(500);
            return error(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        }
    }

    private static JsonObject parse(RequestContext req) throws Exception {
        JsonElement e = JsonParser.parseString(req.readBody());
        if (!e.isJsonObject()) {
            throw new IllegalArgumentException("Expected a JSON object.");
        }
        return e.getAsJsonObject();
    }

    private static String error(String message) {
        JsonObject o = new JsonObject();
        o.addProperty("error", message);
        return o.toString();
    }

    /** Who changed a configuration, in the resource's last-modification record. */
    static final String ACTOR = "PowerChart Ultra gateway page";

    /** The resource attributes the page sets: enabled, and the description (blank: none). */
    static java.util.function.Consumer<com.inductiveautomation.ignition.common.resourcecollection.ResourceBuilder> attributes(
            boolean enabled, String description) {
        String d = description == null ? "" : description.strip();
        return b -> {
            b.putAttribute("enabled", enabled);
            b.putAttribute("description", d);
        };
    }

    /**
     * A configuration's description: the resource's documentation, which the platform calls
     * its description, else the "description" attribute that hand-written resources carry.
     */
    static String descriptionOf(DecodedResource<ChartConfiguration> r) {
        String d = r.description();
        if (d != null && !d.isBlank()) {
            return d;
        }
        return r.resource().getAttribute("description")
            .filter(e -> e.isJsonPrimitive())
            .map(e -> e.getAsString())
            .orElse("");
    }

    JsonObject list() {
        JsonObject out = new JsonObject();
        JsonArray items = new JsonArray();
        for (DecodedResource<ChartConfiguration> r : configurations.resources()) {
            JsonObject o = new JsonObject();
            o.addProperty("name", r.name());
            o.addProperty("enabled", r.enabled());
            o.addProperty("description", descriptionOf(r));
            o.add("config", toJson(r.config()));
            Optional<Configurations.Active> a = configurations.find(r.name());
            o.addProperty("running", a.isPresent());
            a.map(Configurations.Active::problem).ifPresent(p -> o.addProperty("problem", p));
            items.add(o);
        }
        out.add("items", items);
        Pickers p = pickers.get();
        out.add("connections", array(p.connections()));
        out.add("journals", array(p.journals()));
        out.add("historians", array(p.historians()));
        out.add("tagProviders", array(p.tagProviders()));
        return out;
    }

    private JsonObject save(JsonObject body) throws Exception {
        String original = str(body, "originalName");
        String name = requireName(str(body, "name"));
        boolean enabled = !body.has("enabled") || body.get("enabled").getAsBoolean();
        JsonObject c = body.has("config") && body.get("config").isJsonObject()
            ? body.getAsJsonObject("config") : new JsonObject();
        ChartConfiguration config = fromJson(c).validate();
        String description = str(body, "description");
        if (config.savesCharts()) {
            // One chart table per configuration: another with the same database and prefix
            // would see these charts under its own admin and save roles.
            for (var r : configurations.resources()) {
                if (r.name().equalsIgnoreCase(name) || (original != null && r.name().equalsIgnoreCase(original))) {
                    continue;
                }
                if (r.config().savesCharts() && Configurations.storageKey(r.config()).equals(Configurations.storageKey(config))) {
                    throw new IllegalArgumentException("Configuration '" + r.name() + "' already stores its charts in database '"
                        + config.databaseConnection() + "' with table prefix '" + config.tablePrefix()
                        + "'. Choose another table prefix.");
                }
            }
        }
        boolean exists = configurations.handler().findResource(name).isPresent();
        if (original == null || original.isBlank()) {
            if (exists) {
                throw new IllegalArgumentException("A configuration named '" + name + "' already exists.");
            }
            configurations.handler().create(name, config, ACTOR, attributes(enabled, description)).get();
        } else {
            if (configurations.handler().findResource(original).isEmpty()) {
                throw new IllegalArgumentException("No configuration named '" + original + "'.");
            }
            if (!original.equals(name)) {
                if (exists && !original.equalsIgnoreCase(name)) {
                    throw new IllegalArgumentException("A configuration named '" + name + "' already exists.");
                }
                configurations.handler().renameAndModify(original, name, config, ACTOR, attributes(enabled, description)).get();
            } else {
                configurations.handler().modify(name, config, ACTOR, attributes(enabled, description)).get();
            }
        }
        JsonObject out = new JsonObject();
        out.addProperty("name", name);
        return out;
    }

    private JsonObject delete(JsonObject body) throws Exception {
        String name = requireName(str(body, "name"));
        if (configurations.handler().findResource(name).isEmpty()) {
            throw new IllegalArgumentException("No configuration named '" + name + "'.");
        }
        configurations.handler().delete(name).get();
        JsonObject out = new JsonObject();
        out.addProperty("deleted", name);
        return out;
    }

    private JsonObject test(JsonObject body) {
        Configurations.TestResult r = configurations.test(requireName(str(body, "name")));
        JsonObject out = new JsonObject();
        out.addProperty("ok", r.ok());
        out.addProperty("message", r.message());
        out.addProperty("charts", r.charts());
        return out;
    }

    static String requireName(String name) {
        if (name == null || !NAME.matcher(name.trim()).matches()) {
            throw new IllegalArgumentException("A name has 1 to 64 letters, digits, spaces, dots, dashes or "
                + "underscores, and starts with a letter or digit.");
        }
        return name.trim();
    }

    static JsonObject toJson(ChartConfiguration c) {
        JsonObject o = new JsonObject();
        o.addProperty("databaseConnection", c.databaseConnection());
        o.addProperty("tablePrefix", c.tablePrefix());
        o.addProperty("adminRole", c.adminRole());
        o.add("saveRoles", array(c.saveRoles()));
        o.add("shareRoles", array(c.shareRoles()));
        o.add("historianProviders", array(c.historianProviders()));
        o.add("browseRoots", array(c.browseRoots()));
        o.addProperty("maxPens", c.maxPens());
        o.addProperty("maxRangeDays", c.maxRangeDays());
        o.addProperty("alarmJournal", c.alarmJournal());
        o.addProperty("maxExportPoints", c.maxExportPoints());
        o.add("noteRoles", array(c.noteRoles()));
        o.add("stateColors", array(c.stateColors()));
        return o;
    }

    static ChartConfiguration fromJson(JsonObject o) {
        return new ChartConfiguration(str(o, "databaseConnection"), str(o, "tablePrefix"), str(o, "adminRole"),
            strings(o, "saveRoles"), strings(o, "shareRoles"), strings(o, "historianProviders"),
            strings(o, "browseRoots"), integer(o, "maxPens"), integer(o, "maxRangeDays"), str(o, "alarmJournal"),
            integer(o, "maxExportPoints"), strings(o, "noteRoles"), strings(o, "stateColors"));
    }

    private static String str(JsonObject o, String key) {
        JsonElement e = o.get(key);
        return e != null && e.isJsonPrimitive() ? e.getAsString() : null;
    }

    private static Integer integer(JsonObject o, String key) {
        JsonElement e = o.get(key);
        if (e == null || !e.isJsonPrimitive()) {
            return null;
        }
        try {
            return (int) Math.round(Double.parseDouble(e.getAsString().trim()));
        } catch (NumberFormatException ex) {
            throw new IllegalArgumentException(key + " must be a whole number.");
        }
    }

    private static List<String> strings(JsonObject o, String key) {
        JsonElement e = o.get(key);
        if (e == null || !e.isJsonArray()) {
            return List.of();
        }
        List<String> out = new java.util.ArrayList<>();
        for (JsonElement x : e.getAsJsonArray()) {
            if (x.isJsonPrimitive()) {
                out.add(x.getAsString());
            }
        }
        return out;
    }

    private static JsonArray array(List<String> values) {
        JsonArray a = new JsonArray();
        values.forEach(a::add);
        return a;
    }
}
