package com.mustrysolutions.powerchartultra.gateway;

import com.inductiveautomation.ignition.common.gson.JsonObject;

/**
 * The answer to a write that was made (a saved chart stored, changed or deleted, a star, a note
 * stored or removed): its acknowledgement, which says only what may be told of the write whatever
 * the grant is when it goes out. A write records it the moment its statement commits, before any
 * read that only adds to its answer, and from then on its request is answered with it or with a
 * fuller answer of the same write, never with a failure, a timeout or {@code stale}: not at its
 * deadline, not when a later read fails, not once the user's access or the component's
 * configuration changed. (Asked again, the browser would make the change a second time.)
 *
 * <p>The answer to a read is protected data instead (a plain {@link JsonObject}): it goes out only
 * while the request may still see it, checked right before it is sent. The two never turn into
 * each other: a read publisher takes no {@code Committed}, a write's answer is no read.
 */
public record Committed(JsonObject answer) {
}
