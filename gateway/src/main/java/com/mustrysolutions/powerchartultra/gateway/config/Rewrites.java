package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

import com.inductiveautomation.ignition.common.resourcecollection.ChangeOperation;
import com.inductiveautomation.ignition.common.resourcecollection.LastModification;
import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceBuilder;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceId;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceSignature;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * The module's own changes to stored configurations: a description kept as an attribute moved to
 * the resource's own description, Switch Chart Storage cleared after the Save that ticked it, and a
 * key given to a record without one. Each is made on the stored resource as it is at the moment of
 * writing and written onto that revision only ({@link #rewrite}).
 */
final class Rewrites {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Config");

    /** Who rewrote a configuration on upgrade, in its last-modification record. */
    static final String UPGRADE_ACTOR = "PowerChart Ultra upgrade";

    /** Who cleared Switch Chart Storage when the one who saved is not known. */
    static final String MODULE_ACTOR = "PowerChart Ultra";

    /** Tries of a change that keeps meeting a newer edit. */
    static final int REWRITE_TRIES = 3;

    private final GatewayContext context;

    Rewrites(GatewayContext context) {
        this.context = context;
    }

    /**
     * Gives every configuration record without a key ({@link Inventory#key}: one written by hand,
     * or made before the platform gave one) a key of its own, once, written onto the latest
     * revision only. Its chart table's claim by its name stays its own ({@link TableOwnership#keepsTable}),
     * and takes the key at its next use, or from {@link TableOwnership#recordKeys} when it does not run.
     */
    void giveKeys() {
        for (Resource r : context.getConfigurationManager().getResources(ChartConfiguration.RESOURCE_TYPE)) {
            if (Inventory.key(r) != null) {
                continue;
            }
            try {
                if (rewrite(writer(), r.getResourceName(), latest -> UPGRADE_ACTOR, Rewrites::keyGiven)) {
                    log.infof("Configuration '%s': given a key of its own, which keeps its chart table through a rename.",
                        r.getResourceName());
                }
            } catch (Exception e) {
                log.warnf("Configuration '%s': its key could not be written: %s", r.getResourceName(), e.getMessage());
            }
        }
    }

    /** The resource with a key of its own ({@code uuid}, as the platform's create writes it); empty when it has one. */
    static Optional<Resource> keyGiven(Resource r) {
        if (Inventory.key(r) != null) {
            return Optional.empty();
        }
        return Optional.of(r.toBuilder().putAttribute(com.inductiveautomation.ignition.common.util.ResourceUtil.UUID_KEY,
            UUID.randomUUID().toString()).build());
    }

    /**
     * The description a configuration kept as a "description" attribute (written by the module's
     * earlier gateway page, or by hand), when the resource has none of its own; else empty. The
     * platform's resource pages and API read only the resource's own description.
     */
    static Optional<String> legacyDescription(Resource r) {
        String own = r.getDocumentation();
        if (own != null && !own.isBlank()) {
            return Optional.empty();
        }
        return r.getAttribute("description")
            .filter(e -> e.isJsonPrimitive() && e.getAsJsonPrimitive().isString())
            .map(e -> e.getAsString().strip())
            .filter(d -> !d.isEmpty());
    }

    /** Moves descriptions kept as an attribute to the resource's own description (once, on upgrade). */
    void moveLegacyDescriptions(List<DecodedResource<ChartConfiguration>> resources) {
        for (DecodedResource<ChartConfiguration> r : resources) {
            if (legacyDescription(r.resource()).isEmpty()) {
                continue;
            }
            try {
                if (rewrite(writer(), r.name(), latest -> UPGRADE_ACTOR, Rewrites::descriptionMoved)) {
                    log.infof("Configuration '%s': its description now shows on the gateway page.", r.name());
                }
            } catch (Exception e) {
                log.warnf("Configuration '%s': its description could not be moved: %s", r.name(), e.getMessage());
            }
        }
    }

    /** The resource with its description attribute moved to its own description; empty when there is none to move. */
    static Optional<Resource> descriptionMoved(Resource r) {
        return legacyDescription(r).map(d -> r.toBuilder().setDocumentation(d).removeAttribute("description").build());
    }

    /**
     * Clears Switch Chart Storage on every configuration stored with it ticked, right after the Save
     * that ticked it (see {@link ConfigurationRules#tableChange}): a tick confirms that one Save only,
     * and never shows ticked in the next edit. The last modification keeps the one who saved.
     */
    void clearSwitchTicks(List<DecodedResource<ChartConfiguration>> resources) {
        for (DecodedResource<ChartConfiguration> r : resources) {
            if (!r.config().switchChartStorage()) {
                continue;
            }
            try {
                rewrite(writer(), r.name(), latest -> LastModification.of(latest).map(LastModification::actor)
                    .filter(a -> !a.isBlank()).orElse(MODULE_ACTOR), Rewrites::switchCleared);
            } catch (Exception e) {
                log.warnf("Configuration '%s': Switch Chart Storage could not be cleared: %s", r.name(), e.getMessage());
            }
        }
    }

    /** The resource with Switch Chart Storage cleared and every other setting as it is; empty when it is clear. */
    static Optional<Resource> switchCleared(Resource r) throws Exception {
        ChartConfiguration c = ChartConfiguration.META.getCodec().decode(r).config();
        if (!c.switchChartStorage()) {
            return Optional.empty();
        }
        ResourceBuilder b = r.toBuilder();
        ChartConfiguration.META.getCodec().encode(c.settled(), b);
        return Optional.of(b.build());
    }

    /** Where a configuration's own changes are written: the stored resource as it is now, and a push on top of one. */
    interface Writer {
        Optional<Resource> latest(String name);

        /**
         * Writes {@code changed} only if the stored resource is still at {@code base}. (The platform
         * refuses a stale base with a PushException, "MODIFY illegal: signature mismatch", 8.3.6.)
         */
        CompletableFuture<Void> push(Resource changed, ResourceSignature base) throws Exception;
    }

    private Writer writer() {
        return new Writer() {
            @Override
            public Optional<Resource> latest(String name) {
                return context.getConfigurationManager().getNamedResource(ChartConfiguration.RESOURCE_TYPE, name);
            }

            @Override
            public CompletableFuture<Void> push(Resource changed, ResourceSignature base) throws Exception {
                return context.getConfigurationManager().push(List.of(ChangeOperation.newModifyOp(changed, base)));
            }
        };
    }

    /**
     * Applies one change of the module's own (a moved description, a cleared tick) to the stored
     * configuration as it is at the moment of writing, never to an older copy: the change is made on
     * the latest resource and written only onto that revision ({@code NamedResourceHandler.modify}
     * takes the revision it finds when it writes, so an edit saved meanwhile would be overwritten
     * with the older settings). If an edit comes in between, the latest is read again and only the
     * change is applied to it. False when there was nothing (left) to change.
     */
    static boolean rewrite(Writer writer, String name, Function<Resource, String> actor,
            Change change) throws Exception {
        for (int attempt = 0; attempt < REWRITE_TRIES; attempt++) {
            Optional<Resource> latest = writer.latest(name);
            if (latest.isEmpty()) {
                return false;
            }
            Resource base = latest.get();
            Optional<Resource> changed = change.apply(base);
            if (changed.isEmpty()) {
                return false;
            }
            Resource out = LastModification.update(changed.get().toBuilder()
                .setResourceCollectionName(base.getDefiningCollectionName()).build(), actor.apply(base));
            try {
                writer.push(out, signature(base)).get(30, TimeUnit.SECONDS);
                return true;
            } catch (Exception e) {
                // Edited meanwhile (the stored revision is another now): read again and apply the
                // change to that. Any other failure is said.
                Optional<Resource> again = writer.latest(name);
                if (again.isEmpty() || again.get().getContentDigest().equals(base.getContentDigest())) {
                    throw e;
                }
            }
        }
        throw new IllegalStateException("The configuration kept changing while it was written; it is tried again on the next change.");
    }

    /** A change of the module's own to a stored configuration; empty when there is nothing to change. */
    interface Change {
        Optional<Resource> apply(Resource r) throws Exception;
    }

    /** The revision a resource is at, as the platform's own modify names it. */
    static ResourceSignature signature(Resource r) {
        return new ResourceSignature(new ResourceId(r.getDefiningCollectionName(), r.getResourcePath()), r.getContentDigest());
    }
}
