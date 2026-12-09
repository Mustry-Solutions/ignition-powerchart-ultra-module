import { chainScale, CUT_SHARE, cutText, scaleTicks, scaleTimeText, sinceScale, timeNear, xNear } from '../chart/timeScale';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 8, 8, 0);
// Two capsules of 2 h and 1 h, 3 h apart.
const caps = [{ start: T0, end: T0 + 2 * H }, { start: T0 + 5 * H, end: T0 + 6 * H }];

describe('Chain View\'s scale', () => {
    const s = chainScale(caps, T0 + 10 * H);

    test('the capsules end to end from the first one\'s start, a narrow cut between, which says how much time it left out', () => {
        expect(s.segments.map((g) => g.x0)).toEqual([T0, T0 + 2 * H + s.cuts[0].x1 - s.cuts[0].x0]);
        expect(s.cuts).toHaveLength(1);
        expect(s.cuts[0].ms).toBe(3 * H);
        // (A narrow band: a small share of the capsules' own time, about 13 px across 1,000.)
        expect(s.cuts[0].x1 - s.cuts[0].x0).toBe(Math.round(3 * H * CUT_SHARE));
        expect(((s.cuts[0].x1 - s.cuts[0].x0) / (s.max - s.min)) * 1000).toBeLessThan(14);
        expect(cutText(s.cuts[0].ms)).toBe('3 h cut');
        expect(s.max).toBe(s.segments[1].x0 + H);
    });

    test('a time maps to x and back; a time cut out has no x, a cut no time', () => {
        expect(s.toX(T0 + H)).toBe(T0 + H);
        expect(s.toTime(T0 + H)).toBe(T0 + H);
        expect(s.toX(T0 + 3 * H)).toBeNull();
        expect(s.toTime((s.cuts[0].x0 + s.cuts[0].x1) / 2)).toBeNull();
        const x = s.toX(T0 + 5.5 * H)!;
        expect(s.toTime(x)).toBe(T0 + 5.5 * H);
    });

    test('near a cut: the edge on the side asked for', () => {
        const mid = (s.cuts[0].x0 + s.cuts[0].x1) / 2;
        expect(timeNear(s, mid, -1)).toBe(T0 + 2 * H);
        expect(timeNear(s, mid, 1)).toBe(T0 + 5 * H);
        expect(xNear(s, T0 + 3 * H)).toBe(s.segments[1].x0);
        // (The end of a span in a cut: the capsule before's end, never the next one's start.)
        expect(xNear(s, T0 + 3 * H, -1)).toBe(s.segments[0].x0 + 2 * H);
        expect(xNear(s, T0 - H)).toBe(T0);
    });

    test('each capsule\'s start with its full date and time, and ticks inside it clear of that label', () => {
        const ticks = scaleTicks(s, s.min, s.max, 1200, 'UTC', T0);
        const strong = ticks.filter((t) => t.strong);
        expect(strong.map((t) => t.label)).toEqual(['Tue 8 Dec 08:00', 'Tue 8 Dec 13:00']);
        const inner = ticks.filter((t) => !t.strong);
        expect(inner.length).toBeGreaterThan(0);
        expect(inner.every((t) => /^\d\d:\d\d$/.test(t.label))).toBe(true);
    });

    test('the x-trace\'s header: the real time, or the cut', () => {
        expect(scaleTimeText(s, T0 + H, 'UTC')).toContain('09:00');
        expect(scaleTimeText(s, (s.cuts[0].x0 + s.cuts[0].x1) / 2, 'UTC')).toBe('3 h cut out');
    });

    test('beside a long open capsule the cuts stay in sight', () => {
        const M5 = 5 * 60_000;
        const sc = chainScale([{ start: T0, end: T0 + M5 }, { start: T0 + H, end: T0 + H + M5 }, { start: T0 + 2 * H, end: T0 + 2 * H, open: true }],
            T0 + 12 * H);
        const px = ((sc.cuts[0].x1 - sc.cuts[0].x0) / (sc.max - sc.min)) * 1000;
        expect(px).toBeGreaterThan(11);
    });

    test('an open capsule ends now, and its growing moves no cut until all their time passes a power of two', () => {
        const live = chainScale([{ start: T0, end: T0 + H, open: true }], T0 + 4 * H);
        expect(live.segments[0]).toMatchObject({ end: T0 + 4 * H, open: true });
        const two = (now: number) => chainScale([caps[0], { start: T0 + 5 * H, end: T0 + 5 * H, open: true }], now);
        // (2 h closed and 1 h or 2 h open: both under 2^24 ms, about 4.7 h.)
        expect(two(T0 + 6 * H).cuts).toEqual(two(T0 + 7 * H).cuts);
        expect(two(T0 + 6 * H).segments[1].x0).toBe(two(T0 + 7 * H).segments[1].x0);
    });
});

describe('Chain View\'s ticks', () => {
    test('a zoom deep into a long capsule still has ticks', () => {
        const long = chainScale([{ start: T0, end: T0 + 24 * H }, { start: T0 + 30 * H, end: T0 + 31 * H }], T0 + 40 * H);
        const x1 = T0 + 24 * H - 1000;
        const ticks = scaleTicks(long, x1 - 60_000, x1, 800, 'UTC', T0 + 40 * H);
        expect(ticks.length).toBeGreaterThan(2);
        expect(ticks.every((t) => t.x >= x1 - 60_000 && t.x <= x1)).toBe(true);
    });
});

describe('Capsule Time\'s scale', () => {
    test('past the newest capsule\'s end, x is the time of the newest older one that reaches there, both ways', () => {
        // (A 30 min capsule, then a 5 min newest one.)
        const sc = sinceScale([{ start: T0, end: T0 + 30 * 60_000 }, { start: T0 + 5 * H, end: T0 + 5 * H + 5 * 60_000 }], T0 + 10 * H);
        const x = T0 + 5 * H + 20 * 60_000;
        expect(sc.toTime(x)).toBe(T0 + 20 * 60_000);
        expect(sc.toX(T0 + 20 * 60_000)).toBe(x);
        // (Its time inside the newest one's length maps through the newest instead.)
        expect(sc.toX(T0 + 2 * 60_000)).toBeNull();
        expect(sc.toTime(T0 + 5 * H + 31 * 60_000)).toBeNull();
    });

    const s = sinceScale(caps, T0 + 10 * H);

    const N = T0 + 5 * H;

    test('every capsule from the newest one\'s start, as long as the longest; a time maps through the newest', () => {
        expect([s.min, s.max]).toEqual([N, N + 2 * H]);
        expect(s.toX(T0 + 5.5 * H)).toBe(T0 + 5.5 * H);
        expect(s.toX(T0 + H)).toBeNull();
        expect(s.toTime(N + 0.5 * H)).toBe(N + 0.5 * H);
    });

    test('ticks at whole durations since the start', () => {
        const ticks = scaleTicks(s, s.min, s.max, 800, 'UTC', T0);
        expect(ticks[0]).toEqual({ x: N, label: 'start', strong: true });
        expect(ticks.map((t) => t.label)).toContain('+1 h');
        expect(scaleTimeText(s, N + 1.5 * H, 'UTC')).toBe('+1 h 30 min from each start');
    });
});
