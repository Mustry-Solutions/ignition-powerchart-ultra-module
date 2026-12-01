import { formatInput } from '../chart/format';
import {
    dayMarks, daysTooLong, describeRange, edgeText, expressionMeaning, monthCells, opensAsExpression, pickDay, pickerLayout,
    rangeDays, resolveEdges, shiftDay, viewMonth
} from '../chart/rangePicker';
import { DAY, HOUR } from '../chart/state';
import { parseTime, QUICK_RANGES, resolveRange } from '../chart/timeRange';

const TZ = 'Europe/Brussels';
// Friday 27 November 2026 14:04 in Brussels (UTC+1).
const NOW = Date.UTC(2026, 10, 27, 13, 4);
const t = (text: string) => parseTime(text, TZ, NOW)!;

describe('the layout for the room in the window', () => {
    it('two months from 788 px, one from 552 px, else a sheet', () => {
        expect(pickerLayout(1440, 900)).toBe('two');
        expect(pickerLayout(788, 900)).toBe('two');
        expect(pickerLayout(787, 900)).toBe('one');
        expect(pickerLayout(760, 900)).toBe('one');
        expect(pickerLayout(552, 900)).toBe('one');
        expect(pickerLayout(551, 900)).toBe('sheet');
        expect(pickerLayout(390, 844)).toBe('sheet');
    });

    it('a sheet on a short touch screen, however wide', () => {
        expect(pickerLayout(900, 420, true)).toBe('sheet');
        expect(pickerLayout(900, 420, false)).toBe('two');
        expect(pickerLayout(900, 700, true)).toBe('two');
    });
});

describe('From and To as a date and a 24-hour time', () => {
    it('a day that starts after a skipped midnight shows as its 00:00, and ends the day before as 24:00', () => {
        // America/Santiago: 7 September 2025 starts at 01:00 (UTC-3), 04:00 UTC.
        const SCL = 'America/Santiago';
        const sep7 = Date.UTC(2025, 8, 7, 4);
        const sep6 = Date.UTC(2025, 8, 6, 4);
        expect(edgeText(sep7, SCL)).toEqual({ date: '2025-09-07', time: '00:00' });
        expect(edgeText(sep7, SCL, sep6)).toEqual({ date: '2025-09-06', time: '24:00' });
        expect(rangeDays(sep6, sep7, SCL)).toEqual({ first: '2025-09-06', last: '2025-09-06' });
        // (Picked in the calendar and read back: the same instants.)
        const day = pickDay('2025-09-07', { anchor: null, spanLock: false, span: DAY, fromTime: '00:00', tz: SCL });
        expect(resolveEdges({ from: day.from, to: day.to, toNow: false }, SCL, sep7))
            .toMatchObject({ ok: true, start: sep7, end: Date.UTC(2025, 8, 8, 3) });
        // (With the span locked, from that day's start.)
        const locked = pickDay('2025-09-07', { anchor: null, spanLock: true, span: HOUR, fromTime: '00:00', tz: SCL });
        expect(locked.from).toEqual({ date: '2025-09-07', time: '00:00' });
        expect(resolveEdges({ from: locked.from, to: locked.to, toNow: false }, SCL, sep7)).toMatchObject({ ok: true, start: sep7, end: sep7 + HOUR });
    });

    it('shows seconds only when there are some', () => {
        expect(edgeText(t('2026-11-27 06:04'), TZ)).toEqual({ date: '2026-11-27', time: '06:04' });
        expect(edgeText(t('2026-11-27 06:04:30'), TZ)).toEqual({ date: '2026-11-27', time: '06:04:30' });
    });

    it('ends a range of whole days at 24:00 of its last day', () => {
        const start = t('2026-11-20 00:00');
        expect(edgeText(t('2026-11-23 00:00'), TZ, start)).toEqual({ date: '2026-11-22', time: '24:00' });
        // (A start at midnight is a start, not the end of the day before.)
        expect(edgeText(start, TZ)).toEqual({ date: '2026-11-20', time: '00:00' });
        expect(rangeDays(start, t('2026-11-23 00:00'), TZ)).toEqual({ first: '2026-11-20', last: '2026-11-22' });
        expect(rangeDays(t('2026-11-27 06:04'), NOW, TZ)).toEqual({ first: '2026-11-27', last: '2026-11-27' });
    });

    it('reads the fields, To as now following the clock', () => {
        const r = resolveEdges({ from: { date: '2026-11-20', time: '00:00' }, to: { date: '2026-11-22', time: '24:00' }, toNow: false }, TZ, NOW);
        expect(r.ok && [formatInput(r.start, TZ), formatInput(r.end, TZ), r.live]).toEqual(['2026-11-20 00:00:00', '2026-11-23 00:00:00', false]);
        const live = resolveEdges({ from: { date: '2026-11-27', time: '06:04' }, to: { date: '', time: '' }, toNow: true }, TZ, NOW);
        expect(live.ok && [live.start, live.end, live.live]).toEqual([t('2026-11-27 06:04'), NOW, true]);
    });

    it('says which field is wrong and why', () => {
        const bad = (from: [string, string], to: [string, string], max = Infinity) => {
            const r = resolveEdges({ from: { date: from[0], time: from[1] }, to: { date: to[0], time: to[1] }, toNow: false }, TZ, NOW, max);
            return r.ok ? null : [r.field, 'part' in r ? r.part : '', r.error];
        };
        expect(bad(['27-11-2026', '06:00'], ['2026-11-27', '08:00'])).toEqual(['from', 'date', '"27-11-2026" is not a date: give it as 2026-11-27.']);
        expect(bad(['2026-11-27', '6 am'], ['2026-11-27', '08:00'])).toEqual(['from', 'time', '"6 am" is not a time: give it as 14:30 (24-hour clock).']);
        // (An hour or minute out of range is the time's fault, never the date's.)
        expect(bad(['2026-11-27', '06:00'], ['2026-11-27', '25:00'])).toEqual(['to', 'time', '"25:00" is not a time: give it as 14:30 (24-hour clock).']);
        expect(bad(['2026-11-26', '27:61'], ['2026-11-27', '08:00'])).toEqual(['from', 'time', '"27:61" is not a time: give it as 14:30 (24-hour clock).']);
        expect(bad(['2026-11-26', '24:01'], ['2026-11-27', '08:00'])![1]).toBe('time');
        expect(bad(['2026-02-30', '06:00'], ['2026-11-27', '08:00'])![1]).toBe('date');
        expect(bad(['2026-13-01', '06:00'], ['2026-11-27', '08:00'])![1]).toBe('date');
        expect(bad(['2026-11-27', '08:00'], ['2026-11-27', '06:00'])).toEqual(['range', '', 'From must come before To.']);
        expect(bad(['2026-01-01', '00:00'], ['2026-11-27', '00:00'], 7 * DAY)).toEqual(['range', '', 'At most 7 days fit in one chart here.']);
    });
});

