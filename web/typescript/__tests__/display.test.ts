import { autoFormat, formatDateTime, formatShort, shortDateParts, formatInput, formatIso, formatNumber, formatValue, fromInputValue, inputTime, isAmbiguous,
    offsetAt, wallTime } from '../chart/format';
import { chooseStep, labels, STEPS, ticks } from '../chart/timeAxis';
import { dragAxis, extent, layoutAxes, niceRange, scaleText, typedScale, zoomAxis } from '../chart/axes';
import { arrange, BOTTOM, geometry, MIN_PLOT, plotChoice } from '../chart/layout';
import { layoutLabels, overlaps, placeBadges, placeTraces, READOUT_ROW, TRACE_BOX_H } from '../chart/traceLayout';
import { segments, stateColor, TRUE_COLOR } from '../chart/discrete';
import { compareShift, shiftCalendar, shiftForward } from '../chart/compare';
import { chartActions, openFailure } from '../chart/actions';
import { buildOption, clipPoints } from '../chart/options';

const BXL = 'Europe/Brussels';

describe('number formats', () => {
    test('Ignition-style patterns', () => {
        expect(formatNumber(1234.567, '#,##0.00')).toBe('1,234.57');
        expect(formatNumber(1234.5, '#,##0.##')).toBe('1,234.5');
        expect(formatNumber(1234, '#,##0.##')).toBe('1,234');
        expect(formatNumber(0.5, '0.0%')).toBe('50.0%');
        expect(formatNumber(0.25, '#.##')).toBe('.25');
        expect(formatNumber(-3.14159, '0.000')).toBe('-3.142');
        expect(formatNumber(-0.0001, '0.00')).toBe('0.00');
        expect(formatNumber(12345, '0.00E0')).toBe('1.23E4');
        expect(formatNumber(7, '0 bar')).toBe('7 bar');
    });

    test('at most 20 decimals, so a long pattern never throws', () => {
        const long = `0.${'0'.repeat(150)}`;
        expect(() => formatNumber(1.5, long)).not.toThrow();
        expect(formatNumber(1.5, long)).toBe(`1.5${'0'.repeat(19)}`);
        expect(formatNumber(1.5, `0.${'#'.repeat(150)}`)).toBe('1.5');
        expect(formatNumber(12345, `0.${'0'.repeat(150)}E0`)).toBe(`1.2345${'0'.repeat(16)}E4`);
        expect(() => formatValue(2, `#,##0.${'0'.repeat(198)}`, 'bar')).not.toThrow();
    });

    test('auto format has no float noise', () => {
        expect(autoFormat(0.1 + 0.2)).toBe('0.3');
        expect(autoFormat(1234567.891)).toBe('1,234,567.9');
        expect(autoFormat(12.3456)).toBe('12.346');
        expect(autoFormat(0.000012)).toBe('1.2e-5');
        expect(autoFormat(0.0000139)).toBe('1.39e-5');
        expect(autoFormat(2e9)).toBe('2e+9');
        expect(autoFormat(1234567891)).toBe('1.235e+9');
        // Below 1: four significant digits, trailing zeros dropped.
        expect(autoFormat(0.000139)).toBe('0.000139');
        expect(autoFormat(0.00015)).toBe('0.00015');
        expect(autoFormat(0.00096)).toBe('0.00096');
        expect(autoFormat(-0.000139)).toBe('-0.000139');
        expect(autoFormat(0.123456)).toBe('0.1235');
        expect(autoFormat(0.5)).toBe('0.5');
        expect(autoFormat(0.99996)).toBe('1');
        expect(autoFormat(0)).toBe('0');
    });

    test('values with units and state texts', () => {
        expect(formatValue(3.2, '0.0', 'bar')).toBe('3.2 bar');
        expect(formatValue(1, undefined, '', { 1: 'Running' })).toBe('Running');
        expect(formatValue('Idle')).toBe('Idle');
        expect(formatValue(null)).toBe('');
    });
});

describe('time zones and 24-hour clock', () => {
    const winter = Date.UTC(2026, 10, 25, 13, 5, 9, 42);
    test('offsets and wall time in the chart zone', () => {
        expect(offsetAt(winter, BXL)).toBe(3600_000);
        expect(offsetAt(Date.UTC(2026, 6, 1), BXL)).toBe(7200_000);
        // (A time no Date holds has no offset, and no error: what is worked out with it is no time.)
        expect(offsetAt(NaN, BXL)).toBe(0);
        expect(offsetAt(-3.6e16, BXL)).toBe(0);
        expect(offsetAt(winter, 'UTC')).toBe(0);
        expect(wallTime(winter, BXL)).toMatchObject({ hour: 14, minute: 5, second: 9, weekday: 3 });
        expect(formatDateTime(winter, BXL)).toBe('2026-11-25 14:05:09');
        expect(formatDateTime(winter, 'America/New_York')).toBe('2026-11-25 08:05:09');
        expect(formatIso(winter, BXL)).toBe('2026-11-25T14:05:09.042+01:00');
    });

    test('datetime inputs read in the zone', () => {
        const t = Date.UTC(2026, 2, 29, 3, 30);
        expect(fromInputValue('2026-03-29T05:30:00', BXL)).toBe(t);
        expect(fromInputValue('nope', BXL)).toBeNull();
    });
});

