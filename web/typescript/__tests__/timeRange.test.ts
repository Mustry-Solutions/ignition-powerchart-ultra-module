import { formatInput } from '../chart/format';
import { monthGrid, parseTime, quickRanges, rangeLabel, rangeText, resolveRange, spanExpr, spanWords, startOf, valueText } from '../chart/timeRange';
import { DAY, HOUR } from '../chart/state';

const TZ = 'Europe/Brussels';
// Thursday 26 November 2026 14:37:12 in Brussels (UTC+1).
const NOW = Date.UTC(2026, 10, 26, 13, 37, 12);
const at = (text: string) => formatInput(parseTime(text, TZ, NOW)!, TZ);
const atUp = (text: string) => formatInput(parseTime(text, TZ, NOW, true)!, TZ);

describe('time expressions', () => {
    it('reads now with offsets', () => {
        expect(parseTime('now', TZ, NOW)).toBe(NOW);
        expect(parseTime('now-6h', TZ, NOW)).toBe(NOW - 6 * HOUR);
        expect(parseTime('now - 1d - 2h', TZ, NOW)).toBe(NOW - DAY - 2 * HOUR);
        expect(parseTime('now+15m', TZ, NOW)).toBe(NOW + 15 * 60_000);
    });

    it('rounds in the time zone, up for To', () => {
        expect(at('now/d')).toBe('2026-11-26 00:00:00');
        expect(atUp('now/d')).toBe('2026-11-27 00:00:00');
        expect(at('now-1d/d')).toBe('2026-11-25 00:00:00');
        expect(at('now/w')).toBe('2026-11-23 00:00:00'); // Monday
        expect(atUp('now/w')).toBe('2026-11-30 00:00:00');
        expect(at('now/M')).toBe('2026-11-01 00:00:00');
        expect(atUp('now-1M/M')).toBe('2026-11-01 00:00:00');
        expect(at('now/y')).toBe('2026-01-01 00:00:00');
    });

    it('starts a day where the gateway does: on a skipped midnight after the skip, on a repeated one at the first', () => {
        // America/Santiago skips midnight on Sunday 7 September 2025: 23:59:59 (UTC-4) is followed by 01:00 (UTC-3).
        const SCL = 'America/Santiago';
        const sep7 = Date.UTC(2025, 8, 7, 4);
        const sep8 = Date.UTC(2025, 8, 8, 3);
        const onSep7 = Date.UTC(2025, 8, 7, 15); // 12:00 there
        const onSep6 = Date.UTC(2025, 8, 6, 16); // 12:00 there
        expect(parseTime('now/d', SCL, onSep7)).toBe(sep7);
        expect(parseTime('now/d', SCL, onSep7, true)).toBe(sep8);
        // (As To, the calendar date moves on first, then its start is found: not 23:00 the day before.)
        expect(parseTime('now/d', SCL, onSep6, true)).toBe(sep7);
        expect(parseTime('now-1d/d', SCL, Date.UTC(2025, 8, 8, 15))).toBe(sep7);
        // (A day's start moved by days stays a day's start.)
        expect(parseTime('now/d-1d', SCL, Date.UTC(2025, 8, 8, 15))).toBe(sep7);
        expect(parseTime('now/d+1d', SCL, onSep6)).toBe(sep7);
        // The week, month and year boundaries the same way (Monday 8 September, 1 October, 1 January).
        expect(parseTime('now/w', SCL, onSep7, true)).toBe(sep8);
        expect(parseTime('now/M', SCL, onSep7, true)).toBe(Date.UTC(2025, 9, 1, 3));
        expect(parseTime('now/y', SCL, onSep7)).toBe(Date.UTC(2025, 0, 1, 3));
        expect(parseTime('now/y', SCL, onSep7, true)).toBe(Date.UTC(2026, 0, 1, 3));
        // Calendar picks: the day as From (a bare date or its 00:00, which the clock never shows), the day before as To.
        expect(parseTime('2025-09-07', SCL, onSep7)).toBe(sep7);
        expect(parseTime('2025-09-07 00:00', SCL, onSep7)).toBe(sep7);
        expect(parseTime('2025-09-06 24:00', SCL, onSep7, true)).toBe(sep7);
        expect(parseTime('2025-09-06', SCL, onSep7, true)).toBe(sep7);
        expect(parseTime('2025-09-07', SCL, onSep7, true)).toBe(sep8);
        expect(resolveRange('2025-09-07 00:00', '2025-09-07 24:00', SCL, onSep7)).toMatchObject({ ok: true, start: sep7, end: sep8 });
        // (Another time inside the skip is still no time; nor a day the month does not have.)
        expect(parseTime('2025-09-07 00:30', SCL, onSep7)).toBeNull();
        expect(parseTime('2025-02-30', SCL, onSep7)).toBeNull();
        expect(parseTime('2025-02-30 24:00', SCL, onSep7, true)).toBeNull();

        // America/Havana has midnight twice on Sunday 2 November 2025 (01:00 UTC-4 goes back to 00:00 UTC-5): the first.
        const HAV = 'America/Havana';
        const nov2 = Date.UTC(2025, 10, 2, 4);
        expect(parseTime('now/d', HAV, Date.UTC(2025, 10, 2, 17))).toBe(nov2);
        expect(parseTime('now/d', HAV, Date.UTC(2025, 10, 1, 16), true)).toBe(nov2);
        expect(parseTime('2025-11-02 00:00', HAV, nov2)).toBe(nov2);
        expect(parseTime('2025-11-01 24:00', HAV, nov2, true)).toBe(nov2);
        expect(parseTime('now/d', HAV, Date.UTC(2025, 10, 2, 5, 30), true)).toBe(Date.UTC(2025, 10, 3, 5));
    });

    it('takes calendar days across a clock change', () => {
        // 29 March 2026: the clocks in Brussels go forward; a day back from the 30th 12:00 is the 29th 12:00.
        const t = Date.UTC(2026, 2, 30, 10, 0, 0);
        expect(formatInput(parseTime('now-1d', TZ, t)!, TZ)).toBe('2026-03-29 12:00:00');
    });

    it('moves by years and months on the calendar, the day kept within the month it lands in', () => {
        const from = (wall: string, text: string) => formatInput(parseTime(text, TZ, parseTime(wall, TZ, NOW)!)!, TZ);
        // A leap day a year back or on: 28 February, never a day in March.
        expect(from('2024-02-29 10:15', 'now-1y')).toBe('2023-02-28 10:15:00');
        expect(from('2024-02-29 10:15', 'now+1y')).toBe('2025-02-28 10:15:00');
        expect(from('2024-02-29 10:15', 'now-4y')).toBe('2020-02-29 10:15:00');
        expect(from('2024-02-29 10:15', 'now-12M')).toBe('2023-02-28 10:15:00');
        // Month ends: the last day of a shorter month, across a year's end both ways.
        expect(from('2026-03-31 08:00', 'now-1M')).toBe('2026-02-28 08:00:00');
        expect(from('2024-03-31 08:00', 'now-1M')).toBe('2024-02-29 08:00:00');
        expect(from('2026-05-31 08:00', 'now-1M')).toBe('2026-04-30 08:00:00');
        expect(from('2026-01-31 08:00', 'now-2M')).toBe('2025-11-30 08:00:00');
        expect(from('2025-12-31 08:00', 'now+2M')).toBe('2026-02-28 08:00:00');
        expect(from('2026-01-30 08:00', 'now+1M')).toBe('2026-02-28 08:00:00');
        expect(from('2026-01-15 08:00', 'now-13M')).toBe('2024-12-15 08:00:00');
        // Each offset in turn: a month back from 31 March, then a year back.
        expect(from('2024-03-31 08:00', 'now-1M-1y')).toBe('2023-02-28 08:00:00');
        // The wall time is kept across a clock change (31 March 2025: summer time in Brussels).
        expect(from('2025-04-30 12:00', 'now-1M')).toBe('2025-03-30 12:00:00');
    });

    it('reads dates and date-times', () => {
        expect(at('2026-11-20')).toBe('2026-11-20 00:00:00');
        expect(atUp('2026-11-20')).toBe('2026-11-21 00:00:00');
        expect(at('2026-11-20 08:30')).toBe('2026-11-20 08:30:00');
        expect(parseTime('yesterday', TZ, NOW)).toBeNull();
        expect(parseTime('', TZ, NOW)).toBeNull();
    });

    it('resolves a range, live only when To is now', () => {
        expect(resolveRange('now-8h', 'now', TZ, NOW)).toEqual({ ok: true, start: NOW - 8 * HOUR, end: NOW, live: true, expr: { from: 'now-8h', to: 'now' } });
        const y = resolveRange('now-1d/d', 'now-1d/d', TZ, NOW);
        expect(y.ok && y.live).toBe(false);
        expect(resolveRange('now', 'now-1h', TZ, NOW)).toEqual({ ok: false, field: 'range', error: 'From must come before To.' });
        expect(resolveRange('soon', 'now', TZ, NOW)).toMatchObject({ ok: false, field: 'from' });
        expect(resolveRange('now-30d', 'now', TZ, NOW, 7 * DAY)).toMatchObject({ ok: false, field: 'range' });
    });

    it('shows a range as expressions', () => {
        expect(rangeText(NOW - 8 * HOUR, NOW, true, TZ)).toEqual({ from: 'now-8h', to: 'now' });
        expect(rangeText(NOW - 14 * DAY, NOW, true, TZ)).toEqual({ from: 'now-2w', to: 'now' });
        expect(rangeText(NOW - HOUR, NOW, false, TZ).to).toBe('2026-11-26 14:37:12');
        expect(spanExpr(90 * 60_000)).toBe('90m');
    });
});