describe('review round 2: From and To each checked on their own', () => {
    it('a wrong From does not hide a wrong To', () => {
        const r = resolveEdges({ from: { date: '2026-11-26', time: '27:61' }, to: { date: '2026-11-27', time: '9' }, toNow: false }, TZ, NOW);
        expect(r.ok ? null : [r.field, 'part' in r ? r.part : '', r.also]).toEqual(['from', 'time',
            { field: 'to', part: 'time', error: '"9" is not a time: give it as 14:30 (24-hour clock).' }]);
        // (To right, or now: nothing more said.)
        const ok = resolveEdges({ from: { date: '2026-11-26', time: '27:61' }, to: { date: '2026-11-27', time: '09:00' }, toNow: false }, TZ, NOW);
        expect(!ok.ok && ok.also).toBeUndefined();
        const live = resolveEdges({ from: { date: 'x', time: '06:00' }, to: { date: '', time: '' }, toNow: true }, TZ, NOW);
        expect(!live.ok && live.also).toBeUndefined();
    });

    it('as expressions as well', () => {
        const r = resolveRange('now-3x', 'yesterday 25:00', TZ, NOW);
        expect(r.ok ? null : [r.field, r.error, r.also]).toEqual(['from', '"now-3x" is not a time.',
            { field: 'to', error: '"yesterday 25:00" is not a time.' }]);
        const toOk = resolveRange('now-3x', 'now', TZ, NOW);
        expect(!toOk.ok && toOk.also).toBeUndefined();
    });
});

