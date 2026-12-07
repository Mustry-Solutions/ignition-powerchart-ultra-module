package com.mustrysolutions.powerchartultra.gateway.config;

import java.lang.reflect.Constructor;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Function;

import com.inductiveautomation.ignition.common.ImmutableBytes;
import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceBuilder;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceType;
import com.inductiveautomation.ignition.gateway.config.ConfigurationManager;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;
import com.inductiveautomation.ignition.gateway.config.DecodingException;
import com.inductiveautomation.ignition.gateway.config.ReferenceHandling;
import com.inductiveautomation.ignition.gateway.config.ResourceTypeMeta;
import com.inductiveautomation.ignition.gateway.config.actions.DefaultResourceActions;
import com.inductiveautomation.ignition.gateway.config.actions.ResourceAction;
import com.inductiveautomation.ignition.gateway.config.actions.ResourceActionSet;
import com.inductiveautomation.ignition.gateway.config.actions.StatefulModificationResponse;
import com.inductiveautomation.ignition.gateway.config.actions.StructuralModificationResponse;

/**
 * Puts {@link ConfigurationRules} in front of the create, modify, copy and rename actions of the
 * configuration resource type, on every Ignition 8.3 gateway and on 2027.
 *
 * <p>From 8.3.2 the platform has validating actions ({@code withValidatingCreate} and so on) that
 * decode the resources and answer a refusal as a validation failure: those are used when the
 * gateway has them, found by name, so the module still loads on 8.3.0 and 8.3.1, which lack them.
 * There the platform's own actions are wrapped instead: the resource is built and decoded as the
 * action would store it, checked, and refused with the same message, or handed to the action.
 * 2027 answers a refusal as {@code ValidationErrors} instead of {@code ResourceAction.ValidationFailure}
 * and spells the modify action {@code withValidatingModify} (8.3: {@code withValidatingModfy}).
 */
final class ConfigurationActions {

    private static final String CONFIG = "com.inductiveautomation.ignition.gateway.config.";
    private static final String ACTIONS = CONFIG + "actions.";

    private ConfigurationActions() {
    }

    /** Adds the checked actions to {@code actions}, the platform's validating ones where it has them. */
    static void add(ResourceActionSet.Builder actions) {
        Optional<Function<String, Object>> failure = validationFailure();
        if (failure.isPresent()) {
            Validating.add(actions, failure.get());
        } else {
            actions.create(new CheckedCreate())
                .modify(new CheckedModify())
                .copy(new CheckedCopy())
                .rename(new CheckedRename());
        }
    }

    /**
     * The platform's refusal of a validating action for a message (8.3.2 and later), or empty: a
     * {@code ResourceAction.ValidationFailure} on 8.3, a {@code ValidationErrors} on 2027.
     */
    static Optional<Function<String, Object>> validationFailure() {
        ClassLoader loader = ResourceActionSet.class.getClassLoader();
        // The validating actions first: 8.3.0 has ValidationErrors.forMessage too (checked in the
        // 8.3.0 SDK jar) but no validating actions, so that class alone does not mean 2027.
        try {
            Class.forName(ACTIONS + "DefaultResourceActions$CreateResources", false, loader);
            ResourceActionSet.Builder.class.getMethod("withValidatingCreate", Function.class);
        } catch (ClassNotFoundException | NoSuchMethodException e) {
            return Optional.empty();
        }
        try {
            Constructor<?> failure = Class.forName(ACTIONS + "ResourceAction$ValidationFailure", false, loader)
                .getConstructor(String.class);
            return Optional.of(m -> make(() -> failure.newInstance(m), m));
        } catch (ClassNotFoundException | NoSuchMethodException e) {
            // (2027.)
        }
        try {
            Method errors = Class.forName(CONFIG + "ValidationErrors", false, loader).getMethod("forMessage", String.class);
            return Optional.of(m -> make(() -> errors.invoke(null, m), m));
        } catch (ClassNotFoundException | NoSuchMethodException e) {
            return Optional.empty();
        }
    }

    private interface Reflective {
        Object get() throws ReflectiveOperationException;
    }