describe('range labels', () => {
    it('names live spans and known days', () => {
        expect(rangeLabel(NOW - 8 * HOUR, NOW, true, TZ, NOW)).toBe('Last 8 hours');
        expect(rangeLabel(NOW - 7 * DAY, NOW, true, TZ, NOW)).toBe('Last 7 days');
        const y = resolveRange('now-1d/d', 'now-1d/d', TZ, NOW);
        expect(y.ok && rangeLabel(y.start, y.end, false, TZ, NOW)).toBe('Yesterday');
    });

    it('says the range shown and its Live flag, not an expression it no longer is', () => {
        // A pan moved "Last 8 hours" back by two hours and stopped it: the range, not the quick range.
        const expr = { from: 'now-8h', to: 'now' };
        expect(rangeLabel(NOW - 8 * HOUR, NOW, true, TZ, NOW, expr)).toBe('Last 8 hours');
        expect(rangeLabel(NOW - 10 * HOUR, NOW - 2 * HOUR, false, TZ, NOW, expr)).not.toBe('Last 8 hours');
        expect(rangeLabel(NOW - 10 * HOUR, NOW - 2 * HOUR, false, TZ, NOW, expr))
            .toBe(rangeLabel(NOW - 10 * HOUR, NOW - 2 * HOUR, false, TZ, NOW));
        // Live, but no longer that span (a zoom kept it live): its own span.
        expect(rangeLabel(NOW - HOUR, NOW, true, TZ, NOW, expr)).toBe('Last 1 hour');
        // A fixed expression still shown (Yesterday) keeps its name; moved off it, the range is said.
        const y = resolveRange('now-1d/d', 'now-1d/d', TZ, NOW);
        const yExpr = { from: 'now-1d/d', to: 'now-1d/d' };
        expect(y.ok && rangeLabel(y.start, y.end, false, TZ, NOW, yExpr)).toBe('Yesterday');
        expect(y.ok && rangeLabel(y.start - HOUR, y.end - HOUR, false, TZ, NOW, yExpr)).not.toBe('Yesterday');
        // A live "today so far" a little after the clock moved on is still that.
        const d = resolveRange('now/d', 'now', TZ, NOW - 5000);
        expect(d.ok && rangeLabel(d.start, d.end, true, TZ, NOW, { from: 'now/d', to: 'now' })).toBe('Today so far');
    });

    it('keeps one date for a range within a day', () => {
        const s = parseTime('2026-11-20 08:00', TZ, NOW)!;
        expect(rangeLabel(s, s + 8 * HOUR, false, TZ, NOW)).toBe('20 Nov, 08:00 to 16:00');
        expect(rangeLabel(s, s + 30 * HOUR, false, TZ, NOW)).toBe('20 Nov 08:00 to 21 Nov 14:00');
        const old = parseTime('2025-03-01 06:00', TZ, NOW)!;
        expect(rangeLabel(old, old + HOUR, false, TZ, NOW)).toBe('1 Mar 2025, 06:00 to 07:00');
    });

    it('words spans', () => {
        expect(spanWords(HOUR)).toBe('1 hour');
        expect(spanWords(15 * 60_000)).toBe('15 minutes');
        expect(spanWords(14 * DAY)).toBe('14 days');
        expect(spanWords(365 * DAY)).toBe('1 year');
        expect(spanWords(9.5 * HOUR)).toBe('9.5 hours');
    });
});

