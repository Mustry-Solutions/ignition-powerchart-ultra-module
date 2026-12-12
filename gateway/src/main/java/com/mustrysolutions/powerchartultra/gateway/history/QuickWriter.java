package com.mustrysolutions.powerchartultra.gateway.history;

import static com.mustrysolutions.powerchartultra.gateway.history.HistoryService.column;
import static com.mustrysolutions.powerchartultra.gateway.history.HistoryService.time;
import static com.mustrysolutions.powerchartultra.gateway.history.HistoryService.value;

import com.inductiveautomation.ignition.common.model.values.QualityCode;

/**
 * A line's provisional slices ({@link HistoryService#quick}): timestamp, mean, minimum, maximum and,
 * where the historian needs one to tell a slice with nothing stored ({@code withCount}), the Count.
 * No share of good: a slice is drawn as its mean's quality says, so a fault's bad samples may show
 * as good until the whole read ({@link WideWriter}) tells them. A slice with nothing stored (a Count
 * of 0 where it counts every sample, or no mean at all) is left out, as the whole read leaves it
 * out; a mean the historian marks bad is a gap.
 */
final class QuickWriter extends HistoryService.Writer {
    private final Series out;
    private final HistorianType type;
    private final long width;
    private final long until;
    private final boolean withCount;
    /** Where the slices' counts are summed (null: not), as {@link WideWriter#counts}. */
    WideWriter.Counts counts;

    /** @param until rows stamped at or after it are of no slice read (the TimescaleDB historian's one more) */
    QuickWriter(Series out, HistorianType type, long width, long until, boolean withCount) {
        this.out = out;
        this.type = type;
        this.width = Math.max(1, width);
        this.until = until;
        this.withCount = withCount;
    }

    @Override
    void row(Object[] row, QualityCode[] qualities) {
        if (row.length == 0 || row[0] == null || time(row[0]) >= until) {
            return;
        }
        long t = time(row[0]);
        if (withCount) {
            long count = SliceCount.of(row, qualities, 4);
            if (counts != null) {
                counts.add(t, width, count);
            }
            if (count == SliceCount.EMPTY && type.zeroCountIsEmpty()) {
                return;
            }
        }
        if (row.length < 2 || row[1] == null) {
            // (No mean: nothing stored in the slice, a row the platform gives for one its historian left out.)
            return;
        }
        int q = column(qualities, 1);
        Object mean = q == Series.BAD ? null : value(row[1]);
        if (mean == null) {
            out.add(t, null, null, null, Series.BAD);
            return;
        }
        out.add(t, mean, number(row, 2, qualities), number(row, 3, qualities), q);
    }

    private static Double number(Object[] row, int i, QualityCode[] qualities) {
        return row.length > i && row[i] instanceof Number n && column(qualities, i) != Series.BAD
            ? n.doubleValue() : null;
    }
}