describe('time axis', () => {
    test('picks a step that leaves room for labels', () => {
        expect(chooseStep(8 * 3600_000, 1000)).toMatchObject({ unit: 'h', n: 1 });
        expect(chooseStep(60_000, 1000)).toMatchObject({ unit: 's', n: 10 });
        expect(chooseStep(365 * 86_400_000, 1000)).toMatchObject({ unit: 'mo', n: 2 });
    });

    test('hour ticks at whole local hours', () => {
        const start = Date.UTC(2026, 10, 25, 10, 17);
        const t = ticks(start, start + 3 * 3600_000, { unit: 'h', n: 1, ms: 3600_000 }, BXL);
        expect(t.map((x) => wallTime(x, BXL).hour)).toEqual([12, 13, 14]);
        expect(t.every((x) => wallTime(x, BXL).minute === 0)).toBe(true);
    });

    test('3-hour ticks stay on the wall clock across a DST change', () => {
        const start = Date.UTC(2026, 2, 28, 12);
        const t = ticks(start, start + 24 * 3600_000, { unit: 'h', n: 3, ms: 3 * 3600_000 }, BXL);
        const hours = t.map((x) => wallTime(x, BXL).hour);
        expect(hours).toEqual([15, 18, 21, 0, 3, 6, 9, 12]);
    });

    test('hourly ticks show the repeated hour when clocks go back', () => {
        const start = Date.UTC(2026, 9, 24, 22); // 00:00 summer time
        const t = ticks(start, start + 5 * 3600_000, { unit: 'h', n: 1, ms: 3600_000 }, BXL);
        expect(t.map((x) => wallTime(x, BXL).hour)).toEqual([0, 1, 2, 2, 3, 4]);
        expect(new Set(t).size).toBe(t.length);
    });

    test('15-minute ticks cover both occurrences of the repeated hour, labelled apart', () => {
        const start = Date.UTC(2026, 9, 24, 23, 55); // 01:55 +02:00
        const end = start + 74 * 60_000;
        const step = { unit: 'min' as const, n: 15, ms: 15 * 60_000 };
        const t = ticks(start, end, step, BXL);
        expect(t.length).toBeGreaterThanOrEqual(4);
        for (let i = 1; i < t.length; i++) expect(t[i] - t[i - 1]).toBe(15 * 60_000);
        const l = labels(t, step, BXL);
        expect(new Set(l).size).toBe(l.length);
        expect(l.some((x) => x.startsWith('02:00 +02:00'))).toBe(true);
        expect(l.some((x) => x.startsWith('02:00 +01:00'))).toBe(true);
    });

    test('a window starting inside the repeated hour gets every tick', () => {
        // 02:40 +02:00 to 02:25 +01:00 on 25 October 2026.
        const start = Date.UTC(2026, 9, 25, 0, 40);
        const end = Date.UTC(2026, 9, 25, 1, 25);
        const t = ticks(start, end, { unit: 'min', n: 15, ms: 15 * 60_000 }, BXL);
        expect(t).toEqual([0, 15, 30, 45, 60, 75].map((m) => Date.UTC(2026, 9, 25, 0, 45) + m * 60_000 - 0)
            .filter((x) => x >= start && x <= end));
    });

    test('a window in the first occurrence of a half-hour fold has ticks, and typed times take it', () => {
        const tz = 'Australia/Lord_Howe';
        // 01:35 to 01:55 +11:00 on 5 April 2026, before clocks go back to 01:30 +10:30.
        const start = Date.UTC(2026, 3, 4, 14, 35);
        const end = Date.UTC(2026, 3, 4, 14, 55);
        const t = ticks(start, end, { unit: 'min', n: 5, ms: 5 * 60_000 }, tz);
        expect(t.length).toBe(5);
        expect(fromInputValue('2026-04-05 01:45', tz)).toBe(Date.UTC(2026, 3, 4, 14, 45));
        expect(fromInputValue('2026-04-05 01:45 +10:30', tz)).toBe(Date.UTC(2026, 3, 4, 15, 15));
    });

    test('half-hour clock changes (Lord Howe Island) are folds too', () => {
        const tz = 'Australia/Lord_Howe';
        // Clocks go back from 02:00 +11:00 to 01:30 +10:30 on 5 April 2026.
        const t = Date.UTC(2026, 3, 4, 14, 40); // 01:40 +10:30, the second 01:40
        expect(isAmbiguous(t, tz)).toBe(true);
        expect(isAmbiguous(Date.UTC(2026, 3, 4, 10), tz)).toBe(false);
    });

    test('day, week and month ticks at local midnights', () => {
        const start = Date.UTC(2026, 10, 1);
        const days = ticks(start, start + 10 * 86_400_000, { unit: 'd', n: 1, ms: 86_400_000 }, BXL);
        expect(days.every((x) => wallTime(x, BXL).hour === 0)).toBe(true);
        const weeks = ticks(start, start + 30 * 86_400_000, { unit: 'w', n: 1, ms: 7 * 86_400_000 }, BXL);
        expect(weeks.every((x) => wallTime(x, BXL).weekday === 1)).toBe(true);
        const months = ticks(Date.UTC(2026, 0, 15), Date.UTC(2026, 11, 31), { unit: 'mo', n: 3, ms: 0 }, BXL);
        expect(months.map((x) => wallTime(x, BXL).month)).toEqual([4, 7, 10]);
    });

    test('labels: 24-hour times, the date on the first tick and at day changes', () => {
        const start = Date.UTC(2026, 10, 25, 20);
        const step = { unit: 'h' as const, n: 2, ms: 7200_000 };
        const l = labels(ticks(start, start + 8 * 3600_000, step, BXL), step, BXL);
        expect(l[0]).toBe('22:00\nWed 25 Nov 2026');
        expect(l[1]).toBe('00:00\nThu 26 Nov');
        expect(l[2]).toBe('02:00');
        expect(l.join(' ')).not.toMatch(/AM|PM/);
    });

    test('every step has a sane size', () => {
        for (let i = 1; i < STEPS.length; i++) expect(STEPS[i].ms).toBeGreaterThan(STEPS[i - 1].ms);
    });
});