describe('quick ranges and the calendar', () => {
    it('disables ranges longer than allowed, with the reason', () => {
        const list = quickRanges(TZ, NOW, 7 * DAY);
        const off = (label: string) => list.find((q) => q.label === label)?.disabled;
        expect(list).toHaveLength(12);
        expect(off('Last 7 days')).toBeUndefined();
        expect(off('Previous week')).toBeUndefined();
        expect(off('Last 30 days')).toBe('Longer than this configuration allows (7 days)');
        expect(off('Previous month')).toBe('Longer than this configuration allows (7 days)');
    });

    it('disables a range that does not read, with the reason, and keeps its place', () => {
        const list = quickRanges(TZ, NOW, 366 * DAY, [
            { label: 'Broken', from: 'now-8x', to: 'now' }, { label: 'Backwards', from: 'now', to: 'now-1h' },
            { label: 'Early shift today', from: 'now/d+6h', to: 'now/d+14h' }]);
        expect(list.map((q) => q.label)).toEqual(['Broken', 'Backwards', 'Early shift today']);
        expect(list[0].disabled).toBe('"now-8x" is not a time.');
        expect(list[1].disabled).toBe('From must come before To.');
        expect(list[2].disabled).toBeUndefined();
        expect(formatInput(list[2].start, TZ)).toBe('2026-11-26 06:00:00');
        expect(formatInput(list[2].end, TZ)).toBe('2026-11-26 14:00:00');
    });

    it('reads 24:00 as the end of that day', () => {
        expect(at('2026-11-22 24:00')).toBe('2026-11-23 00:00:00');
        expect(at('2026-11-30 24:00:00')).toBe('2026-12-01 00:00:00');
        // (Over the clock change the day is 25 hours long: 24:00 is still the next midnight.)
        expect(at('2026-10-25 24:00')).toBe('2026-10-26 00:00:00');
        expect(parseTime('2026-11-22 24:30', TZ, NOW)).toBeNull();
        const r = resolveRange('2026-11-20 00:00', '2026-11-22 24:00', TZ, NOW);
        expect(r.ok && r.end - r.start).toBe(3 * DAY);
    });

    it('lays out a month from Monday', () => {
        const g = monthGrid(2026, 11);
        expect(g[0][0]).toEqual({ year: 2026, month: 10, day: 26, inMonth: false });
        expect(g[0][6]).toEqual({ year: 2026, month: 11, day: 1, inMonth: true });
        expect(g.flat().filter((d) => d.inMonth)).toHaveLength(30);
    });

    it('starts a week on Monday', () => {
        expect(formatInput(startOf(NOW, 'w', TZ), TZ)).toBe('2026-11-23 00:00:00');
    });

    it('starts an hour, minute or second in the wall time t is in, where that wall time happens twice', () => {
        // 25 October 2026 in Brussels: 02:00 to 03:00 summer time (UTC+2) and again in winter time (UTC+1).
        const first = Date.UTC(2026, 9, 25, 0, 30, 15, 250); // 02:30:15.250 summer time
        expect(startOf(first, 'h', TZ)).toBe(Date.UTC(2026, 9, 25, 0, 0, 0));
        expect(startOf(first, 'm', TZ)).toBe(Date.UTC(2026, 9, 25, 0, 30, 0));
        expect(startOf(first, 's', TZ)).toBe(Date.UTC(2026, 9, 25, 0, 30, 15));
        expect(startOf(first, 'h', TZ, true)).toBe(Date.UTC(2026, 9, 25, 1, 0, 0));
        expect(startOf(first, 's', TZ, true)).toBe(Date.UTC(2026, 9, 25, 0, 30, 16));
        const second = Date.UTC(2026, 9, 25, 1, 30, 15); // 02:30:15 winter time
        expect(startOf(second, 'h', TZ)).toBe(Date.UTC(2026, 9, 25, 1, 0, 0));
        expect(startOf(second, 'm', TZ)).toBe(Date.UTC(2026, 9, 25, 1, 30, 0));
        for (const t of [first, second]) {
            for (const u of ['h', 'm', 's'] as const) expect(startOf(t, u, TZ)).toBeLessThanOrEqual(t);
        }
        // A zone half an hour off UTC rounds to its own wall hour.
        expect(startOf(Date.UTC(2026, 10, 26, 13, 37, 12), 'h', 'Asia/Kolkata')).toBe(Date.UTC(2026, 10, 26, 13, 30, 0));
    });
});

