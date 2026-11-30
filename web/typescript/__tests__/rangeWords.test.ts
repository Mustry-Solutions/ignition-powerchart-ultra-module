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

describe('configurable quick ranges', () => {
    const { parseQuickRanges, quickRanges, rangeLabel, QUICK_RANGES } = require('../chart/timeRange') as typeof import('../chart/timeRange');
    const fs = require('fs') as typeof import('fs');
    const path = require('path') as typeof import('path');

    test('new components start with the built-in list, the same as the picker\'s own', () => {
        const file = path.join(__dirname, '../../../common/src/main/resources/powerchartultra.quickranges.json');
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(QUICK_RANGES);
    });

    test('the prop is read as a list of ranges, ones without From or To left out', () => {
        expect(parseQuickRanges(undefined)).toBeUndefined();
        expect(parseQuickRanges([])).toEqual([]);
        expect(parseQuickRanges([{ label: ' Last shift ', from: 'now-8h', to: 'now' }, { from: 'now/d' }, 'x', { from: 'now-1d/d', to: 'now-1d/d' }]))
            .toEqual([{ label: 'Last shift', from: 'now-8h', to: 'now' }, { label: '', from: 'now-1d/d', to: 'now-1d/d' }]);
    });

    test('a range of your own keeps its label; one without a label is said from the range', () => {
        const now = Date.UTC(2026, 10, 20, 12, 0);
        const list = quickRanges('UTC', now, 366 * 86_400_000, [
            { label: 'Last shift', from: 'now-8h', to: 'now' }, { label: '', from: 'now-1d/d', to: 'now-1d/d' }]);
        expect(list.map((q) => q.label)).toEqual(['Last shift', 'Yesterday']);
        expect(rangeLabel(now - 8 * 3_600_000, now, true, 'UTC', now, { from: 'now-8h', to: 'now' },
            [{ label: 'Last shift', from: 'now-8h', to: 'now' }])).toBe('Last shift');
    });
});

describe('a fixed range on two lines where one is too narrow', () => {
    const { splitRangeLabel } = require('../chart/timeRange') as typeof import('../chart/timeRange');
    test('its start, then "to" and its end', () => {
        expect(splitRangeLabel('27 Nov 21:50 to 28 Nov 02:10')).toEqual(['27 Nov 21:50', 'to 28 Nov 02:10']);
        expect(splitRangeLabel('28 Nov, 01:00 to 02:10')).toEqual(['28 Nov, 01:00', 'to 02:10']);
        expect(splitRangeLabel('31 Dec 2025 22:00 to 1 Jan 2026 02:00')).toEqual(['31 Dec 2025 22:00', 'to 1 Jan 2026 02:00']);
    });

    test('a named range stays one line', () => {
        expect(splitRangeLabel('Last 8 hours')).toBeNull();
        expect(splitRangeLabel('Since 08:00')).toBeNull();
        expect(splitRangeLabel('Today so far')).toBeNull();
    });
});

describe('a range kept as an expression from another zone', () => {
    test('is named by its expression when checked in the zone it is worked out in', () => {
        const now = Date.UTC(2026, 10, 30, 12);
        const start = Date.UTC(2026, 10, 29, 23);
        const expr = { from: 'now/d', to: 'now' };
        // Brussels' Today so far on a chart in UTC: not UTC's today, so said in times there...
        expect(rangeLabel(start, now, true, 'UTC', now, expr)).not.toBe('Today so far');
        // ...and by its name when the expression's own zone is given.
        expect(rangeLabel(start, now, true, 'UTC', now, expr, undefined, 'Europe/Brussels')).toBe('Today so far');
    });
});
