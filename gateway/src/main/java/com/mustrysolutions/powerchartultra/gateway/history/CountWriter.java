package com.mustrysolutions.powerchartultra.gateway.history;

import com.inductiveautomation.ignition.common.model.values.QualityCode;

/**
 * Wide rows of one Count per slice, added up, each read as {@link SliceCount} reads it: one
 * that is not usable makes the count unknown.
 */
final class CountWriter extends HistoryService.Writer {
    long total;
    int rows;
    boolean unknown;

    @Override
    void row(Object[] row, QualityCode[] qualities) {
        rows++;
        long n = SliceCount.of(row, qualities, 1);
        if (n == SliceCount.UNUSABLE) {
            unknown = true;
        } else {
            total += n;
        }
    }
}
