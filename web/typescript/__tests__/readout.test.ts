import { rowsOutOfView } from '../chart/traceLayout';
import { barCutWords, barPeriodWords } from '../chart/bars';
import { readoutTrace } from '../chart/readings';

describe('a phone readout that scrolls', () => {
    test('counts the rows above and below what is in view, rows of any height', () => {
        // Seven rows, the third and fifth with a second line (a bar's period).
        const h = [28, 28, 44, 28, 44, 28, 28];
        expect(rowsOutOfView(h, 0, 100)).toEqual({ above: 0, below: 4 });
        // Scrolled to the end: the first rows are above, none below.
        const total = h.reduce((a, b) => a + b, 0);
        expect(rowsOutOfView(h, total - 100, 100)).toEqual({ above: 4, below: 0 });
        // Half a row in view counts as in view.
        expect(rowsOutOfView(h, 14, 100).above).toBe(0);
        expect(rowsOutOfView(h, 15, 100).above).toBe(1);
        expect(rowsOutOfView([], 0, 100)).toEqual({ above: 0, below: 0 });
    });
});

describe('a bar in the readout', () => {
    const tz = 'Europe/Brussels';
    test('says where its period meets the view', () => {
        expect(barCutWords({ left: true, right: false, running: false })).toBe('starts before the view');
        expect(barCutWords({ left: false, right: true, running: false })).toBe('ends after the view');
        expect(barCutWords({ left: true, right: true, running: false })).toBe('starts before the view and ends after it');
        expect(barCutWords({ left: false, right: false, running: true })).toBe('');
    });

    test('its period in the short form of every trace box: weekday, date and time', () => {
        const H = 3_600_000;
        const t = Date.UTC(2026, 10, 27, 9);
        const now = Date.UTC(2026, 10, 27, 23, 30);
        expect(barPeriodWords(t, t + H, now, tz)).toBe('Fri 27 Nov 10:00 to 11:00');
    });
});

describe('a bar whose period ends at the next midnight', () => {
    const tz = 'Europe/Brussels';
    const H = 3_600_000;
    const now = Date.UTC(2026, 10, 28, 9);
    test('says the end without the date again: it is the end of the same day', () => {
        // Fri 27 Nov 23:00 to Sat 28 Nov 00:00 in Brussels.
        expect(barPeriodWords(Date.UTC(2026, 10, 27, 22), Date.UTC(2026, 10, 27, 23), now, tz)).toBe('Fri 27 Nov 23:00 to 00:00');
        // Six hours up to midnight too.
        expect(barPeriodWords(Date.UTC(2026, 10, 27, 17), Date.UTC(2026, 10, 27, 23), now, tz)).toBe('Fri 27 Nov 18:00 to 00:00');
        // A period that runs on past midnight keeps the date of its end.
        expect(barPeriodWords(Date.UTC(2026, 10, 27, 22), Date.UTC(2026, 10, 28, 0), now, tz)).toBe('Fri 27 Nov 23:00 to Sat 28 Nov 01:00');
        expect(barPeriodWords(Date.UTC(2026, 10, 27, 21), Date.UTC(2026, 10, 27, 21) + H, now, tz)).toBe('Fri 27 Nov 22:00 to 23:00');
    });
});

describe('an earlier period in the phone readout', () => {
    const { compareValueText } = require('../chart/compare') as typeof import('../chart/compare');
    const at = (v: number | string | null, q = 192) => ({ t: 0, v, q, interpolated: false });
    test('its value in the words of its x-trace box', () => {
        const flow = { format: '#,##0.0', unit: 'm³/h' };
        expect(compareValueText(at(128.84), flow)).toBe('128.8 m³/h');
        expect(compareValueText(at(128.84, 1), flow)).toBe('128.8 m³/h (uncertain)');
        expect(compareValueText(at(128.84), flow, '1 minute')).toBe('128.8 m³/h (avg of 1 minute)');
        expect(compareValueText(at(null), flow)).toBe('bad quality');
        // No value there: no box, and no row.
        expect(compareValueText(null, flow)).toBeNull();
    });

    test('a step lane\'s earlier state by its text', () => {
        const mode = { discrete: true, states: { 0: 'Auto' } as Record<string, string> };
        expect(compareValueText(at('Manual'), mode)).toBe('Manual');
        expect(compareValueText(at(0), mode)).toBe('Auto');
        expect(compareValueText(at('Auto', 1), mode)).toBe('Auto (uncertain)');
        expect(compareValueText(at(null), mode)).toBe('bad quality');
        expect(compareValueText(null, mode)).toBe('no data');
    });
});

describe('a bar\'s x-trace box', () => {
    const { boxWidth, placeTraces } = require('../chart/traceLayout') as typeof import('../chart/traceLayout');
    test('is wide enough for its whole period where there is room', () => {
        // "7,513.0 Line1/Flow" over "sum of stored values Fri 27 Nov 23:00 to 00:00".
        const chars = 'sum of stored values Fri 27 Nov 23:00 to 00:00'.length;
        const [p] = placeTraces([{ x: 300, boxes: [{ top: 60, chars, lines: 2, wide: true }] }], 1100, 1050, 0, 700);
        expect(p.compact).toBe(false);
        expect(p.maxWidth).toBeGreaterThanOrEqual(boxWidth(chars));
    });
});

describe('the trace a phone readout shows', () => {
    test('the newest trace in the range, or the one picked while it is there; the arrows go round', () => {
        expect(readoutTrace([], 0, 100, undefined)).toBeNull();
        expect(readoutTrace([150], 0, 100, undefined)).toBeNull();
        const r = readoutTrace([70, 10, 40, 150], 0, 100, undefined)!;
        expect([r.t, r.index, r.count]).toEqual([70, 2, 3]);
        expect([r.step(1), r.step(-1), r.step(-3)]).toEqual([10, 40, 70]);
        expect(readoutTrace([70, 10, 40], 0, 100, 10)!.index).toBe(0);
        // A picked trace that is gone (removed, or out of the range): the newest again.
        expect(readoutTrace([70, 10, 40], 20, 100, 10)!.t).toBe(70);
    });
});

