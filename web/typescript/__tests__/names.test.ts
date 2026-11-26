import { shortName, shortNames } from '../chart/names';

describe('short pen names', () => {
    it('takes the last word, or two when it is short', () => {
        expect(shortName('Line 1 outlet flow')).toBe('flow');
        expect(shortName('Lab pH')).toBe('Lab pH');
        expect(shortName('Line 1 outlet flow (Timescale)')).toBe('flow');
    });
    it('tells pens apart that would read the same', () => {
        expect(shortNames(['Line 1 outlet flow', 'Line 2 outlet flow', 'Line 1 discharge pressure']))
            .toEqual(['L1 flow', 'L2 flow', 'pressure']);
        expect(shortNames(['Inlet flow', 'Outlet flow'])).toEqual(['Inlet flow', 'Outlet flow']);
    });
});
