package com.mustrysolutions.powerchartultra.gateway.web;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.SchemaUtil;

import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;

/**
 * The gateway page's form, in the field format of the platform's {@code GeneratedForm}
 * (ignition-gateway-lib), made from the JSON schema the platform derives from the annotations on
 * {@link ChartConfiguration} ({@code SchemaUtil.fromType}). The schema gives each field's label,
 * help, category, input type, default, range and pattern; this adds the choices only the running
 * gateway knows (database connections, alarm journals) and the General card the platform puts
 * on every resource form. Lists are edited as text, one entry per line.
 */
public final class ConfigurationForm {

    /** The cards in order; the last two are collapsed behind "Show Advanced" on a new configuration. */
    static final List<String> CATEGORIES = List.of("GENERAL", "SAVED CHARTS", "PERMISSIONS", "TAGS AND HISTORIANS",
        "OVERLAYS", "DISPLAY", "LIMITS");

    static final List<String> ADVANCED = List.of("DISPLAY", "LIMITS");

    /** A configuration name, as {@code ConfigurationRules} checks it. */
    static final String NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$";

    /** What the running gateway offers; names used by stored configurations but missing are added. */
    public record Choices(List<String> connections, List<String> journals, List<String> historians,
                          List<String> tagProviders, Collection<ChartConfiguration> stored) {}

    private ConfigurationForm() {
    }

    public static JsonObject build(Choices choices) {
        JsonObject schema = SchemaUtil.fromType(ChartConfiguration.class);
        JsonObject properties = schema.getAsJsonObject("properties");
        List<JsonObject> fields = new ArrayList<>(general());
        for (Map.Entry<String, JsonElement> p : properties.entrySet()) {
            fields.add(field(p.getKey(), p.getValue().getAsJsonObject(), choices));
        }
        // Stable: within a card, fields keep the order of the record.
        fields.sort((a, b) -> Integer.compare(CATEGORIES.indexOf(a.get("category").getAsString()),
            CATEGORIES.indexOf(b.get("category").getAsString())));
        JsonObject out = new JsonObject();
        JsonArray f = new JsonArray();
        fields.forEach(f::add);
        out.add("fields", f);
        out.add("advancedGroups", strings(ADVANCED));
        JsonObject defaults = new JsonObject();
        defaults.add("config", formValues(ChartConfiguration.DEFAULT));
        out.add("defaults", defaults);
        return out;
    }

    /** A configuration as the form edits it: lists as text, one entry per line. */
    public static JsonObject formValues(ChartConfiguration c) {
        JsonObject o = new JsonObject();
        o.addProperty("databaseConnection", c.databaseConnection());
        o.addProperty("tablePrefix", c.tablePrefix());
        o.addProperty("adminRole", c.adminRole());
        o.addProperty("saveRoles", String.join("\n", c.saveRoles()));
        o.addProperty("shareRoles", String.join("\n", c.shareRoles()));
        o.addProperty("historianProviders", String.join("\n", c.historianProviders()));
        o.addProperty("browseRoots", String.join("\n", c.browseRoots()));
        o.addProperty("maxPens", c.maxPens());
        o.addProperty("maxRangeDays", c.maxRangeDays());
        o.addProperty("alarmJournal", c.alarmJournal());
        o.addProperty("maxExportPoints", c.maxExportPoints());
        o.addProperty("noteRoles", String.join("\n", c.noteRoles()));
        o.addProperty("stateColors", String.join("\n", c.stateColors()));
        return o;
    }

    /** Name, description and enabled, as on the platform's own resource forms. */
    private static List<JsonObject> general() {
        JsonObject name = base("name", "text", "Name *", "GENERAL",
            "The chart component's configuration prop names it, such as default. Renaming does not move saved "
                + "charts: after a rename, set the components' configuration prop to the new name.");
        JsonObject ny = yup("string", "");
        JsonArray nv = new JsonArray();
        nv.add(validation("trim"));
        nv.add(validation("required"));
        nv.add(matches(NAME_PATTERN, "1 to 64 letters, digits, spaces, dots, dashes or underscores, starting with a "
            + "letter or digit."));
        ny.add("validations", nv);
        name.add("yup", ny);

        JsonObject description = base("description", "textarea", "Description", "GENERAL", null);
        description.add("yup", yup("string", ""));

        JsonObject enabled = base("enabled", "checkbox", "Enabled", "GENERAL", null);
        enabled.addProperty("inputLabel", "Charts may use this configuration.");
        JsonObject ey = new JsonObject();
        ey.addProperty("type", "boolean");
        ey.addProperty("default", true);
        enabled.add("yup", ey);
        return List.of(name, description, enabled);
    }

