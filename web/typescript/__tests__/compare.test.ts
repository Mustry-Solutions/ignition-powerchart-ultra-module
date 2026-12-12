import { isoTime } from '../chart/format';
import { COMPARE_DASHES, compareChip, compareColor, comparisonsOf, compareShift, laneStrips, parseCompareTimes, shiftTo } from '../chart/compare';
import { canonical, compareShiftOk, compareShiftsOf, defaultState, DAY, HOUR, MAX_COMPARE_SHIFT, MAX_COMPARISONS, MIN_COMPARE_SHIFT, normalizeState } from '../chart/state';
import { base64urlEncode, decodeState, encodeState } from '../chart/urlState';
import { layoutAxes } from '../chart/axes';
import { geometry } from '../chart/layout';
import { buildOption } from '../chart/options';

const BXL = 'Europe/Brussels';
// Thu 26 Nov 2026 06:00 in Brussels (UTC+1).
const START = Date.UTC(2026, 10, 26, 5);
const END = START + 8 * HOUR;
// The batches started at 20 Nov 08:00 and 23 Nov 14:30.
const B1 = Date.UTC(2026, 10, 20, 7);
const B2 = Date.UTC(2026, 10, 23, 13, 30);

describe('comparisons from other times', () => {
    test('a time is kept as its offset from the chart\'s start, and refused when it is not earlier', () => {
        expect(shiftTo(B1, START, BXL)).toEqual({ ok: true, shift: START - B1 });
        const late = shiftTo(START + HOUR, START, BXL);
        expect(late.ok).toBe(false);
        expect(!late.ok && late.error).toMatch(/26 Nov 07:00 is not before the chart's start \(26 Nov 06:00\)/);
        expect(shiftTo(START, START, BXL).ok).toBe(false);
        // (Before the earliest time a chart shows, the gateway reads nothing: refused here with why.)
        const old = shiftTo(Date.UTC(1969, 11, 31), START, BXL);
        expect(!old.ok && old.error).toMatch(/before 1 February 1970/);
    });

    test('one rule for the shortest and longest offset: the editor refuses none a link would keep, and keeps none a link drops', () => {
        // Half a second before the chart's start: refused here, as a link drops it.
        const near = shiftTo(START - 500, START, BXL);
        expect(!near.ok && near.error).toMatch(/is less than a second before the chart's start/);
        expect(compareShiftsOf([500], 4)).toEqual([]);
        expect(shiftTo(START - MIN_COMPARE_SHIFT, START, BXL)).toEqual({ ok: true, shift: MIN_COMPARE_SHIFT });
        expect(compareShiftsOf([MIN_COMPARE_SHIFT], 4)).toEqual([MIN_COMPARE_SHIFT]);
        // A century or more before (a chart far in the future compared with 1975).
        const far = Date.UTC(2090, 0, 1);
        const old = shiftTo(Date.UTC(1975, 0, 1), far, BXL);
        expect(!old.ok && old.error).toMatch(/less than 100 years before the chart/);
        expect(compareShiftsOf([far - Date.UTC(1975, 0, 1)], 4)).toEqual([]);
        expect(shiftTo(far - MAX_COMPARE_SHIFT + 1, far, BXL)).toEqual({ ok: true, shift: MAX_COMPARE_SHIFT - 1 });
        expect(shiftTo(far - MAX_COMPARE_SHIFT, far, BXL).ok).toBe(false);
        // Every offset the editor gives survives a link, and a binding's the same rule.
        for (const shift of [999, 1000, 1001, 1500, DAY]) {
            const r = shiftTo(START - shift, START, BXL);
            expect(r.ok).toBe(compareShiftOk(shift));
            if (r.ok) expect(normalizeState({ start: START, end: END, compareShifts: [r.shift] }, END).compareShifts).toEqual([r.shift]);
            expect(comparisonsOf({ start: START, compare: null }, BXL, [shift]).length).toBe(compareShiftOk(shift) ? 1 : 0);
        }
    });

    test('the preset first, then the times typed nearest first, then the view\'s; labels and tags', () => {
        const list = comparisonsOf({ start: START, compare: 'week', compareShifts: [START - B2, START - B1] }, BXL, [START - Date.UTC(2026, 10, 10, 7)]);
        expect(list.map((c) => [c.label, c.tag, c.index, c.source])).toEqual([
            ['1 week earlier', '1 week earlier', 0, 'preset'],
            ['From 23 Nov 14:30', '23 Nov 14:30', 1, 'custom'],
            ['From 20 Nov 08:00', '20 Nov 08:00', 2, 'custom'],
            ['From 10 Nov 08:00', '10 Nov 08:00', 3, 'binding']
        ]);
        expect(list[0].shift).toBe(compareShift(START, 'week', BXL));
        // In an x-trace box: a preset in the legend's words, any other by its value's own time.
        const { compareTraceTag, comparedAt } = require('../chart/compare') as typeof import('../chart/compare');
        const at = START + 4 * HOUR;
        expect(compareTraceTag(list[0], at, BXL, START)).toBe('1 week earlier');
        expect(compareTraceTag(list[1], at, BXL, START)).toBe(compareTraceTag({ ...list[1], shift: list[1].shift }, at, BXL, START));
        expect(compareTraceTag(list[2], at, BXL, START)).toBe('Fri 20 Nov 12:00');
        expect(comparedAt(list[0], at, BXL, START)).toBe('Thu 19 Nov 10:00');
        // A live chart's comparison moves with it: the same offset, a later "from".
        const later = comparisonsOf({ start: START + HOUR, compare: null, compareShifts: [START - B1] }, BXL);
        expect(later[0].label).toBe('From 20 Nov 09:00');
        expect(later[0].key).toBe(comparisonsOf({ start: START, compare: null, compareShifts: [START - B1] }, BXL)[0].key);
    });

    test('at most four, one period only once, the year when it is not the chart\'s', () => {
        const week = compareShift(START, 'week', BXL);
        const list = comparisonsOf({ start: START, compare: 'week', compareShifts: [week, DAY, 2 * DAY, 3 * DAY, 4 * DAY] }, BXL, [5 * DAY]);
        expect(list).toHaveLength(MAX_COMPARISONS);
        expect(list.map((c) => c.shift)).toEqual([week, DAY, 2 * DAY, 3 * DAY]);
        const old = comparisonsOf({ start: START, compare: null, compareShifts: [START - Date.UTC(2025, 11, 31, 23, 0, 30)] }, BXL);
        // (To the minute: the seconds are in the tooltip.)
        expect(old[0].label).toBe('From 1 Jan 00:00');
        const lastYear = comparisonsOf({ start: START, compare: null, compareShifts: [START - Date.UTC(2025, 10, 20, 7)] }, BXL);
        expect(lastYear[0].tag).toBe('20 Nov 2025 08:00');
    });

    test('the compareTo prop: epoch ms or ISO text, junk left out, at most four', () => {
        expect(parseCompareTimes([B1, '2026-11-23T14:30:00+01:00', 'nonsense', null, String(B1 - 1)])).toEqual([B1, B2, B1 - 1]);
        expect(parseCompareTimes(B1)).toEqual([B1]);
        expect(parseCompareTimes(undefined)).toEqual([]);
        expect(parseCompareTimes([1, 2, 3, 4, 5, 6])).toHaveLength(4);
    });

    test('the toolbar chip names one comparison and counts several', () => {
        expect(compareChip([])).toBeNull();
        expect(compareChip(comparisonsOf({ start: START, compare: 'day' }, BXL))).toBe('1 day');
        expect(compareChip(comparisonsOf({ start: START, compare: null, compareShifts: [START - B1] }, BXL))).toBe('20 Nov 08:00');
        expect(compareChip(comparisonsOf({ start: START, compare: 'week', compareShifts: [START - B1, START - B2] }, BXL))).toBe('3 periods');
    });

    test('each comparison a lighter shade and its own dash', () => {
        expect(compareColor('#2a78d6', 0)).not.toBe('#2a78d6');
        const shades = [0, 1, 2, 3].map((i) => compareColor('#2a78d6', i));
        expect(new Set(shades).size).toBe(4);
        // Lighter each time: more of every channel.
        const red = shades.map((c) => parseInt(c.slice(1, 3), 16));
        expect([...red].sort((a, b) => a - b)).toEqual(red);
        expect(compareColor('red', 1)).toBe('red');
        expect(new Set(COMPARE_DASHES.map((d) => d.join()))).toHaveProperty('size', 4);
        // Shades far enough apart to tell by eye: at least 25 steps of red between neighbours.
        red.slice(1).forEach((r, i) => expect(r - red[i]).toBeGreaterThanOrEqual(25));
    });

    test('in the legend\'s head, the ones past its width fold into "+N"', () => {
        const { foldComparisons } = require('../chart/compare') as typeof import('../chart/compare');
        expect(foldComparisons([150, 150, 150], 500, 30)).toBe(3);
        expect(foldComparisons([150, 150, 150], 400, 30)).toBe(2);
        expect(foldComparisons([150, 150, 150], 200, 30)).toBe(1);
        expect(foldComparisons([150, 150, 150], 100, 30)).toBe(0);
    });

    test('a step lane splits into strips while they are thick enough', () => {
        expect(laneStrips(24, 0)).toEqual([[0, 1]]);
        expect(laneStrips(24, 1)).toEqual([[0, 0.62], [0.62, 1]]);
        const two = laneStrips(24, 2)!;
        expect(two.map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)])).toEqual([[0, 0.56], [0.56, 0.78], [0.78, 1]]);
        // The states now keep room for their text (10 px).
        expect(20 * two[0][1] - 1).toBeGreaterThanOrEqual(10);
        // Too thin on a low lane: the earlier states are in the x-trace only.
        expect(laneStrips(24, 3)).toBeNull();
        expect(laneStrips(60, 4)).toHaveLength(5);
    });
});

