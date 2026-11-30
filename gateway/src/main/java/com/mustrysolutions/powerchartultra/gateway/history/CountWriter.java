package com.mustrysolutions.powerchartultra.gateway.history;

import com.inductiveautomation.ignition.common.model.values.QualityCode;

/**
 * Wide rows of one Count per slice, added up. The Core historian gives a text tag's count as
 * text ("4") and a slice with nothing in it as no value, Bad_NotFound: both are counts. Any
 * other answer makes the count unknown.
 */
final class CountWriter extends HistoryService.Writer {
    long total;
    int rows;
    boolean unknown;

    @Override
    void row(Object[] row, QualityCode[] qualities) {
        rows++;
        Object v = row.length > 1 ? row[1] : null;
        QualityCode q = qualities != null && qualities.length > 1 ? qualities[1] : null;
        Long n = HistoryService.countOf(v, q);
        if (n == null) {
            unknown = true;
        } else {
            total += n;
        }
    }
}
