package com.mustrysolutions.powerchartultra.gateway.history;

import com.inductiveautomation.ignition.common.model.values.QualityCode;

/**
 * A platform read's tall rows (path, value, quality, timestamp), decoded the one way every tall
 * read here uses: the columns found by name when the read starts (else in that order), the
 * timestamp in ms, a value that is a date in ms, and the quality from its own column or else the
 * value's. Each row comes to {@link #point} decoded. It is a {@link HistoryService.Writer}: a row
 * that cannot be decoded, or that {@link #point} refuses, never throws to the platform; the read
 * drains and fails with it afterwards.
 */
abstract class TallRows extends HistoryService.Writer {

    private int vi = 1;
    private int qi = 2;
    private int ti = 3;

    @Override
    public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
        super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
        vi = index("value", 1);
        qi = index("quality", 2);
        ti = index("timestamp", 3);
    }

    @Override
    final void row(Object[] row, QualityCode[] qualities) {
        point(HistoryService.time(row[ti]), HistoryService.value(row[vi]),
            HistoryService.quality(HistoryService.rowQuality(row, qi, vi, qualities)));
    }

    /** One stored value: its time (ms), value and quality ({@link Series#GOOD}, ...). */
    abstract void point(long t, Object value, int quality);
}