    private static Object make(Reflective refusal, String message) {
        try {
            return refusal.get();
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException("Cannot refuse: " + message, e);
        }
    }

    /** The platform's validating actions, reached by name (8.3.2 and later). */
    private static final class Validating {

        static void add(ResourceActionSet.Builder actions, Function<String, Object> failure) {
            Function<Optional<String>, Optional<Object>> refuse = problem -> problem.map(failure);
            with(actions, "withValidatingCreate", c -> refuse.apply(ConfigurationRules.check(decoded(c), null)));
            with(actions, modify(), c -> refuse.apply(ConfigurationRules.check(decoded(c), null)));
            with(actions, "withValidatingCopy", c -> refuse.apply(ConfigurationRules.check(
                List.of(resource(c)), (String) read(c, "oldName"))));
            with(actions, "withValidatingRename", c -> refuse.apply(ConfigurationRules.checkRename(
                resource(c), (String) read(c, "oldName"))));
        }

        /** The modify action's name: 2027 spells it right, 8.3 as {@code withValidatingModfy}. */
        static String modify() {
            try {
                ResourceActionSet.Builder.class.getMethod("withValidatingModify", Function.class);
                return "withValidatingModify";
            } catch (NoSuchMethodException e) {
                return "withValidatingModfy";
            }
        }

        private static void with(ResourceActionSet.Builder actions, String method, Function<Object, Optional<Object>> check) {
            try {
                ResourceActionSet.Builder.class.getMethod(method, Function.class).invoke(actions, check);
            } catch (InvocationTargetException e) {
                throw new IllegalStateException(method + " failed", e.getCause());
            } catch (ReflectiveOperationException e) {
                throw new IllegalStateException(method + " is not available", e);
            }
        }

        /** The decoded resources of a create or modify ({@code resources()}, each with {@code resource()}). */
        private static List<DecodedResource<ChartConfiguration>> decoded(Object resources) {
            List<DecodedResource<ChartConfiguration>> list = new ArrayList<>();
            for (Object r : (Collection<?>) read(resources, "resources")) {
                list.add(resource(r));
            }
            return list;
        }

        @SuppressWarnings("unchecked")
        private static DecodedResource<ChartConfiguration> resource(Object holder) {
            return (DecodedResource<ChartConfiguration>) read(holder, "resource");
        }

        private static Object read(Object record, String accessor) {
            try {
                return record.getClass().getMethod(accessor).invoke(record);
            } catch (ReflectiveOperationException e) {
                throw new IllegalStateException("Cannot read " + accessor + " of " + record.getClass().getName(), e);
            }
        }
    }

    // --- 8.3.0 and 8.3.1: the platform's actions, checked first -----------------------------------

    private static Optional<Resource> lookup(ConfigurationManager manager, ResourcePath path, String collection) {
        return collection == null ? manager.getResource(path) : manager.getResource(collection, path);
    }

    /** The resource type, read when an action runs (the actions are made while it is built). */
    private static ResourceTypeMeta<ChartConfiguration> meta() {
        return ChartConfiguration.META;
    }

    private static DecodedResource<ChartConfiguration> decode(ResourceBuilder b) throws DecodingException {
        return meta().getCodec().decode(b.build());
    }

    private static String unreadable(DecodingException e) {
        return "The configuration cannot be read: " + e.getMessage();
    }

    private static final class CheckedCreate implements ResourceAction.Create {
        private final ResourceAction.Create platform = new DefaultResourceActions.Create();

        @Override
        public StatefulModificationResponse create(ConfigurationManager manager, List<ResourceAction.CreateRequest> requests,
                                                   ResourceAction.ContextObject context) {
            List<DecodedResource<ChartConfiguration>> toStore = new ArrayList<>();
            for (ResourceAction.CreateRequest request : requests) {
                ResourceBuilder b = Resource.newBuilder()
                    .setResourceCollectionName(Objects.toString(request.collectionName(), meta().getPreferredCollection()))
                    .setResourcePath(request.path());
                request.builder().accept(b);
                try {
                    toStore.add(decode(b));
                } catch (DecodingException e) {
                    return refuse(unreadable(e));
                }
            }
            Optional<String> problem = ConfigurationRules.check(toStore, null);
            return problem.isPresent() ? refuse(problem.get()) : platform.create(manager, requests, context);
        }
    }