describe('axes', () => {
    const d = (v: number[]) => ({ mode: 'raw' as const, t: v.map((_, i) => i * 10), v });

    test('one axis per unit, alternating sides, ranged on visible pens', () => {
        const l = layoutAxes([
            { id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data: d([1, 5]) },
            { id: 'b', unit: '°C', side: 'auto', visible: true, discrete: false, data: d([20, 80]) },
            { id: 'c', unit: 'bar', side: 'auto', visible: false, discrete: false, data: d([1000, 2000]) },
            { id: 'e', unit: 'm³/h', side: 'auto', visible: true, discrete: false, data: d([3, 4]) },
            { id: 'f', unit: '', side: 'auto', visible: true, discrete: true, data: d([0, 1]) }
        ], 0, 100, false, {});
        expect(l.axes.map((a) => [a.unit, a.side, a.slot])).toEqual([['bar', 'left', 0], ['°C', 'right', 0], ['m³/h', 'left', 1]]);
        expect(l.axes[0].max).toBeLessThan(100);
        expect(l.lanes).toEqual(['f']);
        expect(l.plots).toBe(1);
    });

    test('stacked: one plot per unit; hidden units take none; manual scale wins', () => {
        const l = layoutAxes([
            { id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data: d([1, 5]) },
            { id: 'b', unit: 'x', side: 'auto', visible: false, discrete: false, data: d([1, 5]) },
            { id: 'c', unit: '°C', side: 'auto', visible: true, discrete: false, data: d([1, 5]) }
        ], 0, 100, true, { '°C': { min: -10, max: 10 } });
        expect(l.plots).toBe(2);
        expect(l.axes.map((a) => a.plot)).toEqual([0, 1]);
        expect(l.axes[1]).toMatchObject({ min: -10, max: 10, manual: true });
    });

    test('extent counts the point before the window and the band', () => {
        expect(extent({ mode: 'agg', t: [0, 10, 20], v: [50, 2, 3], min: [50, 1, 2], max: [50, 9, 3] }, 5, 20)).toEqual([1, 50]);
        expect(niceRange(5, 5)).toEqual([4.75, 5.25]);
        const [lo, hi] = niceRange(2, 98);
        expect(lo).toBe(0);
        expect(hi).toBeGreaterThanOrEqual(98);
    });

    test('axis drag moves and wheel zooms around the pointer', () => {
        expect(dragAxis({ min: 0, max: 100 }, 50, 100)).toEqual({ min: 50, max: 150 });
        expect(zoomAxis({ min: 0, max: 100 }, 0.5, 0.5)).toEqual({ min: 25, max: 75 });
    });

    test('a scale typed: numbers with a dot, an end left empty kept where it is, Min below Max, else why', () => {
        const now = { min: 3.2, max: 97.5 };
        expect(typedScale('0', '200', now)).toEqual({ scale: { min: 0, max: 200 } });
        expect(typedScale(' -12.5 ', '', now)).toEqual({ scale: { min: -12.5, max: 97.5 } });
        expect(typedScale('', '1e3', now)).toEqual({ scale: { min: 3.2, max: 1000 } });
        expect(typedScale('.5', '+2', now)).toEqual({ scale: { min: 0.5, max: 2 } });
        expect(typedScale('1 000', '2 000', now)).toEqual({ scale: { min: 1000, max: 2000 } });
        expect(typedScale('abc', '10', now)).toEqual({ refusal: expect.stringMatching(/^Min is not a number/) });
        expect(typedScale('0', '0x10', now)).toEqual({ refusal: expect.stringMatching(/^Max is not a number/) });
        expect(typedScale('0', '1e999', now)).toEqual({ refusal: expect.stringMatching(/^Max is not a number/) });
        expect(typedScale('5', '5', now)).toEqual({ refusal: 'Min must be below Max.' });
        expect(typedScale('100', '', now)).toEqual({ refusal: 'Min must be below Max.' });
        // (Ends whose span the axis's ticks cannot hold, such as -1e308 to 1e308: refused.)
        expect(typedScale('-1e308', '1e308', now)).toEqual({ refusal: expect.stringMatching(/^Min is too large/) });
        expect(typedScale('0', '2e15', now)).toEqual({ refusal: expect.stringMatching(/^Max is too large/) });
        expect(typedScale('-1e15', '1e15', now)).toEqual({ scale: { min: -1e15, max: 1e15 } });
        // (Ends too close for the labels, which show 8 decimals at most, or for a number's precision: refused.)
        const close = 'Min and Max are too close: an axis needs at least 0.000001 between them, and a billionth of their size.';
        expect(typedScale('0', '1e-9', now)).toEqual({ refusal: close });
        expect(typedScale('0', '1e-30', now)).toEqual({ refusal: close });
        expect(typedScale('1e12', '1000000000000.5', now)).toEqual({ refusal: close });
        expect(typedScale('0', '0.000001', now)).toEqual({ scale: { min: 0, max: 0.000001 } });
        // (A decimal comma, as the limit fields below read it; with a dot, commas group.)
        expect(typedScale('1,5', '5', now)).toEqual({ scale: { min: 1.5, max: 5 } });
        expect(typedScale('0', '1,000.5', now)).toEqual({ scale: { min: 0, max: 1000.5 } });
        // (Six significant digits, no trailing zeros, as the fields show an axis's ends.)
        expect([scaleText(97.5), scaleText(1 / 3), scaleText(1234567), scaleText(-0.000012345678)]).toEqual(['97.5', '0.333333', '1234570', '-0.0000123457']);
    });
});

describe('x-trace labels', () => {
    test('no two boxes overlap and all stay inside', () => {
        const input = [100, 102, 104, 300, 301, 5].map((y, i) => ({ id: `p${i}`, y, height: 20 }));
        const out = layoutLabels(input, 0, 400);
        for (let i = 0; i < out.length; i++) {
            expect(out[i].top).toBeGreaterThanOrEqual(0);
            expect(out[i].top + 20).toBeLessThanOrEqual(400);
            for (let j = i + 1; j < out.length; j++) {
                expect(overlaps({ top: out[i].top, height: 20 }, { top: out[j].top, height: 20 })).toBe(false);
            }
        }
        expect(out.find((o) => o.id === 'p5')!.top).toBe(0);
    });

    test('a lone label sits at its value', () => {
        expect(layoutLabels([{ id: 'a', y: 200, height: 20 }], 0, 400)[0].top).toBe(190);
    });
});

describe('discrete lanes', () => {
    test('segments hold values and merge repeats', () => {
        const d = { mode: 'raw' as const, t: [0, 10, 20, 30], v: [0, 1, 1, 0] };
        expect(segments(d, 5, 40, 50, { 0: 'Off', 1: 'On' })).toEqual([
            { start: 5, end: 10, value: 0, text: 'Off', bad: false },
            { start: 10, end: 30, value: 1, text: 'On', bad: false },
            { start: 30, end: 40, value: 0, text: 'Off', bad: false }
        ]);
        expect(segments({ mode: 'raw', t: [0], v: [null] }, 0, 10, 10)[0]).toMatchObject({ bad: true, text: 'Bad quality' });
    });

    test('state colours: off grey, on the pen colour, others the palette', () => {
        expect(stateColor(0, undefined, ['#a'])).toBe('#c8c7c1');
        // True is the same on every chart, whatever the pen's own colour (its place on the chart).
        expect(stateColor(1, undefined, ['#a'])).toBe(TRUE_COLOR);
        expect(stateColor('true', undefined, ['#a'])).toBe(TRUE_COLOR);
        expect(stateColor(true as unknown as number, undefined, ['#a'])).toBe(stateColor(1, undefined, ['#a']));
        // A colour set for True (the configuration's, the chart's) still wins.
        expect(stateColor(1, undefined, ['#a'], { True: '#2e7d32' })).toBe('#2e7d32');
        // A named state keeps its place in the pen's states, whatever range is shown.
        expect(stateColor(3, { 2: 'Idle', 3: 'Running' }, ['#a', '#b'])).toBe('#b');
        // Text states keep one colour too, also when another state shows first.
        expect(stateColor('Cleaning', undefined, ['#a', '#b', '#c'])).toBe(stateColor('Cleaning', undefined, ['#a', '#b', '#c']));
        expect(stateColor(5, undefined, ['#a', '#b', '#c'])).toBe('#c');
    });
});