    private static JsonObject field(String key, JsonObject p, Choices choices) {
        JsonObject form = p.getAsJsonObject("x-form");
        String fieldType = form.get("fieldType").getAsString();
        String label = form.get("label").getAsString();
        String description = p.has("description") ? p.get("description").getAsString() : "";
        boolean list = "array".equals(p.get("type").getAsString());
        boolean number = "number".equals(p.get("type").getAsString());
        if ("historianProviders".equals(key) && !choices.historians().isEmpty()) {
            description += " Historians on this gateway: " + String.join(", ", choices.historians()) + ".";
        }
        if ("browseRoots".equals(key) && !choices.tagProviders().isEmpty()) {
            description += " Tag providers: " + String.join(", ", choices.tagProviders()) + ".";
        }
        JsonObject f = base("config." + key, fieldType.toLowerCase(Locale.ROOT), label,
            form.get("category").getAsString().toUpperCase(Locale.ROOT), description);
        if ("SELECT".equals(fieldType)) {
            List<String> known = "alarmJournal".equals(key) ? choices.journals() : choices.connections();
            Set<String> used = new LinkedHashSet<>();
            for (ChartConfiguration c : choices.stored()) {
                used.add("alarmJournal".equals(key) ? c.alarmJournal() : c.databaseConnection());
            }
            JsonObject settings = new JsonObject();
            settings.add("selectOptions", options(known, used));
            f.add("settings", settings);
        }
        JsonObject y;
        if (number) {
            y = yup("number", p.has("default") ? p.get("default").getAsNumber() : null);
            long min = p.get("minimum").getAsLong();
            long max = p.get("maximum").getAsLong();
            String range = String.format(Locale.ROOT, "%s must be from %,d to %,d.", label, min, max);
            JsonArray v = new JsonArray();
            v.add(validation("required"));
            v.add(validation("integer", label + " must be a whole number."));
            v.add(validation("min", min, range));
            v.add(validation("max", max, range));
            y.add("validations", v);
        } else {
            y = yup("string", !list && p.has("default") ? p.get("default").getAsString() : "");
            if (p.has("pattern")) {
                JsonArray v = new JsonArray();
                v.add(validation("trim"));
                v.add(matches(p.get("pattern").getAsString(),
                    "Letters, digits and underscores, starting with a letter (at most 20)."));
                y.add("validations", v);
            }
        }
        f.add("yup", y);
        return f;
    }

    private static JsonArray options(List<String> known, Set<String> used) {
        JsonArray out = new JsonArray();
        out.add(option("None", ""));
        known.forEach(n -> out.add(option(n, n)));
        for (String u : used) {
            if (!u.isEmpty() && known.stream().noneMatch(u::equalsIgnoreCase)) {
                out.add(option(u + " (missing)", u));
            }
        }
        return out;
    }

    private static JsonObject option(String label, String value) {
        JsonObject o = new JsonObject();
        o.addProperty("label", label);
        o.addProperty("value", value);
        return o;
    }

    private static JsonObject base(String fieldName, String inputType, String label, String category,
                                   String description) {
        JsonObject f = new JsonObject();
        f.addProperty("fieldName", fieldName);
        f.addProperty("inputType", inputType);
        f.addProperty("label", label);
        f.addProperty("category", category);
        if (description != null && !description.isEmpty()) {
            f.addProperty("description", description);
        }
        return f;
    }

    private static JsonObject yup(String type, Object dflt) {
        JsonObject y = new JsonObject();
        y.addProperty("type", type);
        if (dflt instanceof Number n) {
            y.addProperty("default", n);
        } else if (dflt instanceof String s) {
            y.addProperty("default", s);
        }
        return y;
    }

    private static JsonObject validation(String type, Object... params) {
        JsonObject v = new JsonObject();
        v.addProperty("type", type);
        if (params.length > 0) {
            JsonArray a = new JsonArray();
            for (Object p : params) {
                if (p instanceof Number n) {
                    a.add(n);
                } else {
                    a.add(String.valueOf(p));
                }
            }
            v.add("params", a);
        }
        return v;
    }

    private static JsonObject matches(String regex, String message) {
        JsonObject v = new JsonObject();
        v.addProperty("type", "matches");
        JsonArray a = new JsonArray();
        a.add(regex);
        JsonObject m = new JsonObject();
        m.addProperty("message", message);
        a.add(m);
        v.add("params", a);
        return v;
    }

    private static JsonArray strings(List<String> values) {
        JsonArray a = new JsonArray();
        values.forEach(a::add);
        return a;
    }
}
