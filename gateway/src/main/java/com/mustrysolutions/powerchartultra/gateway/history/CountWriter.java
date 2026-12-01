package com.mustrysolutions.powerchartultra.gateway.history;

import com.inductiveautomation.ignition.common.model.values.QualityCode;

/**
 * Wide rows of one Count per slice, added up, each read as {@link SliceCount} reads it: one
 * that is not usable makes the count unknown. The rows that hold a count are counted apart
 * ({@code valued}): the platform answers a slice its historian gave no row for with a row of no
 * value and {@code Bad_NotFound} (8.3.6, measured on the TimescaleDB historian).
 */
final class CountWriter extends HistoryService.Writer {
    long total;
    int rows;
    int valued;
    boolean unknown;

    @Override
    void row(Object[] row, QualityCode[] qualities) {
        rows++;
        if (row.length > 1 && row[1] != null) {
            valued++;
        }
        long n = SliceCount.of(row, qualities, 1);
        if (n == SliceCount.UNUSABLE) {
            unknown = true;
        } else {
            total += n;
        }
    }
}