describe('period comparison', () => {
    test('UTC: whole days and weeks', () => {
        expect(compareShift(1e12, 'day')).toBe(86_400_000);
        expect(shiftForward({ mode: 'raw', t: [0], v: [1] }, compareShift(0, 'week')).t).toEqual([7 * 86_400_000]);
    });

    test('a day earlier is the same wall-clock time across a clock change', () => {
        // Sunday 29 March 2026 08:00 in Brussels, just after clocks went forward: the day
        // before at 08:00 was 23 hours earlier, not 24.
        const t = Date.UTC(2026, 2, 29, 6);
        const before = shiftCalendar(t, 'day', -1, BXL);
        expect(t - before).toBe(23 * 3600_000);
        expect(wallTime(before, BXL)).toMatchObject({ day: 28, hour: 8, minute: 0 });
        expect(shiftForward({ mode: 'raw', t: [before], v: [1] }, compareShift(t, 'day', BXL)).t).toEqual([t]);
    });

    test('a range across the repeated hour reads an earlier range in order', () => {
        // 02:45 +02:00 to 02:15 +01:00 on 25 October 2026: 30 minutes.
        const start = Date.UTC(2026, 9, 25, 0, 45);
        const end = Date.UTC(2026, 9, 25, 1, 15);
        const d = compareShift(start, 'day', BXL);
        const [a, b] = [start - d, end - d];
        expect(b - a).toBe(end - start);
        expect(wallTime(a, BXL)).toMatchObject({ day: 24, hour: 2, minute: 45 });
        // Leap day: 29 February maps to 28 February and back to 29 February.
        const leap = Date.UTC(2028, 1, 29, 11);
        const shift = compareShift(leap, 'year', BXL);
        expect(wallTime(leap - shift, BXL)).toMatchObject({ month: 2, day: 28 });
        expect(shiftForward({ mode: 'raw', t: [leap - shift], v: [1] }, shift).t).toEqual([leap]);
    });

    test('a year earlier keeps the date; 29 February becomes 28 February', () => {
        const t = Date.UTC(2028, 1, 29, 11);
        expect(wallTime(shiftCalendar(t, 'year', -1, BXL), BXL)).toMatchObject({ year: 2027, month: 2, day: 28, hour: 12 });
        const n = Date.UTC(2026, 10, 25, 9);
        expect(wallTime(shiftCalendar(n, 'year', -1, BXL), BXL)).toMatchObject({ year: 2025, month: 11, day: 25, hour: 10 });
    });
});

describe('typed times around clock changes', () => {
    test('a skipped time is refused', () => {
        expect(fromInputValue('2026-03-29 02:30', BXL)).toBeNull();
        expect(fromInputValue('2026-03-29 03:30', BXL)).toBe(Date.UTC(2026, 2, 29, 1, 30));
    });

    test('a doubled time takes the typed offset, else the first; the field shows the offset', () => {
        const first = Date.UTC(2026, 9, 25, 0, 30); // 02:30 +02:00
        const second = Date.UTC(2026, 9, 25, 1, 30); // 02:30 +01:00
        expect(fromInputValue('2026-10-25 02:30', BXL)).toBe(first);
        expect(fromInputValue('2026-10-25 02:30 +01:00', BXL)).toBe(second);
        expect(fromInputValue('2026-10-25 02:30 +05:00', BXL)).toBeNull();
        expect(fromInputValue('2026-10-25T01:30:00Z', BXL)).toBe(second);
        expect(isAmbiguous(second, BXL)).toBe(true);
        expect(formatInput(second, BXL)).toBe('2026-10-25 02:30:00 +01:00');
        expect(fromInputValue(formatInput(second, BXL), BXL)).toBe(second);
        expect(formatInput(Date.UTC(2026, 10, 25, 9), BXL)).toBe('2026-11-25 10:00:00');
    });
});

describe('a note\'s times to the millisecond', () => {
    const t = Date.UTC(2026, 10, 25, 11, 34, 56, 789); // 12:34:56.789 in Brussels
    const end = Date.UTC(2026, 10, 25, 11, 34, 57, 12);

    test('a field shows the milliseconds of a time not on a whole second, and keeps it to the millisecond', () => {
        expect(formatInput(t, BXL, true)).toBe('2026-11-25 12:34:56.789');
        expect(formatInput(Date.UTC(2026, 10, 25, 11), BXL, true)).toBe('2026-11-25 12:00:00');
        expect(formatInput(t, BXL)).toBe('2026-11-25 12:34:56');
        // (A text-only edit leaves both fields as they were: neither moves, and a range within one second stays a range.)
        expect(inputTime(formatInput(t, BXL, true), BXL, t)).toBe(t);
        expect(inputTime(formatInput(end, BXL, true), BXL, end)).toBe(end);
        expect(fromInputValue(formatInput(t, BXL, true), BXL)).toBe(t);
        const second = Date.UTC(2026, 9, 25, 1, 30, 0, 250); // 02:30:00.250 +01:00, the second of the doubled hour
        expect(formatInput(second, BXL, true)).toBe('2026-10-25 02:30:00.250 +01:00');
        expect(inputTime(formatInput(second, BXL, true), BXL, second)).toBe(second);
    });

    test('an edited time takes a fraction of a second of up to three digits', () => {
        expect(inputTime('2026-11-25 12:34:56.5', BXL, t)).toBe(Date.UTC(2026, 10, 25, 11, 34, 56, 500));
        expect(fromInputValue('2026-11-25 12:34:56.05', BXL)).toBe(Date.UTC(2026, 10, 25, 11, 34, 56, 50));
        expect(fromInputValue('2026-11-25 12:34:56.123 +01:00', BXL)).toBe(Date.UTC(2026, 10, 25, 11, 34, 56, 123));
        expect(fromInputValue('2026-11-25 12:34:56.1234', BXL)).toBeNull();
        expect(fromInputValue('2026-11-25 12:34.5', BXL)).toBeNull();
        expect(inputTime('2026-11-25 12:34:58', BXL, t)).toBe(Date.UTC(2026, 10, 25, 11, 34, 58));
    });
});

describe('chart geometry', () => {
    test('more lanes than fit make the chart taller, with the time axis below the last lane', () => {
        const pens = Array.from({ length: 20 }, (_, i) => ({ id: `d${i}`, unit: '', side: 'auto' as const, visible: true,
            discrete: true, data: { mode: 'raw' as const, t: [0], v: [1] } }));
        const g = geometry(400, 400, layoutAxes(pens, 0, 10, false, {}));
        const last = g.lanes[g.lanes.length - 1];
        expect(g.height).toBeGreaterThan(400);
        expect(g.timeAxis.top).toBeGreaterThanOrEqual(last.top + last.height);
        expect(g.timeAxis.height).toBeGreaterThanOrEqual(BOTTOM - 4);
    });

    test('stacked plots keep a readable height and the chart grows instead', () => {
        const pens = Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, unit: `u${i}`, side: 'auto' as const, visible: true,
            discrete: false, data: { mode: 'raw' as const, t: [0, 1], v: [i, i + 1] } }));
        const g = geometry(400, 300, layoutAxes(pens, 0, 10, true, {}));
        expect(g.plots.every((p) => p.height >= MIN_PLOT)).toBe(true);
        expect(g.height).toBeGreaterThan(300);
    });

    test('a chart that fits keeps the height it was given', () => {
        const g = geometry(800, 400, layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false,
            data: { mode: 'raw', t: [0, 1], v: [1, 2] } }], 0, 10, false, {}));
        expect(g.height).toBe(400);
    });
});