describe('the calendar', () => {
    it('lays out a month from Monday with blanks before the first', () => {
        const nov = monthCells(2026, 11);
        expect(nov.slice(0, 7)).toEqual([null, null, null, null, null, null, '2026-11-01']);
        expect(nov.filter(Boolean)).toHaveLength(30);
        expect(monthCells(2026, 6)[0]).toBe('2026-06-01');
    });

    it('shows the last day\'s month at the right, unless the range needs more', () => {
        expect(viewMonth('2026-11-27', '2026-11-27', 2)).toEqual({ year: 2026, month: 10 });
        expect(viewMonth('2026-11-27', '2026-11-27', 1)).toEqual({ year: 2026, month: 11 });
        expect(viewMonth('2026-10-20', '2026-11-03', 2)).toEqual({ year: 2026, month: 10 });
        expect(viewMonth('2026-08-01', '2026-11-03', 2)).toEqual({ year: 2026, month: 8 });
        expect(viewMonth('2026-12-30', '2027-01-02', 1)).toEqual({ year: 2026, month: 12 });
        expect(viewMonth('2027-01-02', '2027-01-03', 2)).toEqual({ year: 2026, month: 12 });
    });

    it('picks a range in two clicks: the first day 00:00 to the last day 24:00', () => {
        const base = { spanLock: false, span: 8 * HOUR, fromTime: '06:04', tz: TZ };
        const first = pickDay('2026-11-20', { ...base, anchor: null });
        expect(first).toEqual({ from: { date: '2026-11-20', time: '00:00' }, to: { date: '2026-11-20', time: '24:00' }, anchor: '2026-11-20' });
        const second = pickDay('2026-11-22', { ...base, anchor: first.anchor });
        expect(second).toEqual({ from: { date: '2026-11-20', time: '00:00' }, to: { date: '2026-11-22', time: '24:00' }, anchor: null });
        // A second click before the first: the two swap.
        expect(pickDay('2026-11-18', { ...base, anchor: '2026-11-20' }))
            .toEqual({ from: { date: '2026-11-18', time: '00:00' }, to: { date: '2026-11-20', time: '24:00' }, anchor: null });
    });

    it('with the span locked, one click moves the range to that day at From\'s time', () => {
        const r = pickDay('2026-11-20', { anchor: null, spanLock: true, span: 8 * HOUR, fromTime: '06:04', tz: TZ });
        expect(r).toEqual({ from: { date: '2026-11-20', time: '06:04' }, to: { date: '2026-11-20', time: '14:04' }, anchor: null });
        const days = pickDay('2026-11-20', { anchor: null, spanLock: true, span: 2 * DAY, fromTime: '00:00', tz: TZ });
        expect(days.to).toEqual({ date: '2026-11-21', time: '24:00' });
    });

    it('marks the range, the band, the preview, today and later days', () => {
        const c = { selected: { first: '2026-11-20', last: '2026-11-22' }, anchor: null, hover: null, today: '2026-11-27', locked: null,
            maxRange: 366 * DAY, tz: TZ };
        expect(dayMarks('2026-11-20', c)).toEqual(['start']);
        expect(dayMarks('2026-11-21', c)).toEqual(['in']);
        expect(dayMarks('2026-11-22', c)).toEqual(['end']);
        expect(dayMarks('2026-11-27', c)).toEqual(['today']);
        expect(dayMarks('2026-11-28', c)).toEqual(['future']);
        // Between the clicks: the band follows the pointer, as a preview.
        const picking = { ...c, anchor: '2026-11-20', hover: '2026-11-23' };
        expect(dayMarks('2026-11-20', picking)).toEqual(['start']);
        expect(dayMarks('2026-11-21', picking)).toEqual(['preview']);
        expect(dayMarks('2026-11-23', picking)).toEqual(['end']);
        expect(dayMarks('2026-11-25', picking)).toEqual([]);
        // Pointing before the first day previews the swapped range.
        expect(dayMarks('2026-11-18', { ...picking, hover: '2026-11-18' })).toEqual(['start']);
        // A single day is its own start and end.
        expect(dayMarks('2026-11-20', { ...c, anchor: '2026-11-20' })).toEqual(['start', 'end']);
        // Span locked: where a click would put the range.
        const locked = { ...c, locked: { first: '2026-11-10', last: '2026-11-12' } };
        expect(dayMarks('2026-11-11', locked)).toEqual(['preview']);
        expect(dayMarks('2026-11-21', locked)).toEqual([]);
    });

    it('after the first click, days that make the range too long are off', () => {
        expect(daysTooLong('2026-11-20', '2026-11-26', 7 * DAY, TZ)).toBe(false);
        expect(daysTooLong('2026-11-20', '2026-11-27', 7 * DAY, TZ)).toBe(true);
        expect(daysTooLong('2026-11-20', '2026-11-14', 7 * DAY, TZ)).toBe(false);
        expect(daysTooLong('2026-11-20', '2026-11-13', 7 * DAY, TZ)).toBe(true);
        const c = { selected: null, anchor: '2026-11-20', hover: null, today: '2026-11-27', locked: null, maxRange: 7 * DAY, tz: TZ };
        expect(dayMarks('2026-11-13', c)).toEqual(['off']);
        expect(dayMarks(shiftDay('2026-11-20', 6), c)).toEqual([]);
    });
});