describe('comparisons in the chart state', () => {
    test('offsets are whole positive milliseconds, once each, nearest first, four with the preset', () => {
        expect(compareShiftsOf([3 * DAY, DAY, DAY + 10, -5, 'x', NaN, 0.4 * DAY], 4)).toEqual([0.4 * DAY, DAY, 3 * DAY]);
        expect(compareShiftsOf('x', 4)).toEqual([]);
        const s = normalizeState({ compare: 'week', compareShifts: [1 * DAY, 2 * DAY, 3 * DAY, 4 * DAY] }, END);
        expect(s.compareShifts).toEqual([DAY, 2 * DAY, 3 * DAY]);
        expect(normalizeState({ compareShifts: [] }, END).compareShifts).toBeUndefined();
    });

    test('saved charts and links keep them; old ones with only a preset open as before', () => {
        const s = normalizeState({ start: START, end: END, compare: 'week', compareShifts: [START - B2, START - B1] }, END);
        const d = decodeState(encodeState(s), END);
        expect(d.ok && d.state).toEqual(s);
        // A link made before custom comparisons: only compare.
        const old = '1.' + base64urlEncode(new TextEncoder().encode(JSON.stringify({ pens: [], start: START, end: END, compare: 'day' })));
        const o = decodeState(old, END);
        expect(o.ok && o.state.compare).toBe('day');
        expect(o.ok && o.state.compareShifts).toBeUndefined();
        // A saved chart from before is not marked changed by the new field.
        const saved = normalizeState({ ...defaultState(END), compare: 'day' }, END);
        expect(canonical(saved)).toBe(canonical({ ...saved, compareShifts: undefined }));
        expect(canonical(saved)).not.toBe(canonical({ ...saved, compareShifts: [DAY] }));
    });
});