describe('bands of bad readings', () => {
    test('the min/max band has a gap where the reading is bad', () => {
        const data = { mode: 'agg' as const, t: [0, 10, 20, 30], v: [1, 2, 3, 4], min: [0, 1, 2, 3], max: [2, 3, 4, 5], q: [0, 2, 2, 0] };
        const pen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: false,
            line: 'linear' as const, data };
        const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], 0, 30, false, {});
        const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 30, until: 30,
            tz: 'UTC', markers: 'auto', band: true, notes: [], alarms: [] }) as any;
        const lo = (option.series as any[]).find((x) => x.id === 'bandlo:a').data as Array<[number, number | null]>;
        expect(lo.map((p) => p[1])).toEqual([0, null, null, 3]);
    });
});

describe('grids and time labels', () => {
    const data = { mode: 'raw' as const, t: [0, 3_600_000 * 8], v: [1, 2] };
    const pen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: false,
        line: 'linear' as const, data };
    test('every grid keeps its rectangle, and no time label runs off the canvas', () => {
        // The range ends one minute after midnight: the 00:00 label (with its date line) sits
        // a few pixels from the right edge.
        const end = Date.UTC(2026, 10, 26, 0, 1);
        const start = end - 8 * 3_600_000;
        const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], start, end, false, {});
        const g = geometry(1000, 400, layout);
        const option = buildOption({ pens: [pen], layout, geometry: g, start, end, until: end,
            tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
        for (const grid of option.grid as any[]) expect(grid.outerBoundsMode).toBe('none');
        const x = (option.xAxis as any[])[0];
        const midnight = Date.UTC(2026, 10, 26);
        expect(x.axisLabel.customValues).toContain(midnight);
        expect(x.axisLabel.formatter(midnight)).toBe('');
        expect(x.axisLabel.formatter(midnight - 3_600_000)).not.toBe('');
    });
});

describe('x-trace boxes of several traces', () => {
    type Box = { top: number; chars: number; valueChars: number };
    /** The rectangles placeTraces means, as ChartCanvas draws them. */
    const rectsOf = (x: number, boxes: Box[], p: { left: boolean; maxWidth: number; dy: number; compact: boolean; below?: boolean }) =>
        p.below
            ? [{ x0: 8, x1: 8 + p.maxWidth, y0: p.dy, y1: p.dy + (boxes.length + 1) * READOUT_ROW, fits: true }]
            : boxes.map((b) => {
                const want = p.compact ? Math.min(260, b.valueChars * 6 + 22) : Math.min(260, b.chars * 6.6 + 34);
                const w = Math.min(p.maxWidth, want);
                const x0 = p.left ? x - 8 - w : x + 8;
                return { x0, x1: x0 + w, y0: b.top + p.dy, y1: b.top + p.dy + TRACE_BOX_H, fits: w >= Math.min(260, b.valueChars * 6 + 22) };
            });
    const clash = (a: any[], b: any[]) => a.some((r) => b.some((q) => r.x0 < q.x1 && q.x0 < r.x1 && r.y0 < q.y1 && q.y0 < r.y1));
    const boxes: Box[] = [{ top: 100, chars: 20, valueChars: 8 }, { top: 140, chars: 24, valueChars: 8 }];

    /** No overlaps, values readable, each trace's boxes between its own line and its neighbours'. */
    const check = (xs: number[], bx: Box[], width: number, minY: number, maxY: number) => {
        const p = placeTraces(xs.map((x) => ({ x, boxes: bx })), width, width - 10, minY, maxY);
        const r = xs.map((x, i) => rectsOf(x, bx, p[i]));
        r.forEach((rs, i) => {
            for (const q of rs) {
                expect(q.fits).toBe(true);
                expect(q.x0).toBeGreaterThanOrEqual(0);
                expect(q.x1).toBeLessThanOrEqual(width);
                if (q.y1 <= maxY) for (const x of xs) if (x !== xs[i]) expect(x > q.x0 && x < q.x1).toBe(false);
            }
            r.forEach((o, j) => { if (j !== i) expect(clash(rs, o)).toBe(false); });
        });
        return p;
    };

    test('two traces 30 px apart put their boxes on either side', () => {
        const p = check([400, 430], boxes, 1000, 30, 390);
        expect(p.every((q) => q.dy === 0)).toBe(true);
    });

    test('three traces close together stay apart and readable', () => {
        check([400, 415, 430], boxes, 1000, 30, 390);
        check([600, 630, 660], [40, 80, 120, 160, 330, 360].map((top) => ({ top, chars: 22, valueChars: 9 })), 1400, 30, 390);
    });

    test('on a phone three spread traces show their values beside their own lines', () => {
        const six = [40, 70, 100, 130, 160, 190].map((top) => ({ top, chars: 30, valueChars: 10 }));
        const p = check([130, 224, 318], six, 390, 30, 300);
        expect(p.some((q) => q.compact)).toBe(true);
        expect(p.some((q) => q.below)).toBe(false);
    });

    test('on a 280 px chart one trace stays inside it', () => {
        for (const x of [70, 140, 260]) check([x], boxes, 280, 30, 390);
    });

    test('a pinned trace that cannot fit goes below the chart, and reports how low', () => {
        const ten = Array.from({ length: 10 }, (_, k) => ({ top: 30 + k * 22, chars: 26, valueChars: 10 }));
        const p = placeTraces([150, 170, 190].map((x) => ({ x, boxes: ten })), 360, 350, 30, 260);
        expect(Math.max(...p.map((q) => q.bottom))).toBeGreaterThan(260);
        const below = p.filter((q) => q.below);
        expect(below.length).toBeGreaterThan(0);
        for (const q of below) expect(q.dy).toBeGreaterThanOrEqual(260);
        // Readouts one under the other.
        const spans = below.map((q) => [q.dy, q.bottom]).sort((a, b) => a[0] - b[0]);
        for (let k = 1; k < spans.length; k++) expect(spans[k][0]).toBeGreaterThanOrEqual(spans[k - 1][1]);
    });
});

describe('value-only x-trace boxes', () => {
    test('are used only where each box sits beside its own plot or lane', () => {
        // Room for value-only boxes but not full ones; the second box was pushed off its lane.
        const boxes = [{ top: 100, chars: 30, valueChars: 6, home: [90, 130] as [number, number] },
            { top: 300, chars: 30, valueChars: 6, home: [340, 364] as [number, number] }];
        const [p] = placeTraces([{ x: 200, boxes }, { x: 300, boxes }], 400, 390, 30, 380);
        expect(p.compact).toBe(false);
        const home = boxes.map((b) => ({ ...b, home: [b.top - 5, b.top + 25] as [number, number] }));
        const [q] = placeTraces([{ x: 200, boxes: home }, { x: 300, boxes: home }], 400, 390, 30, 380);
        expect(q.compact).toBe(true);
    });
});

