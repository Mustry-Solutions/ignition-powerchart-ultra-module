import { ReplyOrder } from '../chart/replyOrder';

describe('replies to reads of the same thing', () => {
    test('an older reply that lands after a newer one is not used', () => {
        const o = new ReplyOrder();
        const first = o.issue();
        const second = o.issue();
        // (The later read, Hi 90, answers first; the earlier one, Hi 82, after it.)
        expect(o.accept('limits:[default]tank/level', second)).toBe(true);
        expect(o.accept('limits:[default]tank/level', first)).toBe(false);
        // (Per path: the older read still tells about a tag the newer one did not read.)
        expect(o.accept('limits:[default]tank/temp', first)).toBe(true);
    });

    test('a reply to a read made before a reset (another configuration) is not used', () => {
        const o = new ReplyOrder();
        const before = o.issue();
        o.reset();
        expect(o.accept('info:[default]a', before)).toBe(false);
        const after = o.issue();
        expect(o.accept('info:[default]a', after)).toBe(true);
        expect(o.accept('info:[default]a', after)).toBe(true);
    });
});
