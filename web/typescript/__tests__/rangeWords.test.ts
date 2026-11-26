import { rangeLabel, spanWords } from '../chart/timeRange';

describe('range words', () => {
    it('say an uneven span in its two largest parts', () => {
        expect(spanWords(19_275_000)).toBe('5 hours 21 minutes');
        expect(spanWords(2 * 3_600_000)).toBe('2 hours');
        expect(spanWords(90 * 60_000)).toBe('1.5 hours');
        expect(spanWords(45_000)).toBe('45 seconds');
    });
    it('name a fixed start up to now by its time', () => {
        const now = Date.UTC(2026, 10, 26, 14, 0, 0);
        const start = Date.UTC(2026, 10, 26, 8, 38, 45);
        expect(rangeLabel(start, now, true, 'UTC', now, { from: '2026-11-26 08:38:45', to: 'now' })).toBe('Since 08:38');
        expect(rangeLabel(start - 86_400_000, now, true, 'UTC', now, { from: '2026-11-25 08:38:45', to: 'now' })).toBe('Since 25 Nov 08:38');
    });
});

describe('an absolute start up to now', () => {
    it('keeps the space between its date and time, so it still reads as a time', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { resolveRange } = require('../chart/timeRange');
        const now = Date.UTC(2026, 10, 26, 14, 0, 0);
        const r = resolveRange('2026-11-26 08:38', 'now', 'UTC', now);
        expect(r.ok && r.expr).toEqual({ from: '2026-11-26 08:38', to: 'now' });
        const rel = resolveRange('now - 6h', 'now', 'UTC', now);
        expect(rel.ok && rel.expr).toEqual({ from: 'now-6h', to: 'now' });
    });
});