describe('the panel in words', () => {
    it('says what Apply will do', () => {
        expect(describeRange(t('2026-11-27 06:04'), NOW, true, TZ, NOW)).toBe('Fri 27 Nov 06:04 to now, following the clock');
        expect(describeRange(t('2026-11-20 00:00'), t('2026-11-23 00:00'), false, TZ, NOW)).toBe('Fri 20 Nov 00:00 to Mon 23 Nov 00:00');
        expect(describeRange(t('2025-12-31 22:00'), t('2026-01-01 02:00:30'), false, TZ, NOW)).toBe('Wed 31 Dec 2025 22:00 to Thu 1 Jan 2026 02:00:30');
        expect(describeRange(t('2026-11-27 06:04:39'), NOW, true, TZ, NOW, true)).toBe('Fri 27 Nov 06:04 to now, following the clock');
    });

    it('says what an expression means now', () => {
        expect(expressionMeaning('now-1d/d+6h', TZ, NOW, false)).toBe('Thu 26 Nov 2026 06:00');
        expect(expressionMeaning('now', TZ, NOW, true)).toBe('Now, following the clock');
        expect(expressionMeaning('now/d', TZ, NOW, true)).toBe('Sat 28 Nov 2026 00:00');
        expect(expressionMeaning('soon', TZ, NOW, false)).toBeNull();
    });

    it('opens on the expression fields only for a relative range the dates would not show as one', () => {
        expect(opensAsExpression(undefined, QUICK_RANGES)).toBe(false);
        expect(opensAsExpression({ from: 'now-8h', to: 'now' }, QUICK_RANGES)).toBe(false);
        expect(opensAsExpression({ from: 'now-90m', to: 'now' }, QUICK_RANGES)).toBe(false);
        expect(opensAsExpression({ from: 'now-1d/d', to: 'now-1d/d' }, QUICK_RANGES)).toBe(false);
        expect(opensAsExpression({ from: '2026-11-27 00:30', to: 'now' }, QUICK_RANGES)).toBe(false);
        expect(opensAsExpression({ from: 'now-1d/d+6h', to: 'now' }, QUICK_RANGES)).toBe(true);
        const shifts = [{ label: 'Early shift today', from: 'now/d+6h', to: 'now/d+14h' }];
        expect(opensAsExpression({ from: 'now/d+6h', to: 'now/d+14h' }, shifts)).toBe(false);
        expect(opensAsExpression({ from: 'now/d+6h', to: 'now/d+14h' }, QUICK_RANGES)).toBe(true);
    });
});

describe('the calendar by keyboard', () => {
    const { dayByKey } = require('../chart/rangePicker') as typeof import('../chart/rangePicker');
    test('arrows move a day or a week, across months', () => {
        expect(dayByKey('2026-11-27', 'ArrowRight')).toBe('2026-11-28');
        expect(dayByKey('2026-11-30', 'ArrowRight')).toBe('2026-12-01');
        expect(dayByKey('2026-11-02', 'ArrowUp')).toBe('2026-10-26');
        expect(dayByKey('2026-12-28', 'ArrowDown')).toBe('2027-01-04');
    });
    test('Home and End go to the week\'s Monday and Sunday', () => {
        // Friday 27 November 2026.
        expect(dayByKey('2026-11-27', 'Home')).toBe('2026-11-23');
        expect(dayByKey('2026-11-27', 'End')).toBe('2026-11-29');
        expect(dayByKey('2026-11-23', 'Home')).toBe('2026-11-23');
    });
    test('Page Up and Page Down go a month (Shift: a year), within the month\'s days', () => {
        expect(dayByKey('2026-11-27', 'PageUp')).toBe('2026-10-27');
        expect(dayByKey('2026-01-31', 'PageDown')).toBe('2026-02-28');
        expect(dayByKey('2028-03-31', 'PageUp')).toBe('2028-02-29');
        expect(dayByKey('2026-11-27', 'PageDown', true)).toBe('2027-11-27');
        expect(dayByKey('2026-11-27', 'Enter')).toBeNull();
    });
});

describe('quick ranges that are off, said in words (a touch screen has no tooltip)', () => {
    const { quickRangesOff } = require('../chart/rangePicker') as typeof import('../chart/rangePicker');
    const DAY = 86_400_000;
    const long = 'Longer than this configuration allows (7 days)';
    test('those longer than the configuration allows, with its maximum', () => {
        expect(quickRangesOff([{ label: 'Last 7 days' }, { label: 'Last 30 days', disabled: long }], 7 * DAY))
            .toBe('Maximum range here is 7 days: Last 30 days is off.');
        expect(quickRangesOff([{ label: 'Last 30 days', disabled: long }, { label: 'Last 90 days', disabled: long }], 7 * DAY))
            .toBe('Maximum range here is 7 days: Last 30 days and Last 90 days are off.');
    });

    test('one that cannot be read, with why; none off, nothing', () => {
        expect(quickRangesOff([{ label: 'Shift', disabled: 'From: not a time (now-8x)' }], 7 * DAY)).toBe('Shift is off: From: not a time (now-8x).');
        expect(quickRangesOff([{ label: 'Last 7 days' }], 7 * DAY)).toBeNull();
    });
});