describe('ranges kept as expressions', () => {
    it('keeps From and To when either is relative to now', () => {
        const today = resolveRange('now/d', 'now', TZ, NOW);
        expect(today).toMatchObject({ ok: true, live: true, expr: { from: 'now/d', to: 'now' } });
        expect(today.ok && rangeLabel(today.start, today.end, true, TZ, NOW, today.expr)).toBe('Today so far');
        expect(today.ok && rangeText(today.start, today.end, true, TZ, today.expr)).toEqual({ from: 'now/d', to: 'now' });
        const y = resolveRange('now-1d/d', 'now-1d/d', TZ, NOW);
        expect(y.ok && rangeLabel(y.start, y.end, false, TZ, NOW, y.expr)).toBe('Yesterday');
        const odd = resolveRange('now-6h', 'now-1h', TZ, NOW);
        expect(odd.ok && rangeLabel(odd.start, odd.end, false, TZ, NOW, odd.expr)).toBe('26 Nov, 08:37 to 13:37');
        expect(formatInput(parseTime('now-1d/d+6h', TZ, NOW)!, TZ)).toBe('2026-11-25 06:00:00');
        expect(formatInput(parseTime('now-1d/d+6h', TZ, NOW, true)!, TZ)).toBe('2026-11-25 06:00:00');
        expect(odd.ok && rangeText(odd.start, odd.end, false, TZ, odd.expr)).toEqual({ from: 'now-6h', to: 'now-1h' });
        // Absolute times keep nothing.
        expect(resolveRange('2026-11-20 08:00', '2026-11-20 16:00', TZ, NOW)).not.toHaveProperty('expr');
    });
});

