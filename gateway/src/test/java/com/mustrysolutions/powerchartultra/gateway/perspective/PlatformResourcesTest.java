package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;

import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceType;
import org.junit.jupiter.api.Test;

/** A historian's type is read from its resource once, and again once that resource changed. */
class PlatformResourcesTest {

    private static Resource resource(ResourceType type, String name, String json) {
        return Resource.newBuilder()
            .setResourcePath(new ResourcePath(type, name))
            .setResourceCollectionName("core")
            .setApplicationScope("G")
            .putData("config.json", json.getBytes(StandardCharsets.UTF_8))
            .build();
    }

    /** The gateway's resources, counting how often a resource's settings were read. */
    private final Map<String, Resource> resources = new HashMap<>();
    private final AtomicInteger read = new AtomicInteger();
    private final PlatformResources platform = new PlatformResources((type, name) ->
        Optional.ofNullable(resources.get(type.typeId() + "/" + name)).map(this::counted));

    /** The resource, its settings' reads counted. */
    private Resource counted(Resource r) {
        return (Resource) java.lang.reflect.Proxy.newProxyInstance(Resource.class.getClassLoader(),
            new Class<?>[] {Resource.class}, (proxy, m, args) -> {
                if (m.getName().equals("getDataReader")) {
                    read.incrementAndGet();
                }
                try {
                    return m.invoke(r, args);
                } catch (java.lang.reflect.InvocationTargetException e) {
                    throw e.getCause();
                }
            });
    }

    private void historian(String name, String json) {
        resources.put(PlatformResources.HISTORIAN_PROVIDER.typeId() + "/" + name,
            resource(PlatformResources.HISTORIAN_PROVIDER, name, json));
    }

    @Test
    void aHistoriansTypeIsKeptUntilItsResourceChanges() {
        historian("Core", "{\"profile\":{\"type\":\"CoreHistorian\"},\"settings\":{}}");
        assertEquals("CoreHistorian", platform.historianType("Core"));
        assertEquals("CoreHistorian", platform.historianType("Core"));
        // (The same resource: read once.)
        assertEquals(1, read.get());
        historian("Core", "{\"profile\":{\"type\":\"TimescaleHistorian\"}}");
        assertEquals("TimescaleHistorian", platform.historianType("Core"));
        assertEquals(2, read.get());
        // (The chart's configuration changed: read again.)
        platform.clear();
        assertEquals("TimescaleHistorian", platform.historianType("Core"));
        assertEquals(3, read.get());
        // (Removed: none.)
        resources.clear();
        assertNull(platform.historianType("Core"));
    }

    @Test
    void aHistorianWithoutATypeOrUnreadableHasNone() {
        historian("Broken", "not json");
        historian("Bare", "{\"settings\":{}}");
        assertNull(platform.historianType("Broken"));
        assertNull(platform.historianType("Bare"));
        assertNull(platform.historianType("Missing"));
        assertNull(platform.historianType(null));
        assertNull(platform.historianType(""));
        platform.clear();
        assertNull(platform.historianType("Bare"));
    }

    @Test
    void anIdentityProvidersSettingsAreItsConfigText() {
        resources.put(PlatformResources.IDENTITY_PROVIDER.typeId() + "/default",
            resource(PlatformResources.IDENTITY_PROVIDER, "default", "{\"profile\":{\"type\":\"internal\"}}"));
        assertEquals("{\"profile\":{\"type\":\"internal\"}}", platform.identityProvider("default").orElse(""));
        assertEquals(Optional.empty(), platform.identityProvider("other"));
    }
}