    private static final class CheckedModify implements ResourceAction.Modify {
        private final ResourceAction.Modify platform = new DefaultResourceActions.Modify();

        @Override
        public StatefulModificationResponse modify(ConfigurationManager manager, List<ResourceAction.ModifyRequest> requests,
                                                   ResourceAction.ContextObject context) {
            List<DecodedResource<ChartConfiguration>> toStore = new ArrayList<>();
            for (ResourceAction.ModifyRequest request : requests) {
                Optional<Resource> stored = lookup(manager, request.path(), request.collectionName());
                if (stored.isEmpty()) {
                    // (The platform's action answers that one as not found.)
                    continue;
                }
                ResourceBuilder b = stored.get().toBuilder().setResourceCollectionName(
                    Objects.toString(request.collectionName(), stored.get().getDefiningCollectionName()));
                request.builder().accept(b);
                try {
                    toStore.add(decode(b));
                } catch (DecodingException e) {
                    return refuse(unreadable(e));
                }
            }
            Optional<String> problem = ConfigurationRules.check(toStore, null);
            return problem.isPresent() ? refuse(problem.get()) : platform.modify(manager, requests, context);
        }
    }

    private static final class CheckedCopy implements ResourceAction.Copy {
        private final ResourceAction.Copy platform = new DefaultResourceActions.Copy();

        @Override
        public StructuralModificationResponse copy(ConfigurationManager manager, ResourceType type, String name, String newName,
                                                   String collection, String newCollection, ImmutableBytes signature,
                                                   ResourceAction.ContextObject context) {
            if (name != null && !name.isBlank()) {
                Optional<Resource> source = lookup(manager, meta().getPath(name), blankToNull(collection));
                if (source.isPresent()) {
                    ResourceBuilder b = source.get().toBuilder()
                        .setResourcePath(meta().getPath(newName == null || newName.isBlank() ? name : newName))
                        .setResourceCollectionName(newCollection == null || newCollection.isBlank()
                            ? source.get().getDefiningCollectionName() : newCollection);
                    try {
                        Optional<String> problem = ConfigurationRules.check(List.of(decode(b)), name);
                        if (problem.isPresent()) {
                            return refuseStructural(problem.get());
                        }
                    } catch (DecodingException e) {
                        return refuseStructural(unreadable(e));
                    }
                }
            }
            return platform.copy(manager, type, name, newName, collection, newCollection, signature, context);
        }
    }

    private static final class CheckedRename implements ResourceAction.Rename {
        private final ResourceAction.Rename platform = new DefaultResourceActions.Rename();

        @Override
        public StructuralModificationResponse rename(ConfigurationManager manager, ResourceType type, String name, String newName,
                                                     ReferenceHandling references, String collection,
                                                     ResourceAction.ContextObject context) {
            if (name != null && newName != null) {
                Optional<Resource> source = lookup(manager, meta().getPath(name), collection);
                if (source.isPresent()) {
                    ResourceBuilder b = source.get().toBuilder().setResourcePath(meta().getPath(newName));
                    try {
                        Optional<String> problem = ConfigurationRules.checkRename(decode(b), name);
                        if (problem.isPresent()) {
                            return refuseStructural(problem.get());
                        }
                    } catch (DecodingException e) {
                        return refuseStructural(unreadable(e));
                    }
                }
            }
            return platform.rename(manager, type, name, newName, references, collection, context);
        }
    }

    /*
     * A refusal is a failure, which 8.3.0 answers with the message as JSON, the way the page shows
     * it. (An invalid request goes through the servlet's error page, which escapes the quotes.)
     */
    private static StatefulModificationResponse refuse(String message) {
        return new StatefulModificationResponse.Failure(new IllegalArgumentException(message));
    }

    private static StructuralModificationResponse refuseStructural(String message) {
        return new StructuralModificationResponse.Failure(new IllegalArgumentException(message));
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s;
    }
}