describe('x-traces and the pointer', () => {
    test('a pinned trace keeps its place wherever the hover trace and its badge are', () => {
        const lanes = [{ top: 330, chars: 20, valueChars: 6 }, { top: 358, chars: 24, valueChars: 4 }];
        const pinned = { x: 500, boxes: [{ top: 100, chars: 22, valueChars: 9 }, ...lanes], pinned: true };
        const alone = placeTraces([pinned], 1000, 990, 30, 380, [{ x0: 420, x1: 580, y0: 381, y1: 401, pinned: true }])[0];
        for (let hx = 300; hx <= 700; hx += 20) {
            const hover = { x: hx, boxes: pinned.boxes, pinned: false };
            const withHover = placeTraces([pinned, hover], 1000, 990, 30, 380, [
                { x0: 420, x1: 580, y0: 381, y1: 401, pinned: true },
                { x0: hx - 70, x1: hx + 70, y0: 361, y1: 381, pinned: false }])[0];
            expect(withHover).toEqual(alone);
        }
    });

    test('the hover trace between a pinned line and the edge still shows its values', () => {
        // (Forum report, 2026-12-07: a pinned trace at x 311 with its values on its left, the pointer at
        // x 415 near the right edge of a 530 px chart. Neither side between the pinned line and the
        // edge had room for "10.3 (interpolated) FT09/Sts/PV", so the hover trace showed no values.)
        const pinned = { x: 311, pinned: true, boxes: [{ top: 316, chars: 18, valueChars: 10 }, { top: 543, chars: 30, valueChars: 22 }] };
        const hover = { x: 415, pinned: false, boxes: [{ top: 123, chars: 18, valueChars: 10 }, { top: 157, chars: 30, valueChars: 22 }] };
        const [p, h] = placeTraces([pinned, hover], 530, 455, 50, 620);
        expect(h.hidden).toBeFalsy();
        const rects = (x: number, boxes: typeof hover.boxes, q: typeof h) => boxes.map((b) => {
            const w = Math.min(q.maxWidth, Math.min(260, q.compact ? b.valueChars * 6 + 22 : b.chars * 6.6 + 34));
            const x0 = q.left ? x - 8 - w : x + 8;
            return { x0, x1: x0 + w, y0: b.top + q.dy, y1: b.top + q.dy + TRACE_BOX_H };
        });
        const mine = rects(hover.x, hover.boxes, h);
        // Whole values, inside the chart, and clear of the pinned trace's values.
        for (const r of mine) {
            expect(r.x0).toBeGreaterThanOrEqual(0);
            expect(r.x1).toBeLessThanOrEqual(530);
            for (const q of rects(pinned.x, pinned.boxes, p)) {
                expect(r.x0 < q.x1 && q.x0 < r.x1 && r.y0 < q.y1 && q.y0 < r.y1).toBe(false);
            }
        }
        expect(mine.every((r, k) => r.x1 - r.x0 >= Math.min(260, (h.compact ? hover.boxes[k].valueChars * 6 + 22 : hover.boxes[k].chars * 6.6 + 34)))).toBe(true);
        // The pinned trace keeps its place.
        expect(p).toEqual(placeTraces([pinned], 530, 455, 50, 620)[0]);
    });

    test('the hover trace shows no values only where they would cover a pinned trace\'s', () => {
        // Pinned values fill the rows the hover values would take, on both sides.
        const wall = Array.from({ length: 12 }, (_, k) => ({ top: 60 + k * 22, chars: 70, valueChars: 60 }));
        const left = { x: 300, pinned: true, boxes: wall };
        const hover = { x: 330, pinned: false, boxes: [{ top: 150, chars: 30, valueChars: 22 }] };
        const [, h] = placeTraces([left, hover], 640, 600, 50, 330);
        expect(h.hidden).toBe(true);
    });
});

describe('short trace times', () => {
    test('carry the date on a range of days and the year on a range of a year', () => {
        const day = 86_400_000;
        const end = Date.UTC(2026, 10, 26, 12);
        expect(shortDateParts(end - 3_600_000, end, 'UTC')).toBe('none');
        expect(shortDateParts(end - 7 * day, end, 'UTC')).toBe('date');
        // The 1y preset: the same day and month a year apart.
        expect(shortDateParts(end - 365 * day, end, 'UTC')).toBe('year');
        expect(formatShort(end, 'UTC', 'none')).toBe('12:00:00');
        expect(formatShort(end, 'UTC', 'date')).toBe('26 Nov 12:00:00');
        expect(formatShort(end, 'UTC', 'year')).toBe('26 Nov 2026 12:00:00');
    });
});

describe('x-trace time badges', () => {
    test('stay inside the canvas, apart, and near their lines (further rows when crowded)', () => {
        const items = [{ x: 500, w: 160 }, { x: 530, w: 160 }, { x: 560, w: 160 }, { x: 995, w: 160 }, { x: 3, w: 160 }];
        const c = placeBadges(items, 1000);
        const spans = c.map((p, i) => ({ row: p.row, a: p.x - items[i].w / 2, b: p.x + items[i].w / 2, i }));
        for (const sp of spans) {
            expect(sp.a).toBeGreaterThanOrEqual(0);
            expect(sp.b).toBeLessThanOrEqual(1000);
            if (items[sp.i].x > 100 && items[sp.i].x < 900) expect(Math.abs(c[sp.i].x - items[sp.i].x)).toBeLessThanOrEqual(80);
            for (const o of spans) if (o !== sp && o.row === sp.row) expect(sp.b <= o.a || o.b <= sp.a).toBe(true);
        }
        expect(Math.max(...c.map((p) => p.row))).toBeGreaterThan(0);
        expect(placeBadges([{ x: 500, w: 160 }], 1000)).toEqual([{ x: 500, row: 0 }]);
    });

    test('the hover badge never moves a pinned one', () => {
        const pinned = [{ x: 400, w: 160, pinned: true }, { x: 600, w: 160, pinned: true }];
        const alone = placeBadges(pinned, 1000);
        for (const hx of [380, 420, 500, 590]) {
            const withHover = placeBadges([...pinned, { x: hx, w: 140, pinned: false }], 1000);
            expect(withHover.slice(0, 2)).toEqual(alone);
        }
    });
});

