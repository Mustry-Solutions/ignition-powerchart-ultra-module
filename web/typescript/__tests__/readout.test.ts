import { rowsBelow, rowsOutOfView } from '../chart/traceLayout';
import { barCutWords, barPeriodWords } from '../chart/bars';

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

    test('agrees with the rows below of equal rows', () => {
        for (const top of [0, 10, 30, 60, 90]) {
            expect(rowsOutOfView(new Array(8).fill(28), top, 100).below).toBe(rowsBelow(8, 28, top, 100));
        }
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
