package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.io.Reader;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceType;

/**
 * What a chart reads of the platform's own configuration resources: a historian's type and an
 * identity provider's settings, each from its resource's {@code config.json}. A historian's type is
 * read once and kept while its resource stays the same (its {@code config.json} digest), and
 * forgotten when the chart's configuration changes ({@link #clear}).
 */
final class PlatformResources {

    /** The platform's identity provider resources (8.3: {@code ignition/identity-provider/<name>}). */
    static final ResourceType IDENTITY_PROVIDER = new ResourceType("ignition", "identity-provider");
    /** The platform's historian resources (8.3: {@code com.inductiveautomation.historian/historian-provider/<name>}). */
    static final ResourceType HISTORIAN_PROVIDER = new ResourceType("com.inductiveautomation.historian",
        "historian-provider");

    private static final String CONFIG = "config.json";

    /** A named resource of a type, as the gateway's configuration has it now. */
    @FunctionalInterface
    interface Source {
        Optional<Resource> named(ResourceType type, String name);
    }

    /** A historian's type as read from its resource of this digest. */
    private record Known(String digest, String type) {}

    private final Source source;
    private final Map<String, Known> types = new ConcurrentHashMap<>();

    PlatformResources(Source source) {
        this.source = source;
    }

    /**
     * A historian's type as its resource names it ({@code profile.type}), null when it cannot be
     * read. Parsed again only once the resource changed.
     */
    String historianType(String historian) {
        if (historian == null || historian.isEmpty()) {
            return null;
        }
        try {
            Optional<Resource> r = source.named(HISTORIAN_PROVIDER, historian);
            if (r.isEmpty()) {
                types.remove(historian);
                return null;
            }
            String digest = r.get().getDataDigest(CONFIG).orElse(null);
            Known k = types.get(historian);
            if (k != null && digest != null && digest.equals(k.digest())) {
                return k.type();
            }
            String type = config(r.get()).map(PlatformResources::profileType).orElse(null);
            if (digest != null) {
                types.put(historian, new Known(digest, type));
            }
            return type;
        } catch (RuntimeException e) {
            return null;
        }
    }

    /** An identity provider's settings ({@code config.json}) as text, empty when there are none. */
    Optional<String> identityProvider(String name) {
        return source.named(IDENTITY_PROVIDER, name).flatMap(PlatformResources::config);
    }

    /** The chart's configuration changed: what was kept is read again. */
    void clear() {
        types.clear();
    }

    private static Optional<String> config(Resource r) {
        return r.getDataReader(CONFIG).map(PlatformResources::readAll);
    }

    private static String profileType(String text) {
        JsonElement e = JsonParser.parseString(text);
        if (!e.isJsonObject()) {
            return null;
        }
        JsonObject o = e.getAsJsonObject();
        JsonElement profile = o.get("profile");
        if (profile == null || !profile.isJsonObject()) {
            return null;
        }
        JsonElement type = profile.getAsJsonObject().get("type");
        return type != null && type.isJsonPrimitive() ? type.getAsString() : null;
    }

    private static String readAll(Reader r) {
        try (r) {
            StringBuilder b = new StringBuilder();
            char[] buf = new char[4096];
            for (int n; (n = r.read(buf)) > 0;) {
                b.append(buf, 0, n);
            }
            return b.toString();
        } catch (java.io.IOException e) {
            return "";
        }
    }
}