describe('many unit axes on a narrow chart', () => {
    const units = ['bar', 'm³/h', '°C', '%', 'kW', 'pH'];
    const pens = units.map((u, i) => ({ id: `p${i}`, unit: u, side: 'auto' as const, visible: true, discrete: false,
        data: { mode: 'raw' as const, t: [0, 100], v: [i, i + 1] } }));
    test('are stacked on a phone, side by side on a wide chart', () => {
        const phone = arrange(pens, 0, 100, false, {}, 360, 700);
        expect(phone.layout.plots).toBe(6);
        expect(phone.geometry.plotWidth).toBeGreaterThan(200);
        // Four scales or more in one plot are too many anywhere: a plot per unit; three still fit side by side.
        expect(arrange(pens, 0, 100, false, {}, 1400, 700).layout.plots).toBe(6);
        expect(arrange(pens.slice(0, 4), 0, 100, false, {}, 1400, 700).layout.plots).toBe(4);
        expect(arrange(pens.slice(0, 3), 0, 100, false, {}, 1400, 700).layout.plots).toBe(1);
        // And it says why: too many units, or too little width for three on a phone.
        expect(arrange(pens, 0, 100, false, {}, 1400, 700).autoStacked).toBe('many');
        expect(arrange(pens.slice(0, 3), 0, 100, false, {}, 360, 700).autoStacked).toBe('narrow');
        expect(arrange(pens.slice(0, 3), 0, 100, false, {}, 1400, 700).autoStacked).toBeUndefined();
    });

    test('one plot picked by hand is kept with many units, not when too narrow', () => {
        const four = pens.slice(0, 4);
        expect(arrange(four, 0, 100, false, {}, 1400, 700, 'unit', true).layout.plots).toBe(1);
        expect(arrange(four, 0, 100, false, {}, 1400, 700, 'unit', true).autoStacked).toBeUndefined();
        // (Too narrow is not a choice: still a plot per unit, and it says so.)
        expect(arrange(four, 0, 100, false, {}, 360, 700, 'unit', true).autoStacked).toBe('narrow');
        expect(arrange(pens, 0, 100, false, {}, 360, 700).autoStacked).toBe('narrow');
    });

    test('the Plots menu and the chart settings follow one rule', () => {
        expect(plotChoice('narrow')).toEqual({ singleDisabled: true, note: 'Too narrow for the unit axes side by side: shown a plot per unit.' });
        expect(plotChoice('many').singleDisabled).toBe(false);
        expect(plotChoice('many').note).toContain('Pick One plot to keep them together');
        expect(plotChoice(undefined)).toEqual({ singleDisabled: false, note: null });
    });

    test('a unit keeps its side when another unit is hidden', () => {
        const three = pens.slice(0, 3);
        const before = arrange(three, 0, 100, false, {}, 1400, 700).layout.axes.find((a) => a.unit === '°C')!.side;
        const hidden = three.map((p, i) => (i === 1 ? { ...p, visible: false } : p));
        expect(arrange(hidden, 0, 100, false, {}, 1400, 700).layout.axes.find((a) => a.unit === '°C')!.side).toBe(before);
    });
});

