package com.mustrysolutions.powerchartultra.gateway.history;

import com.inductiveautomation.ignition.common.model.values.QualityCode;

/**
 * A slice's Count as the historian gives it, read one way by every read that asks for one: the
 * count before a raw read ({@link CountWriter}), a line's slices ({@link WideWriter}) and bars
 * ({@link BarReader}), so they agree on which slices are known, empty or unusable.
 *
 * <p>A count is known when it is a number of no negative value (also as text: the Core historian
 * gives a String tag's count as {@code "4"}) of good quality (or none given); 0 is a slice with
 * nothing in it, and so is no value with {@code Bad_NotFound} (how the Core historian answers a
 * text tag's empty slice). Anything else, a count marked bad or uncertain (zero or not) included,
 * is no count the historian vouches for: {@link #UNUSABLE}.
 */
final class SliceCount {
    /** A slice known to hold nothing. */
    static final long EMPTY = 0;
    /** No count the historian vouches for. */
    static final long UNUSABLE = -1;

    private SliceCount() {}

    /** The count of one value and its quality: 0 or more when known, else {@link #UNUSABLE}. */
    static long of(Object v, QualityCode q) {
        if (v == null) {
            return q != null && q.is(QualityCode.Bad_NotFound) ? EMPTY : UNUSABLE;
        }
        if (q != null && !q.isGood()) {
            return UNUSABLE;
        }
        double d;
        if (v instanceof Number n) {
            d = n.doubleValue();
        } else if (v instanceof String text) {
            try {
                d = Double.parseDouble(text.trim());
            } catch (NumberFormatException e) {
                return UNUSABLE;
            }
        } else {
            return UNUSABLE;
        }
        return Double.isFinite(d) && d >= 0 ? (long) d : UNUSABLE;
    }

    /** The count in column {@code i} of a wide row ({@link #UNUSABLE} when the row has none). */
    static long of(Object[] row, QualityCode[] qualities, int i) {
        if (row.length <= i) {
            return UNUSABLE;
        }
        return of(row[i], qualities != null && qualities.length > i ? qualities[i] : null);
    }
}
