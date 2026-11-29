import { everyFor, MAX_EVERY } from '../chart/bars';

describe('how many units a bar covers', () => {
    it('is at most a day of minutes or hours, which start again at midnight', () => {
        expect(MAX_EVERY.hour).toBe(24);
        expect(MAX_EVERY.minute).toBe(1440);
        expect(everyFor('hour', 48)).toBe(24);
        expect(everyFor('minute', 90)).toBe(90);
    });

    it('keeps a whole number of at least one', () => {
        expect(everyFor('day', 0)).toBe(1);
        expect(everyFor('month', 2.6)).toBe(3);
        expect(everyFor('week', 5000)).toBe(999);
    });
});