describe('time labels near the left edge', () => {
    test('the first label shown carries the date', () => {
        const data = { mode: 'raw' as const, t: [0, 1], v: [0, 1] };
        const pen = { id: 'm', name: 'Mode', unit: '', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: true,
            line: 'step' as const, data };
        const start = Date.UTC(2026, 10, 26, 9, 58);
        const end = start + 8 * 3_600_000;
        const layout = layoutAxes([{ id: 'm', unit: '', side: 'auto', visible: true, discrete: true, data }], start, end, false, {});
        const g = geometry(1000, 300, layout, 8);
        const option = buildOption({ pens: [pen], layout, geometry: g, start, end, until: end,
            tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
        const x = (option.xAxis as any[])[0];
        const shown = (x.axisLabel.customValues as number[]).map((t) => x.axisLabel.formatter(t)).filter((l: string) => l);
        expect(shown[0]).toMatch(/2026/);
    });
});

describe('range-bound pens', () => {
    test('a value is not held past the end its binding covers', () => {
        const data = { mode: 'raw' as const, t: [0, 10], v: [1, 2], heldUntil: 15 };
        const pen = { id: 'a', name: 'A', unit: 'pH', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: false,
            line: 'linear' as const, data };
        const layout = layoutAxes([{ id: 'a', unit: 'pH', side: 'auto', visible: true, discrete: false, data }], 0, 100, false, {});
        const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 100, until: 100,
            tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
        const line = (option.series as any[]).find((x) => x.id === 'pen:a').data as Array<[number, number | null]>;
        expect(Math.max(...line.map((p) => p[0]))).toBeLessThanOrEqual(15);
    });
});

describe('comparison of range-bound pens', () => {
    const layoutFor = (data: any) => layoutAxes([{ id: 'a', unit: 'pH', side: 'auto', visible: true, discrete: false, data }], 0, 100, false, {});
    const opt = (pen: any, layout: any) => buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 100,
        until: 100, tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
    test('a comparison stops where its binding covers', () => {
        const data = { mode: 'raw' as const, t: [0, 50], v: [1, 2] };
        const compare = { mode: 'raw' as const, t: [0, 10], v: [3, 4], heldUntil: 20 };
        const pen = { id: 'a', name: 'A', unit: 'pH', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: false,
            line: 'linear' as const, data, compare: [{ index: 0, label: '1 day earlier', tag: '1d ago', data: compare }] };
        const cmp = (opt(pen, layoutFor(data)).series as any[]).find((x) => x.id === 'cmp:a').data as Array<[number, number]>;
        expect(Math.max(...cmp.map((p) => p[0]))).toBeLessThanOrEqual(20);
    });

    test('a comparison is drawn while the pen has no current data yet', () => {
        const compare = { mode: 'raw' as const, t: [0, 10], v: [3, 4] };
        const pen = { id: 'a', name: 'A', unit: 'pH', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: false,
            line: 'linear' as const, data: undefined, compare: [{ index: 0, label: '1 day earlier', tag: '1d ago', data: compare }] };
        const ids = (opt(pen, layoutAxes([{ id: 'a', unit: 'pH', side: 'auto', visible: true, discrete: false, data: undefined, extra: [compare] }],
            0, 100, false, {})).series as any[]).map((x) => x.id);
        expect(ids).toContain('cmp:a');
        expect(ids).not.toContain('pen:a');
    });
});

describe('comparison in step lanes', () => {
    test('a discrete pen with a comparison draws both strips', () => {
        const data = { mode: 'raw' as const, t: [0, 50], v: [0, 1] };
        const pen = { id: 'm', name: 'Mode', unit: '', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: true,
            line: 'step' as const, data, compare: [{ index: 0, label: '1 day earlier', tag: '1d ago',
                data: { mode: 'raw' as const, t: [0, 30], v: [1, 0] } }] };
        const layout = layoutAxes([{ id: 'm', unit: '', side: 'auto', visible: true, discrete: true, data }], 0, 100, false, {});
        const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 100, until: 100,
            tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
        const ids = (option.series as any[]).map((x) => x.id);
        expect(ids).toEqual(expect.arrayContaining(['lane:m', 'lanecmp:m']));
        // State text stays text ("001" is not the number 1).
        const lane = (option.series as any[]).find((x) => x.id === 'lane:m');
        expect(lane.dimensions[3]).toEqual({ name: 'text', type: 'ordinal' });
    });
});

describe('axes and quality', () => {
    test('bad-quality points do not size the axis', () => {
        const d = { mode: 'raw' as const, t: [0, 10, 20], v: [1, 9999, 3], q: [0, 2, 0] };
        expect(extent(d, 0, 20)).toEqual([1, 3]);
    });
});

describe('chart actions', () => {
    const user = { authenticated: true, canSave: true, canShare: true, isAdmin: false };
    const anon = { authenticated: false, canSave: false, canShare: false, isAdmin: false };

    test('new chart: save when allowed, with a hint otherwise', () => {
        expect(chartActions(user, null, true, false).save).toBe(true);
        const a = chartActions(anon, null, true, false);
        expect(a.save).toBe(false);
        expect(a.saveHint).toMatch(/Sign in/);
    });

    test('someone else\'s shared chart: copy, not save, rename or delete', () => {
        const a = chartActions(user, { id: 'x', canEdit: false, canShare: false }, true, false);
        expect(a).toMatchObject({ save: false, saveCopy: true, rename: false, remove: false, share: false, revert: true });
        expect(a.saveHint).toMatch(/Save a copy/);
    });

    test('own chart: save only when changed', () => {
        const own = { id: 'x', canEdit: true, canShare: true };
        expect(chartActions(user, own, false, false).save).toBe(false);
        expect(chartActions(user, own, true, false)).toMatchObject({ save: true, share: true, remove: true, rename: true });
        expect(chartActions(user, own, true, true).save).toBe(false);
        // Without the share role the owner can still open sharing, to make a chart private.
        expect(chartActions(user, { ...own, canShare: false }, false, false).share).toBe(true);
    });

    test('failure messages never carry a title', () => {
        expect(openFailure('noAccess')).toMatch(/do not have access/);
        expect(openFailure('removed')).toMatch(/deleted/);
        expect(openFailure('notFound')).toMatch(/no chart/);
        // What shows in its place is said, so it is not taken for the chart the link meant.
        expect(openFailure('removed', true, 'new')).toBe('This chart was deleted. Showing a new chart instead.');
        expect(openFailure('noAccess', false, 'empty')).toMatch(/share it with everyone\. Showing an empty chart instead\.$/);
    });
});

describe('a comparison line cut where its read ends', () => {
    const H = 3_600_000;
    test('ends on the value between its points, the held value on steps, at a gap on a gap', () => {
        const pts: Array<[number, number | null]> = [[8 * H, 20], [10 * H, 60]];
        expect(clipPoints(pts, 9.5 * H, true)).toEqual([[8 * H, 20], [9.5 * H, 50]]);
        expect(clipPoints(pts, 9.5 * H, false)).toEqual([[8 * H, 20], [9.5 * H, 20]]);
        expect(clipPoints([[8 * H, 20], [10 * H, null]], 9.5 * H, true)).toEqual([[8 * H, 20]]);
        expect(clipPoints(pts, 11 * H, true)).toBe(pts);
        expect(clipPoints([[8 * H, 20], [10 * H, null]], 9.5 * H, false)).toEqual([[8 * H, 20], [9.5 * H, 20]]);
        expect(clipPoints(pts, 7 * H, true)).toEqual([]);
    });

    test('a row past it neither sizes the axis nor stretches a step lane', () => {
        // The line ends at 9.5 h with the value between 20 and 600: that sizes the axis, the
        // 600 after it does not.
        const d = { mode: 'raw' as const, t: [8 * H, 10 * H], v: [20, 600], heldUntil: 9.5 * H };
        expect(extent(d, 8 * H, 11 * H)).toEqual([20, 455]);
        // Data not held to a time shows its later states (a bound pen's planned batches).
        const planned = { mode: 'raw' as const, t: [8 * H, 15 * H], v: ['A', 'B'] };
        const plan = segments(planned, 0, 24 * H, 10 * H);
        expect(plan).toHaveLength(2);
        expect(plan[1]).toMatchObject({ start: 15 * H, end: 24 * H });
        // The read ends at the range end (a fixed range) or past it (live): the line's value
        // at the right edge sizes the axis; a step line holds its last value.
        expect(extent({ ...d, heldUntil: 9.5 * H }, 8 * H, 9.5 * H)).toEqual([20, 455]);
        expect(extent({ ...d, heldUntil: 9.6 * H }, 8 * H, 9.5 * H)).toEqual([20, 455]);
        expect(extent(d, 8 * H, 11 * H, false)).toEqual([20, 20]);
        expect(extent({ ...d, q: [0, 2] }, 8 * H, 11 * H)).toEqual([20, 20]);
        const lane = { mode: 'raw' as const, t: [8 * H, 15 * H], v: ['A', 'B'], heldUntil: 10 * H };
        const segs = segments(lane, 0, 24 * H, 10 * H);
        expect(segs).toHaveLength(1);
        expect(segs[0].end).toBe(10 * H);
    });
});

describe('a bar\'s trace box', () => {
    test('may be wider, to say what the bar is and its period; short of room it shows the value only', () => {
        const bar = { top: 100, chars: 60, valueChars: 20, wide: true };
        const [wide] = placeTraces([{ x: 100, boxes: [bar] }], 1200, 1190, 30, 400);
        expect(wide.compact).toBe(false);
        expect(wide.maxWidth).toBeGreaterThan(260);
        expect(wide.maxWidth).toBeLessThanOrEqual(520);
        // A line pen's box keeps the usual cap.
        const [line] = placeTraces([{ x: 100, boxes: [{ top: 100, chars: 60 }] }], 1200, 1190, 30, 400);
        expect(line.maxWidth).toBeLessThanOrEqual(260);
        // Little room: the value alone.
        const [narrow] = placeTraces([{ x: 100, boxes: [bar] }], 340, 330, 30, 400);
        expect(narrow.compact).toBe(true);
    });
});

describe('trace boxes on two lines rather than cut short', () => {
    const { boxLines, TRACE_BOX_H2, TWO_LINE_BOX } = require('../chart/traceLayout') as typeof import('../chart/traceLayout');

    test('a bar\'s period, or a name too long beside its value, goes on a second line', () => {
        expect(boxLines({ value: '102,138.9 (so far)', name: 'Line1/Flow', word: 'sum of stored values 27 Nov 23:00 to now' })).toBe(2);
        expect(boxLines({ value: '112.3 m³/h', name: 'Line1/Flow' })).toBe(1);
        expect(boxLines({ value: '0.0148 m³/h/s', name: '1 week earlier · Derivative of Line1/Flow' })).toBe(2);
    });

    test('a box on two lines is placed at its own height, no wider than a two-line box', () => {
        const p = placeTraces([{ x: 100, pinned: true, boxes: [{ top: 50, chars: 60, lines: 2 }, { top: 86, chars: 20 }] }], 900, 880, 0, 600);
        expect(p[0].compact).toBe(false);
        expect(p[0].bottom).toBe(86 + TRACE_BOX_H);
        expect(p[0].maxWidth).toBeLessThanOrEqual(TWO_LINE_BOX);
        // Two boxes on two lines laid out at their height never overlap.
        const out = layoutLabels([{ id: 'a', y: 60, height: TRACE_BOX_H2 }, { id: 'b', y: 62, height: TRACE_BOX_H2 }], 0, 400);
        expect(overlaps({ top: out[0].top, height: TRACE_BOX_H2 }, { top: out[1].top, height: TRACE_BOX_H2 })).toBe(false);
    });
});