describe('a time no Date holds, or a day the calendar has not', () => {
    it('is not a time, and nothing throws', () => {
        for (const x of ['now-300000y', 'now+300000y', 'now-9999999999h', 'now-9999999999h-1d', 'now-9999999999h/d', 'now-99999999999999999999M',
            'now+9999999999d', 'now-300000y/w']) {
            expect(() => parseTime(x, TZ, NOW)).not.toThrow();
            expect(parseTime(x, TZ, NOW)).toBeNull();
            expect(parseTime(x, TZ, NOW, true)).toBeNull();
        }
        const r = resolveRange('now-300000y', 'now', TZ, NOW);
        expect(r).toMatchObject({ ok: false, field: 'from', error: '"now-300000y" is not a time.' });
        // (Far, but a time: still read.)
        expect(parseTime('now-200y', TZ, NOW)).not.toBeNull();
    });

    it('refuses 30 February and 31 April, with or without a time, and a two-digit year', () => {
        for (const x of ['2026-02-30 10:00', '2026-02-30', '2026-04-31 00:00:00', '2026-02-29', '2025-02-29 24:00', '2026-02-30T10:00Z', '0050-01-01 00:00']) {
            expect(parseTime(x, TZ, NOW)).toBeNull();
        }
        expect(at('2028-02-29 10:00')).toBe('2028-02-29 10:00:00');
        expect(at('2026-01-31')).toBe('2026-01-31 00:00:00');
    });
});

describe('the From and To a Time Range writes for its bindings', () => {
    const BXL = 'Europe/Brussels';
    const now = Date.UTC(2026, 10, 30, 11, 0, 0);

    test('a live range keeps its span to the second: 90 s is now-90s, never rounded to minutes', () => {
        expect(valueText(now - 90_000, now, true, BXL)).toEqual({ from: 'now-90s', to: 'now' });
        expect(valueText(now - 2 * HOUR, now, true, BXL)).toEqual({ from: 'now-2h', to: 'now' });
        const back = resolveRange('now-90s', 'now', BXL, now);
        expect(back.ok && back.end - back.start).toBe(90_000);
    });

    test('a fixed range keeps its milliseconds and the offset of the hour that comes twice', () => {
        // 02:30:00.250 on 25 October 2026 in Brussels, once in summer time (+02:00), once in winter time (+01:00).
        const first = Date.UTC(2026, 9, 25, 0, 30, 0, 250);
        const second = Date.UTC(2026, 9, 25, 1, 30, 0, 250);
        const v = valueText(first, second, false, BXL);
        expect(v).toEqual({ from: '2026-10-25 02:30:00.250 +02:00', to: '2026-10-25 02:30:00.250 +01:00' });
        const back = resolveRange(v.from, v.to, BXL, now);
        expect(back.ok && [back.start, back.end]).toEqual([first, second]);
    });

    test('expressions as picked are written as they are', () => {
        expect(valueText(0, 1, false, BXL, { from: 'now-1d/d', to: 'now-1d/d' })).toEqual({ from: 'now-1d/d', to: 'now-1d/d' });
    });
});