describe('drawing two comparisons', () => {
    const data = { mode: 'raw' as const, t: [0, 50, 100], v: [10, 20, 30] };
    const c1 = { mode: 'raw' as const, t: [0, 100], v: [5, 6] };
    const c2 = { mode: 'raw' as const, t: [0, 100], v: [40, 90] };
    const curves = [{ index: 0, label: '1 week earlier', tag: '1w ago', data: c1 }, { index: 1, label: 'From 20 Nov 08:00', tag: '20 Nov 08:00', data: c2 }];
    const pen = { id: 'a', name: 'Flow', unit: 'm³/h', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: false,
        line: 'linear' as const, data, compare: curves };
    const layout = layoutAxes([{ id: 'a', unit: 'm³/h', side: 'auto', visible: true, discrete: false, data, extra: [c1, c2] }], 0, 100, false, {});

    test('the axis takes in every comparison', () => {
        const axis = layout.axes[0];
        expect(axis.min).toBeLessThanOrEqual(5);
        expect(axis.max).toBeGreaterThanOrEqual(90);
    });

    test('each its own line, dash and shade, named after its period', () => {
        const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 100, until: 100,
            tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
        const lines = (option.series as any[]).filter((x) => /^cmp\d?:a$/.test(x.id));
        expect(lines.map((x) => x.id)).toEqual(['cmp:a', 'cmp1:a']);
        expect(lines.map((x) => x.name)).toEqual(['Flow (1 week earlier)', 'Flow (From 20 Nov 08:00)']);
        expect(lines[0].lineStyle.type).not.toEqual(lines[1].lineStyle.type);
        expect(lines[0].lineStyle.color).toBe(compareColor('#2a78d6', 0));
        expect(lines[1].lineStyle.color).toBe(compareColor('#2a78d6', 1));
        expect(lines[1].data[lines[1].data.length - 1]).toEqual([100, 90]);
    });

    test('a step lane gets a strip per comparison, or none when they do not fit', () => {
        const states = { mode: 'raw' as const, t: [0, 50], v: [0, 1] };
        const lanePen = (n: number) => ({ id: 'm', name: 'Mode', unit: '', color: '#2a78d6', dash: 'solid' as const, visible: true, discrete: true,
            line: 'step' as const, data: states, compare: [0, 1, 2].slice(0, n).map((i) => ({ index: i, label: `c${i}`, tag: `t${i}`, data: states })) });
        const lanes = layoutAxes([{ id: 'x', unit: 'u', side: 'auto', visible: true, discrete: false, data },
            { id: 'm', unit: '', side: 'auto', visible: true, discrete: true, data: states }], 0, 100, false, {});
        const ids = (n: number) => ((buildOption({ pens: [lanePen(n)], layout: lanes, geometry: geometry(800, 300, lanes), start: 0, end: 100,
            until: 100, tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any).series as any[]).map((x) => x.id)
            .filter((id: string) => id.startsWith('lane'));
        expect(ids(2)).toEqual(['lane:m', 'lanecmp:m', 'lanecmp1:m']);
        expect(ids(3)).toEqual(['lane:m']);
    });
});

describe('a comparison pointed at in the legend', () => {
    const { compareEmphasis, emphasisedCompare, isCompareSeries, isCompareBox } = require('../chart/compare') as typeof import('../chart/compare');
    test('is named apart from any pen id, and read back', () => {
        expect(emphasisedCompare(compareEmphasis(0))).toBe(0);
        expect(emphasisedCompare(compareEmphasis(2))).toBe(2);
        expect(emphasisedCompare('p1')).toBeNull();
        expect(emphasisedCompare(null)).toBeNull();
    });

    test('brings forward its curves and lane strips of every pen, and only those', () => {
        expect(isCompareSeries('cmp:p1', 0)).toBe(true);
        expect(isCompareSeries('cmp:p2', 0)).toBe(true);
        // (A capsule's curve in Capsule Time.)
        expect(isCompareSeries('cap1:p1', 1)).toBe(true);
        expect(isCompareSeries('cap1:p1', 0)).toBe(false);
        // (A reference period's, in Capsule Time.)
        expect(isCompareSeries('ref20:p1', 20)).toBe(true);
        expect(isCompareSeries('lanecmp:p3', 0)).toBe(true);
        expect(isCompareSeries('cmp1:p1', 0)).toBe(false);
        expect(isCompareSeries('cmp1:p1', 1)).toBe(true);
        expect(isCompareSeries('lanecmp2:p3', 2)).toBe(true);
        expect(isCompareSeries('pen:p1', 0)).toBe(false);
        expect(isCompareSeries('band:p1', 0)).toBe(false);
    });

    test('and its x-trace boxes', () => {
        expect(isCompareBox('p1:cmp', 0)).toBe(true);
        expect(isCompareBox('p1:cmp1', 1)).toBe(true);
        expect(isCompareBox('p1:cmp1', 0)).toBe(false);
        expect(isCompareBox('p1', 0)).toBe(false);
    });
});

describe('compareTo text', () => {
    test('read only as epoch ms or ISO 8601, never the browser\'s loose date reading', () => {
        expect(parseCompareTimes(['2026-11-01T00:00:00Z', '1764000000000'])).toEqual([Date.UTC(2026, 10, 1), 1764000000000]);
        // ('-5' and a label read as dates by Date.parse in Chromium; a day the calendar has not is no time.)
        expect(parseCompareTimes(['- 5', 'last week', 'Tue, 01 Dec 2026 10:00:00 GMT', '2026-02-31'])).toEqual([]);
    });

    test('a date and time names its zone, so it is one instant in every browser (Sol, round 32); a date alone and epoch ms stay', () => {
        expect(parseCompareTimes(['2026-11-20T08:00:00'])).toEqual([]);
        expect(parseCompareTimes(['2026-11-20 08:00'])).toEqual([]);
        expect(parseCompareTimes(['2026-11-20T08:00:00Z', '2026-11-19T08:00:00+01', '2026-11-18 08:00:00+01:00'])).toEqual(
            [Date.UTC(2026, 10, 20, 8), Date.UTC(2026, 10, 19, 7), Date.UTC(2026, 10, 18, 7)]);
        expect(parseCompareTimes(['2026-11-20', String(Date.UTC(2026, 10, 1))])).toEqual([Date.UTC(2026, 10, 20), Date.UTC(2026, 10, 1)]);
        expect(isoTime('2026-11-20T08:00:00', true)).toBeNull();
        expect(isoTime('2026-11-20', true)).toBe(Date.UTC(2026, 10, 20));
    });
});
