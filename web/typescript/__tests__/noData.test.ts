import { Loaded, noDataShown, rangeAnswered } from '../chart/aggregation';

const H = 3_600_000;
const T = 1_764_000_000_000;

/** A chart with one pen and nothing to show in [T - 8h, T]; each test changes one thing. */
function chart(o: Partial<Parameters<typeof noDataShown>[0]> = {}) {
    const loaded: Loaded = { start: T - 8 * H, end: T, asOf: T, aggregated: false, width: 800 };
    return noDataShown({ ready: true, pens: 1, visible: 1, anyData: false, unread: false, loading: false, loaded,
        start: T - 8 * H, end: T, live: false, ...o });
}

describe('"No data in this range" only after the read for it answered with nothing', () => {
    test('a read for the range on screen that answered with nothing says so', () => {
        expect(chart()).toBe(true);
    });

    test('not in the frame between the chart starting and its first read', () => {
        // (The dashboard flash: ready, nothing loaded yet, no read running yet.)
        expect(chart({ loaded: null })).toBe(false);
        expect(chart({ ready: false })).toBe(false);
    });

    test('not while a pen waits for its first answer or a read runs', () => {
        expect(chart({ unread: true })).toBe(false);
        expect(chart({ loading: true })).toBe(false);
    });

    test('not for a range the last read did not cover (a pan or page change before its read)', () => {
        expect(chart({ start: T - 9 * H, end: T - H })).toBe(false);
        expect(chart({ start: T + H, end: T + 9 * H, loaded: { start: T - 8 * H, end: T, asOf: T + 9 * H, aggregated: false, width: 800 } })).toBe(false);
        // (A zoom into what was read is answered by that read.)
        expect(chart({ start: T - 2 * H, end: T - H })).toBe(true);
    });

    test('a range ending after its read was read up to then, which is all there was', () => {
        expect(chart({ end: T + 2 * H })).toBe(true);
    });

    test('a live chart is covered while live values follow its read', () => {
        expect(rangeAnswered({ start: T - 8 * H, end: T, asOf: T, aggregated: false, width: 800, live: true }, T - 7 * H, T + H, true)).toBe(true);
        expect(rangeAnswered({ start: T - 8 * H, end: T, asOf: T, aggregated: false, width: 800 }, T - 7 * H, T + H, true)).toBe(false);
    });

    test('data, no pens or only hidden pens: no message', () => {
        expect(chart({ anyData: true })).toBe(false);
        expect(chart({ pens: 0 })).toBe(false);
        expect(chart({ visible: 0 })).toBe(false);
    });
});
